const BATCH_PIXELS = 1_000_000

// The model can round colors even outside the painted area. Copy unselected
// runs back in-place before releasing the inputs, without another image buffer.
export async function restoreUnmaskedPixels(
  output: Uint8Array,
  source: Uint8Array,
  mask: Uint8Array,
  signal?: AbortSignal
) {
  signal?.throwIfAborted()
  const pixels = mask.length
  if (source.length !== pixels * 3 || output.length !== source.length)
    throw new Error('RGB data length does not match the mask')
  for (let start = 0; start < pixels; start += BATCH_PIXELS) {
    if (start) {
      await new Promise(resolve => setTimeout(resolve, 0))
      signal?.throwIfAborted()
    }
    const end = Math.min(pixels, start + BATCH_PIXELS)
    // The binary mask is 0 at a brush mark and 255 everywhere else.
    let i = start
    while (i < end) {
      if (mask[i] === 0) {
        i++
        continue
      }
      const from = i++
      while (i < end && mask[i] === 255) i++
      for (let channel = 0; channel < 3; channel++) {
        const base = channel * pixels
        if (i - from >= 16) {
          output.set(source.subarray(base + from, base + i), base + from)
        } else {
          // Avoid allocating three subarray views for each tiny gap.
          for (let j = base + from; j < base + i; j++) {
            const value = source[j]
            if (value === undefined) throw new Error('Incomplete source pixels')
            output[j] = value
          }
        }
      }
    }
  }
}

// Convert model CHW output into canvas RGBA in bounded batches so the output
// stage can paint and accept cancellation before allocating an encoded result.
export async function planarToImageData(
  rgb: Uint8Array,
  alpha: Uint8Array | undefined,
  width: number,
  height: number,
  signal?: AbortSignal
) {
  signal?.throwIfAborted()
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1
  ) {
    throw new Error('Image has invalid dimensions')
  }
  const pixels = width * height
  if (rgb.length !== pixels * 3 || (alpha && alpha.length !== pixels)) {
    throw new Error('Pixel data length does not match image dimensions')
  }
  const data = new Uint8ClampedArray(pixels * 4)
  for (let start = 0; start < pixels; start += BATCH_PIXELS) {
    await new Promise(resolve => setTimeout(resolve, 0))
    signal?.throwIfAborted()
    if (rgb.length !== pixels * 3 || (alpha && alpha.length !== pixels)) {
      throw new Error('Pixel data became unavailable during conversion')
    }
    const end = Math.min(pixels, start + BATCH_PIXELS)
    // Write each RGBA pixel together instead of traversing the output four
    // times and invoking a callback for every channel of every pixel.
    for (let i = start, offset = start * 4; i < end; i++, offset += 4) {
      data[offset] = rgb[i] ?? 0
      data[offset + 1] = rgb[pixels + i] ?? 0
      data[offset + 2] = rgb[pixels * 2 + i] ?? 0
      data[offset + 3] = alpha?.[i] ?? 255
    }
  }
  return new ImageData(data, width, height)
}
