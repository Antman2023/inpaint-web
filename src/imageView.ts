export interface Point {
  x: number
  y: number
}

export interface Size {
  width: number
  height: number
}

// Zoom is relative to fit. Keep the center in image coordinates so resizing
// the workspace or changing between a photo and its 4× result preserves it.
export const FIT_VIEW = { zoom: 1, centerX: 0.5, centerY: 0.5 }
export type ImageView = typeof FIT_VIEW
export const MAX_ZOOM = 8

function viewport(area: Size, fit: Size, zoom: number) {
  const imageWidth = Math.max(1, Math.round(fit.width * zoom))
  const imageHeight = Math.max(1, Math.round(fit.height * zoom))
  return {
    width: Math.min(imageWidth, area.width),
    height: Math.min(imageHeight, area.height),
    imageWidth,
    imageHeight,
  }
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

export function imageFrame(
  area: Size,
  image: Pick<HTMLImageElement, 'naturalWidth' | 'naturalHeight'>,
  view: ImageView
) {
  const { naturalWidth, naturalHeight } = image
  const scale = Math.min(area.width / naturalWidth, area.height / naturalHeight)
  const fit = { width: naturalWidth * scale, height: naturalHeight * scale }
  const box = viewport(area, fit, view.zoom)
  const { imageWidth, imageHeight, width, height } = box
  const left = clamp(
    view.centerX * imageWidth - width / 2,
    0,
    imageWidth - width
  )
  const top = clamp(
    view.centerY * imageHeight - height / 2,
    0,
    imageHeight - height
  )
  return { ...box, area, fit, left, top, zoom: view.zoom }
}

export type ImageFrame = ReturnType<typeof imageFrame>

// Both points are offsets from the viewport center. Keeping the source point
// under the destination handles wheel zoom, a drag and a moving pinch together.
export function moveView(
  frame: ImageFrame,
  zoom: number,
  from: Point = { x: 0, y: 0 },
  to: Point = from
) {
  zoom = clamp(zoom, 1, MAX_ZOOM)
  if (zoom === 1) return FIT_VIEW
  const next = viewport(frame.area, frame.fit, zoom)
  const x = (frame.left + frame.width / 2 + from.x) / frame.imageWidth
  const y = (frame.top + frame.height / 2 + from.y) / frame.imageHeight
  const halfX = next.width / (2 * next.imageWidth)
  const halfY = next.height / (2 * next.imageHeight)
  return {
    zoom,
    centerX: clamp(x - to.x / next.imageWidth, halfX, 1 - halfX),
    centerY: clamp(y - to.y / next.imageHeight, halfY, 1 - halfY),
  }
}

export function imagePoint(frame: ImageFrame, x: number, y: number): Point {
  return {
    x: (frame.left + clamp(x, 0, frame.width)) / frame.imageWidth,
    y: (frame.top + clamp(y, 0, frame.height)) / frame.imageHeight,
  }
}

export function panView(frame: ImageFrame, dx: number, dy: number) {
  return moveView(frame, frame.zoom, { x: 0, y: 0 }, { x: dx, y: dy })
}

export function imageStyle(frame: ImageFrame) {
  return {
    width: frame.imageWidth,
    height: frame.imageHeight,
    left: -frame.left,
    top: -frame.top,
  }
}
