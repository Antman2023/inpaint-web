import { type BrushStroke, drawStroke } from '../brush'

type PixelSource = HTMLImageElement | HTMLCanvasElement
export type MaskSource = PixelSource | BrushStroke

function dimensions(image: PixelSource) {
  return 'naturalWidth' in image
    ? { width: image.naturalWidth, height: image.naturalHeight }
    : { width: image.width, height: image.height }
}

function validateDimensions(width: number, height: number) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1
  )
    throw new Error('Image has invalid dimensions')
}

async function readPixelBatches(
  width: number,
  height: number,
  paint: (context: CanvasRenderingContext2D) => void,
  consume: (data: Uint8ClampedArray, start: number) => void,
  signal?: AbortSignal,
  region = { left: 0, top: 0, columns: width, rows: height }
) {
  await yieldForCancellation(signal)
  const canvas = document.createElement('canvas')
  try {
    canvas.width = width
    canvas.height = height
    // Explicit false avoids Chromium switching readback paths between strips,
    // which can change rounding of semi-transparent RGB values.
    const ctx = canvas.getContext('2d', { willReadFrequently: false })
    if (!ctx) throw new Error('Unable to get canvas context')
    // Draw once so scaling and interpolation are identical across strip edges.
    paint(ctx)
    // Bound each temporary RGBA array instead of reading the entire image at once.
    const { left, top, columns, rows } = region
    const rowsPerBatch = Math.max(1, Math.floor(1_000_000 / columns))
    for (let y = 0; y < rows; y += rowsPerBatch) {
      await yieldForCancellation(signal)
      const count = Math.min(rowsPerBatch, rows - y)
      consume(ctx.getImageData(left, top + y, columns, count).data, y * columns)
    }
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

async function yieldForCancellation(signal?: AbortSignal) {
  signal?.throwIfAborted()
  await new Promise(resolve => setTimeout(resolve, 0))
  signal?.throwIfAborted()
}

export function readImageChannels(
  image: HTMLImageElement,
  normalize: true,
  signal?: AbortSignal
): Promise<{ rgb: Float32Array; alpha?: Uint8Array }>
export function readImageChannels(
  image: HTMLImageElement,
  normalize?: false,
  signal?: AbortSignal
): Promise<{ rgb: Uint8Array; alpha?: Uint8Array }>
export async function readImageChannels(
  image: HTMLImageElement,
  normalize = false,
  signal?: AbortSignal
): Promise<{ rgb: Uint8Array | Float32Array; alpha?: Uint8Array }> {
  signal?.throwIfAborted()
  const { width, height } = dimensions(image)
  validateDimensions(width, height)
  const pixels = width * height
  const rgb = normalize
    ? new Float32Array(pixels * 3)
    : new Uint8Array(pixels * 3)
  let alpha: Uint8Array | undefined
  await readPixelBatches(
    width,
    height,
    ctx => ctx.drawImage(image, 0, 0, width, height),
    (data, start) => {
      for (let local = 0; local < data.length / 4; local++) {
        const i = start + local
        const offset = local * 4
        const red = data[offset]
        const green = data[offset + 1]
        const blue = data[offset + 2]
        const opacity = data[offset + 3]
        if (
          red === undefined ||
          green === undefined ||
          blue === undefined ||
          opacity === undefined
        ) {
          throw new Error('Canvas returned incomplete pixel data')
        }
        rgb[i] = normalize ? red / 255 : red
        rgb[pixels + i] = normalize ? green / 255 : green
        rgb[pixels * 2 + i] = normalize ? blue / 255 : blue
        if (!alpha && opacity !== 255) {
          // Opaque images need no extra plane. Earlier pixels are known to be opaque.
          alpha = new Uint8Array(pixels)
          alpha.fill(255, 0, i)
        }
        if (alpha) alpha[i] = opacity
      }
    },
    signal
  )
  return alpha ? { rgb, alpha } : { rgb }
}

export function readMask(image: PixelSource, signal?: AbortSignal) {
  const { width, height } = dimensions(image)
  return readResizedMask(image, width, height, signal)
}

// Translating a path into a cropped bitmap changes edge coverage on some
// rasterizers. Keep native canvas coordinates and restrict only the readback.
async function readStrokeMask(
  stroke: BrushStroke,
  width: number,
  height: number,
  signal?: AbortSignal
) {
  const output = new Uint8Array(width * height).fill(255)
  if (!stroke.size || !stroke.pts.length) return output
  // At high magnification one output pixel can be wider than the brush.
  const diameter = Math.max(1, stroke.size * width)
  // Include the antialiasing fringe beyond the geometric bounds.
  const radius = diameter / 2 + 1
  let minX = width,
    minY = height,
    maxX = 0,
    maxY = 0
  for (const { x, y } of stroke.pts) {
    minX = Math.min(minX, x * width)
    minY = Math.min(minY, y * height)
    maxX = Math.max(maxX, x * width)
    maxY = Math.max(maxY, y * height)
  }
  const left = Math.max(0, Math.floor(minX - radius))
  const top = Math.max(0, Math.floor(minY - radius))
  const columns = Math.min(width, Math.ceil(maxX + radius)) - left
  const rows = Math.min(height, Math.ceil(maxY + radius)) - top
  let rowOffset = top * width + left
  await readPixelBatches(
    width,
    height,
    ctx =>
      drawStroke(ctx, { pts: stroke.pts, size: diameter / width }, 'white'),
    data => {
      // White on a transparent canvas: coverage marks the selected pixels.
      for (let start = 0; start < data.length; start += columns * 4) {
        for (let x = 0; x < columns; x++) {
          if (data[start + x * 4 + 3]) output[rowOffset + x] = 0
        }
        rowOffset += width
      }
    },
    signal,
    { left, top, columns, rows }
  )
  return output
}

export async function readResizedMask(
  image: MaskSource,
  width: number,
  height: number,
  signal?: AbortSignal
) {
  signal?.throwIfAborted()
  validateDimensions(width, height)
  if ('pts' in image) return readStrokeMask(image, width, height, signal)
  const output = new Uint8Array(width * height)
  await readPixelBatches(
    width,
    height,
    ctx => ctx.drawImage(image, 0, 0, width, height),
    (data, start) => {
      for (let i = 0; i < data.length / 4; i++) {
        const red = data[i * 4]
        const green = data[i * 4 + 1]
        const blue = data[i * 4 + 2]
        if (red === undefined || green === undefined || blue === undefined) {
          throw new Error('Canvas returned incomplete pixel data')
        }
        // Match OpenCV's existing white-mask decision, including near-white pixels.
        const gray = (4899 * red + 9617 * green + 1868 * blue + 8192) >> 14
        output[start + i] = gray === 255 ? 0 : 255
      }
    },
    signal
  )
  return output
}
