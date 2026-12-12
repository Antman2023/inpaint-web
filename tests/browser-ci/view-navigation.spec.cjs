const { test, expect } = require('@playwright/test')
const messages = require('../../messages/en.json')

test.use({ locale: 'en-US', reducedMotion: 'reduce' })

async function openExample(page, baseURL) {
  const problems = []
  page.on('pageerror', error => problems.push(error.message))
  page.on('console', entry => {
    if (entry.text() === 'inpaint_start') problems.push('Unexpected stroke')
  })
  await page.route('**/*', route =>
    new URL(route.request().url()).origin === baseURL
      ? route.continue()
      : route.abort()
  )
  await page.goto('/')
  await page.getByRole('button', { name: 'dog', exact: true }).click()
  const canvas = page.locator('.editor-shell canvas')
  const image = page.locator('.editor-image')
  await expect
    .poll(async () => (await canvas.boundingBox())?.width)
    .toBeGreaterThan(100)
  const control = key =>
    page.getByRole('button', { name: messages[key], exact: true })
  return { canvas, image, control, problems }
}

test('view navigation preserves the pointer anchor and aligns the original without editing', async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 960, height: 720 })
  const { canvas, image, control, problems } = await openExample(page, baseURL)
  const fit = await image.boundingBox()
  const x = fit.x + fit.width * 0.4
  const y = fit.y + fit.height * 0.3
  await expect(control('zoom_out')).toBeDisabled()
  await expect(control('pan_image')).toBeDisabled()
  await page.mouse.move(x, y)
  await page.mouse.wheel(0, -300)
  await expect
    .poll(async () => (await image.boundingBox()).width)
    .toBeGreaterThan(fit.width)
  const zoomed = await image.boundingBox()
  expect((x - zoomed.x) / zoomed.width).toBeCloseTo(0.4, 2)
  expect((y - zoomed.y) / zoomed.height).toBeCloseTo(0.3, 2)
  await page.keyboard.press('0')
  await expect.poll(() => image.boundingBox()).toEqual(fit)

  await control('zoom_in').click()
  await expect(page.locator('#view-zoom')).toHaveText('2×')
  const beforePan = await image.boundingBox()
  await canvas.hover()
  await page.keyboard.down('Space')
  await expect(canvas).toHaveCSS('cursor', 'grab')
  await page.mouse.down()
  await page.mouse.move(540, 400)
  await page.mouse.up()
  await page.keyboard.up('Space')
  await expect
    .poll(async () => (await image.boundingBox()).x)
    .toBeGreaterThan(beforePan.x + 50)
  await expect(canvas).toHaveCSS('cursor', 'none')
  await control('pan_image').click()
  await expect(control('pan_image')).toHaveAttribute('aria-pressed', 'true')
  await canvas.hover()
  await page.mouse.down()
  await page.mouse.move(10, 10, { steps: 4 })
  await page.mouse.up()
  const visible = await canvas.boundingBox()
  const moved = await image.boundingBox()
  expect(moved.x + moved.width).toBeCloseTo(visible.x + visible.width, 1)
  expect(moved.y + moved.height).toBeCloseTo(visible.y + visible.height, 1)
  await page.keyboard.press('Escape')
  await expect(control('pan_image')).toHaveAttribute('aria-pressed', 'false')

  await control('original').click()
  const original = page.getByRole('img', { name: messages.original })
  const slider = page.getByRole('slider', {
    name: messages.comparison_position,
  })
  await slider.click()
  const position = Number(await slider.inputValue())
  expect(Math.abs(position - 50)).toBeLessThanOrEqual(1)
  await slider.press('ArrowRight')
  expect(Number(await slider.inputValue())).toBe(position + 1)
  expect(await original.boundingBox()).toEqual(moved)
  const clip = await original.evaluate(node => getComputedStyle(node).clipPath)
  expect(Number.parseFloat(clip.split(' ').at(-1))).toBeCloseTo(
    visible.x -
      moved.x +
      (visible.width * Number(await slider.inputValue())) / 100,
    1
  )
  await page.setViewportSize({ width: 650, height: 630 })
  await expect
    .poll(async () => (await image.boundingBox()).width)
    .not.toBe(moved.width)
  expect(await original.boundingBox()).toEqual(await image.boundingBox())
  await control('fit_image').click()
  await expect(page.locator('#view-zoom')).toHaveText('1×')
  await expect(control('pan_image')).toBeDisabled()
  await control('original').click()
  await page.keyboard.press('=')
  await page.keyboard.press('=')
  await page.keyboard.press('=')
  await expect(control('zoom_in')).toBeDisabled()
  await expect(page.locator('#view-zoom')).toHaveText('8×')
  expect((await canvas.boundingBox()).width).toBeLessThanOrEqual(650)
  await page.keyboard.press('-')
  await expect(page.locator('#view-zoom')).toHaveText('4×')
  await expect(page.locator('.history-scrollbar')).toHaveCount(0)
  expect(problems).toEqual([])
})

