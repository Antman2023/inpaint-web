const { test, expect } = require('@playwright/test')

test('painting and resizing update the mask without painting the underlying image into the canvas', async ({
  page,
  baseURL,
}) => {
  await page.route('**/*', route =>
    new URL(route.request().url()).origin === baseURL
      ? route.continue()
      : route.abort()
  )
  await page.addInitScript(() => {
    window.__editorDraws = 0
    const draw = CanvasRenderingContext2D.prototype.drawImage
    CanvasRenderingContext2D.prototype.drawImage = function (...args) {
      if (this.canvas.matches('.editor-shell canvas')) window.__editorDraws++
      return draw.apply(this, args)
    }
  })
  await page.goto('/')
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 160
    canvas.height = 80
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#4488bb'
    ctx.fillRect(0, 0, 160, 80)
    return canvas.toDataURL().split(',')[1]
  })
  await page.locator('input[type="file"]').setInputFiles({
    name: 'resize.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  })
  await expect(page.locator('.editor-shell fieldset')).toHaveJSProperty(
    'disabled',
    false
  )
  const canvas = page.locator('.editor-shell canvas')
  const image = page.locator('.editor-image')
  await expect(image).toHaveJSProperty('naturalWidth', 160)
  const source = await image.getAttribute('src')
  const inspect = () =>
    canvas.evaluate(async canvas => {
      await new Promise(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(resolve))
      )
      return {
        draws: window.__editorDraws,
        width: canvas.width,
        height: canvas.height,
        imageWidth: canvas.previousElementSibling.clientWidth,
        imageHeight: canvas.previousElementSibling.clientHeight,
        alpha: canvas
          .getContext('2d')
          .getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data[3],
      }
    })
  const initial = await inspect()
  expect(initial.alpha).toBe(0)
  const bounds = await canvas.boundingBox()
  await page.mouse.move(
    bounds.x + bounds.width / 2,
    bounds.y + bounds.height / 2
  )
  await page.mouse.down()
  await expect.poll(async () => (await inspect()).alpha).toBeGreaterThan(0)
  const painted = await inspect()
  await page.setViewportSize({ width: 700, height: 600 })
  await expect.poll(async () => (await inspect()).width).not.toBe(initial.width)
  const resized = await inspect()
  expect(resized.draws).toBe(0)
  expect(Math.abs(resized.width - resized.height * 2)).toBeLessThanOrEqual(1)
  expect(resized.imageWidth).toBe(resized.width)
  expect(resized.imageHeight).toBe(resized.height)
  expect(resized.alpha).toBe(painted.alpha)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect.poll(async () => (await inspect()).alpha).toBe(0)
  // The outer box can stay the same while padding reduces the drawing area.
  await canvasPadding(page, 180)
  await expect
    .poll(async () => (await inspect()).width)
    .toBeLessThan(resized.width)
  const padded = await inspect()
  expect(padded.alpha).toBe(0)
  expect(padded.draws).toBe(0)
  expect(padded.imageWidth).toBe(padded.width)
  expect(padded.imageHeight).toBe(padded.height)
  expect(Math.abs(padded.width - padded.height * 2)).toBeLessThanOrEqual(1)
  await expect(image).toHaveAttribute('src', source)
})

async function canvasPadding(page, padding) {
  await page.locator('.editor-shell canvas').evaluate((canvas, value) => {
    const container = canvas.parentElement.parentElement
    container.style.paddingLeft = `${value}px`
    container.style.paddingRight = `${value}px`
  }, padding)
}
