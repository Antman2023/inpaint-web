// Run from the Vite development server; no models or editor state are needed.
import {
  readImageChannels,
  readResizedMask,
} from '../src/adapters/preprocess.ts'
import { drawStroke } from '../src/brush.ts'

// Compare the cropped rasterization against a full-size native canvas, including
// points at the image boundary and a long stroke spanning multiple readbacks.
export async function runStrokeMaskSmoke() {
  const reference = document.createElement('canvas')
  let reads = []
  const read = CanvasRenderingContext2D.prototype.getImageData
  const compare = async (width, height, size, pts) => {
    reference.width = width
    reference.height = height
    const stroke = { size, pts }
    const ctx = reference.getContext('2d', { willReadFrequently: false })
    drawStroke(ctx, stroke, 'white')
    const rgba = read.call(ctx, 0, 0, width, height).data
    reads = []
    const selected = await readResizedMask(stroke, width, height)
    if (selected.length !== width * height)
      throw new Error('Incomplete stroke mask')
    for (let i = 0; i < selected.length; i++) {
      if (selected[i] !== (rgba[i * 4 + 3] ? 0 : 255))
        throw new Error(`Stroke coverage differs at pixel ${i}`)
    }
  }
  try {
    CanvasRenderingContext2D.prototype.getImageData = function (...args) {
      reads.push([this.canvas.width, this.canvas.height])
      return read.apply(this, args)
    }
    await compare(2048, 1536, 1 / 32, [{ x: 0.75, y: 0.25 }])
    const localReadbacks = reads
    await compare(1201, 1207, 0.04, [
      { x: 0.1, y: 0.1 },
      { x: 0.9, y: 0.9 },
    ])
    const strips = reads.length
    await compare(256, 128, 0.125, [{ x: 1, y: 0 }])
    const tiny = await readResizedMask(
      { size: 0.001, pts: [{ x: 0.5, y: 0.5 }] },
      16,
      8
    )
    return { localReadbacks, strips, tinyTapSelected: tiny.includes(0) }
  } finally {
    CanvasRenderingContext2D.prototype.getImageData = read
    reference.width = reference.height = 0
  }
}

export async function runPreprocessSmoke() {
  const source = document.createElement('canvas')
  const reference = document.createElement('canvas')
  const image = new Image()
  const width = 1021,
    height = 1023,
    pixels = width * height
  const assert = (condition, message) => {
    if (!condition) throw new Error(message)
  }
  try {
    source.width = 257
    source.height = 259
    const ctx = source.getContext('2d')
    const gradient = ctx.createLinearGradient(0, 0, 257, 259)
    gradient.addColorStop(0, 'rgba(13,35,177,.2)')
    gradient.addColorStop(0.5, 'white')
    gradient.addColorStop(1, 'rgba(221,51,19,.8)')
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, 257, 259)
    ctx.fillStyle = 'white'
    ctx.fillRect(64, 64, 100, 100)
    reference.width = width
    reference.height = height
    const ref = reference.getContext('2d', { willReadFrequently: false })
    ref.drawImage(source, 0, 0, width, height)
    const maskPixels = ref.getImageData(0, 0, width, height).data
    const mask = await readResizedMask(source, width, height)
    for (let i = 0; i < pixels; i++) {
      const offset = i * 4
      const gray =
        (4899 * maskPixels[offset] +
          9617 * maskPixels[offset + 1] +
          1868 * maskPixels[offset + 2] +
          8192) >>
        14
      assert(mask[i] === (gray === 255 ? 0 : 255), `Mask differs at pixel ${i}`)
    }
    image.src = reference.toDataURL()
    await image.decode()
    // Start with a fresh backing store, matching the production draw exactly.
    reference.width = width
    ref.drawImage(image, 0, 0, width, height)
    const rgba = ref.getImageData(0, 0, width, height).data
    for (const normalize of [false, true]) {
      const result = await readImageChannels(image, normalize)
      for (let i = 0; i < pixels; i++) {
        for (let c = 0; c < 3; c++) {
          const value = rgba[i * 4 + c]
          const expected = normalize ? Math.fround(value / 255) : value
          assert(
            result.rgb[c * pixels + i] === expected,
            `RGB differs at pixel ${i}, channel ${c}, normalized=${normalize}`
          )
        }
        assert(
          (result.alpha?.[i] ?? 255) === rgba[i * 4 + 3],
          `Opacity differs at pixel ${i}`
        )
      }
    }
    return { pixelsChecked: pixels, rgbModes: 2, scaledMask: 'passed' }
  } finally {
    image.removeAttribute('src')
    source.width = source.height = reference.width = reference.height = 0
  }
}
