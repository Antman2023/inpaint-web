import { imageDataToBlob, withImage } from '../imageResources'
import {
  type MaskSource,
  readImageChannels,
  readResizedMask,
} from './preprocess'
import {
  getSession,
  withRuntime,
  type SessionStage,
  type ModelProgress,
} from './runtime'
import { planarToImageData, restoreUnmaskedPixels } from './postprocess'
import type { InferenceSession } from 'onnxruntime-web'

export type InpaintStage =
  | SessionStage
  | 'processing_prepare'
  | 'processing_inference'
  | 'processing_output'

async function inpaintPixels(
  image: HTMLImageElement,
  mask: MaskSource,
  session: InferenceSession,
  onStage?: (stage: InpaintStage) => void,
  signal?: AbortSignal
) {
  const imageInputName = session.inputNames[0]
  const maskInputName = session.inputNames[1]
  const outputName = session.outputNames[0]
  if (!imageInputName || !maskInputName || !outputName) {
    throw new Error(
      'Inpainting model is missing required input or output names'
    )
  }
  const { naturalWidth: width, naturalHeight: height } = image
  const { rgb, alpha } = await readImageChannels(image, false, signal)
  const selection = await readResizedMask(mask, width, height, signal)
  const feed = {
    [imageInputName]: new ort.Tensor('uint8', rgb, [1, 3, height, width]),
    [maskInputName]: new ort.Tensor('uint8', selection, [1, 1, height, width]),
  }
  onStage?.('processing_inference')
  // Give the browser a chance to paint status and deliver cancellation.
  await new Promise(resolve => setTimeout(resolve, 16))
  signal?.throwIfAborted()
  // Do not race active inference: the runtime lock must outlive session.run.
  const output = (await session.run(feed))[outputName]
  signal?.throwIfAborted()
  onStage?.('processing_output')
  if (!(output?.data instanceof Uint8Array))
    throw new TypeError('Expected a uint8 output tensor')
  if (
    output.dims.join(',') !== `1,3,${height},${width}` ||
    output.data.length !== width * height * 3
  )
    throw new Error('Unexpected inpainting output shape or data length')
  await restoreUnmaskedPixels(output.data, rgb, selection, signal)
  // Drop RGB and mask inputs before the asynchronous output conversion.
  return { rgb: output.data, alpha }
}

export default function run(
  source: File | HTMLImageElement,
  mask: MaskSource,
  onStage?: (stage: InpaintStage) => void,
  signal?: AbortSignal,
  onModelProgress?: (status: ModelProgress) => void
): Promise<Blob> {
  return withRuntime(
    () =>
      withImage(source, signal, async image => {
        const session = await getSession(
          'inpaint',
          onStage,
          signal,
          onModelProgress
        )
        signal?.throwIfAborted()
        onStage?.('processing_prepare')
        const { naturalWidth: width, naturalHeight: height } = image
        const { rgb, alpha } = await inpaintPixels(
          image,
          mask,
          session,
          onStage,
          signal
        )
        const result = await planarToImageData(
          rgb,
          alpha,
          width,
          height,
          signal
        )
        return imageDataToBlob(result, signal)
      }),
    signal
  )
}