test.describe('touch navigation', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 760 } })
  test('a pinch cancels the first stroke even when the second finger lands in the margin', async ({
    page,
    baseURL,
    browserName,
  }) => {
    test.skip(
      browserName !== 'chromium',
      'Multi-touch input uses the Chromium DevTools protocol'
    )
    const { canvas, image, control, problems } = await openExample(
      page,
      baseURL
    )
    const session = await page.context().newCDPSession(page)
    const touch = (type, points) =>
      session.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map(([x, y], id) => ({ id, x, y })),
      })
    const painted = () =>
      canvas.evaluate(node =>
        node
          .getContext('2d')
          .getImageData(0, 0, node.width, node.height)
          .data.some(value => value !== 0)
      )
    const bounds = await canvas.boundingBox()
    const x = Math.round(bounds.x + bounds.width / 2)
    const y = Math.round(bounds.y + bounds.height / 2)
    const margin = Math.floor(bounds.y - 15)
    await touch('touchStart', [[x, y]])
    await expect.poll(painted).toBe(true)
    await touch('touchStart', [
      [x, y],
      [x, margin],
    ])
    await expect.poll(painted).toBe(false)
    await touch('touchMove', [
      [x, y + (y - margin)],
      [x, margin],
    ])
    await touch('touchEnd', [])
    await expect(page.locator('#view-zoom')).toHaveText('2×')
    const before = await image.boundingBox()
    await touch('touchStart', [
      [x - 40, y],
      [x + 40, y],
    ])
    await touch('touchMove', [
      [x, y],
      [x + 80, y],
    ])
    await touch('touchEnd', [])
    await expect
      .poll(async () => (await image.boundingBox()).x)
      .toBeCloseTo(before.x + 40, 1)
    await control('original').tap()
    const slider = page.locator('.comparison-range')
    await slider.tap()
    await expect(slider).toHaveValue('50')
    await touch('touchStart', [
      [x - 40, y],
      [x + 40, y],
    ])
    await touch('touchMove', [
      [x - 80, y],
      [x + 80, y],
    ])
    await touch('touchEnd', [])
    await expect(page.locator('#view-zoom')).toHaveText('4×')
    await expect(slider).toHaveValue('50')
    await control('pan_image').tap()
    await expect(control('pan_image')).toHaveAttribute('aria-pressed', 'true')
    await touch('touchStart', [
      [x - 100, y],
      [x + 100, y],
    ])
    await touch('touchMove', [
      [x - 20, y],
      [x + 20, y],
    ])
    await expect(page.locator('#view-zoom')).toHaveText('1×')
    await touch('touchMove', [
      [x - 50, y],
      [x + 50, y],
    ])
    await touch('touchEnd', [])
    await expect(page.locator('#view-zoom')).toHaveText('2×')
    await expect(slider).toHaveValue('50')
    await control('original').tap()
    await expect(slider).toHaveCount(0)
    await expect(control('pan_image')).toHaveAttribute('aria-pressed', 'false')
    await control('fit_image').tap()
    await expect.poll(() => canvas.boundingBox()).toEqual(bounds)
    await expect.poll(painted).toBe(false)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(problems).toEqual([])
  })
})
