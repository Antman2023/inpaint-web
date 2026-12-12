const { test, expect } = require('@playwright/test')
const { readFile } = require('node:fs/promises')
const messages = require('../../messages/en.json')

test('a zoomed stroke reaches the full image, retries after resize and exports at source size', async ({
  page,
  baseURL,
}) => {
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => localStorage.setItem('inpaint-language', 'en'))
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin === baseURL) return route.continue()
    if (/\/ort\.[\w-]+\.min\.js$/.test(url.pathname))
      return route.fulfill({
        contentType: 'application/javascript',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: `window.__feeds = []; window.__sessions = 0;
        window.ort = { env: { wasm: {} },
          Tensor: class { constructor(type, data, dims) { Object.assign(this, {type, data, dims}) } },
          InferenceSession: { create: async () => {
            window.__sessions++;
            return { inputNames: ['image', 'mask'], outputNames: ['output'], run: async feed => {
              window.__feeds.push({ image: Array.from(feed.image.data), mask: Array.from(feed.mask.data) });
              if (window.__feeds.length === 1) throw new Error('Retry this stroke');
              // Deliberately change every pixel. Only the stroke may reach history.
              const data = new Uint8Array(feed.image.data.length).fill(window.__feeds.length);
              return { output: { data, dims: feed.image.dims } };
            } };
          } }
        };`,
      })
    return route.abort()
  })
  await page.goto('/')
  const png = await page.evaluate(async () => {
    const { saveModel } = await import('/src/adapters/cache.ts')
    await saveModel('inpaint', new Uint8Array([1, 2, 3, 4]).buffer)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 256
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#4488bb'
    ctx.fillRect(0, 0, 256, 256)
    return canvas.toDataURL().split(',')[1]
  })
  await page.locator('input[type="file"]').setInputFiles({
    name: 'retry.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  })
  const toolbar = page.locator('.editor-shell fieldset')
  await expect(toolbar).toHaveJSProperty('disabled', false)
  const zoomIn = page.getByRole('button', {
    name: messages.zoom_in,
    exact: true,
  })
  await zoomIn.click()
  await zoomIn.click()
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('#view-zoom')).toHaveText('4×')
  const image = await page.locator('.editor-image').boundingBox()
  const viewport = await page.locator('.editor-shell canvas').boundingBox()
  expect(image.width).toBeGreaterThan(viewport.width)
  const stroke = async y => {
    const bounds = await page.locator('.editor-shell canvas').boundingBox()
    await page.mouse.move(
      bounds.x + bounds.width * 0.3,
      bounds.y + bounds.height * y
    )
    await page.mouse.down()
    await page.mouse.move(
      bounds.x + bounds.width * 0.7,
      bounds.y + bounds.height * y,
      { steps: 5 }
    )
    await page.mouse.up()
  }
  await stroke(0.3)
  const failure = page.getByRole('dialog', {
    name: messages.processing_failed,
    exact: true,
  })
  await expect(failure.getByRole('alert')).toHaveText('Retry this stroke')
  await expect(page.locator('.history-scrollbar')).toHaveCount(0)
  // Measure what actually went to the model, independently of the viewport math.
  const bounds = await page.evaluate(() => {
    const mask = window.__feeds[0].mask
    let left = 256,
      top = 256,
      right = 0,
      bottom = 0
    for (const [index, pixel] of mask.entries()) {
      if (pixel !== 0) continue
      const x = index % 256,
        y = Math.floor(index / 256)
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x + 1)
      bottom = Math.max(bottom, y + 1)
    }
    return { left, top, right, bottom, pixels: mask.length }
  })
  expect(bounds.pixels).toBe(256 * 256)
  const scale = 256 / image.width
  const y = viewport.y + viewport.height * 0.3 - image.y
  for (const [actual, expected] of [
    [bounds.left, viewport.x + viewport.width * 0.3 - image.x - 20],
    [bounds.right, viewport.x + viewport.width * 0.7 - image.x + 20],
    [bounds.top, y - 20],
    [bounds.bottom, y + 20],
  ])
    expect(Math.abs(actual - expected * scale)).toBeLessThan(1.2)
  await page.setViewportSize({ width: 900, height: 640 })
  await failure
    .getByRole('button', { name: messages.repair_retry, exact: true })
    .click()
  await expect(page.locator('.history-scrollbar img')).toHaveCount(1)
  await expect(toolbar).toHaveJSProperty('disabled', false)
  await expect(toolbar).toBeFocused()
  expect(
    await page.evaluate(() => {
      const [first, retried] = window.__feeds
      return (
        first.mask.includes(0) &&
        first.mask.includes(255) &&
        JSON.stringify(first) === JSON.stringify(retried)
      )
    })
  ).toBe(true)
  await stroke(0.7)
  await expect(page.locator('.history-scrollbar img')).toHaveCount(2)
  await expect(toolbar).toHaveJSProperty('disabled', false)
  expect(
    await page.evaluate(() => ({
      runs: window.__feeds.length,
      sessions: window.__sessions,
      newSelection:
        JSON.stringify(window.__feeds[1].mask) !==
        JSON.stringify(window.__feeds[2].mask),
      oldSelectionCleared: window.__feeds[1].mask.every(
        (value, index) => value !== 0 || window.__feeds[2].mask[index] === 255
      ),
    }))
  ).toEqual({
    runs: 3,
    sessions: 1,
    newSelection: true,
    oldSelectionCleared: true,
  })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const firstDifference = await page
    .locator('.editor-image')
    .evaluate(async image => {
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const ctx = canvas.getContext('2d')
      ctx.drawImage(image, 0, 0)
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
      const [, first, second] = window.__feeds
      for (let i = 0; i < first.mask.length; i++) {
        for (let channel = 0; channel < 3; channel++) {
          const original = first.image[channel * first.mask.length + i]
          const expected =
            second.mask[i] === 0 ? 3 : first.mask[i] === 0 ? 2 : original
          const actual = pixels[i * 4 + channel]
          if (actual !== expected) return { i, channel, expected, actual }
        }
      }
      return null
    })
  expect(firstDifference).toBeNull()
  await page.setViewportSize({ width: 568, height: 320 })
  await expect(page.locator('#view-zoom')).toHaveText('4×')
  await expect(toolbar).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.editor-shell canvas')).toBeInViewport({
    ratio: 1,
  })
  const completed = page.waitForEvent('download')
  await page
    .getByRole('button', { name: messages.download, exact: true })
    .click()
  const download = await completed
  expect(download.suggestedFilename()).toBe('retry-edited.png')
  const pngBytes = await readFile(await download.path())
  expect([pngBytes.readUInt32BE(16), pngBytes.readUInt32BE(20)]).toEqual([
    256, 256,
  ])
  expect(errors).toEqual([])
})
