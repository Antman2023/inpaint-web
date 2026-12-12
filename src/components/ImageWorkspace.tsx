import {
  ArrowsExpandIcon,
  HandIcon,
  MinusIcon,
  PlusIcon,
} from '@heroicons/react/outline'
import {
  forwardRef,
  type ReactNode,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react'
import type { BrushStroke } from '../brush'
import { message } from '../i18n'
import { FIT_VIEW, imageFrame, imageStyle, MAX_ZOOM } from '../imageView'
import { useCanvasGestures } from '../useCanvasGestures'
import ImageComparison from './ImageComparison'

interface WorkspaceProps {
  image: HTMLImageElement
  compareWith: string | undefined
  brushSize: number
  busy: boolean
  onStroke: (stroke: BrushStroke) => void
  historyControls: ReactNode
  children: ReactNode
}

export interface WorkspaceHandle {
  previewBrush: (size: number) => void
}

export default forwardRef<WorkspaceHandle, WorkspaceProps>(
  function ImageWorkspace(
    {
      image,
      compareWith,
      brushSize,
      busy,
      onStroke,
      historyControls,
      children,
    },
    ref
  ) {
    const [area, setArea] = useState({ width: 1, height: 1 })
    const [view, setView] = useState(FIT_VIEW)
    const frame = useMemo(
      () => imageFrame(area, image, view),
      [area, image, view]
    )
    const gestures = useCanvasGestures({
      frame,
      brushSize,
      comparing: !!compareWith,
      disabled: busy,
      onStroke,
      onViewChange: setView,
    })
    useImperativeHandle(ref, () => ({ previewBrush: gestures.previewBrush }), [
      gestures.previewBrush,
    ])

    useLayoutEffect(() => {
      const element = gestures.stageRef.current
      if (!element) return
      // Initialize before the first paint; ResizeObserver delivers its first
      // notification asynchronously, after the toolbar may already be enabled.
      const style = getComputedStyle(element)
      const bounds = element.getBoundingClientRect()
      const resize = (width: number, height: number) => {
        if (width < 1 || height < 1) return
        const next = { width: Math.floor(width), height: Math.floor(height) }
        setArea(previous =>
          previous.width === next.width && previous.height === next.height
            ? previous
            : next
        )
      }
      resize(
        bounds.width -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight),
        bounds.height -
          parseFloat(style.paddingTop) -
          parseFloat(style.paddingBottom)
      )
      // Observe the content box, including changes caused by wrapping controls
      // or translated labels rather than just window resize events.
      const observer = new ResizeObserver(entries => {
        const rect = entries[0]?.contentRect
        if (rect) resize(rect.width, rect.height)
      })
      observer.observe(element)
      return () => observer.disconnect()
    }, [gestures.stageRef])

    return (
      <>
        <div className="view-toolbar flex w-full max-w-5xl flex-none flex-wrap items-center justify-between gap-x-1 pt-2 sm:gap-x-4">
          {historyControls}
          <section
            aria-label={message('view_controls')}
            className="ml-auto flex items-center"
          >
            <button
              type="button"
              className="view-control"
              aria-label={message('zoom_out')}
              title={`${message('zoom_out')} (−)`}
              disabled={busy || frame.zoom === 1}
              onClick={() => gestures.zoomBy(0.5)}
            >
              <MinusIcon className="h-5 w-5" />
            </button>
            <button
              type="button"
              className="view-control min-w-[4.25rem] gap-1 text-sm font-semibold tabular-nums"
              aria-label={message('fit_image')}
              aria-describedby="view-zoom"
              title={`${message('fit_image')} (0)`}
              disabled={busy}
              onClick={gestures.fit}
            >
              <ArrowsExpandIcon className="h-4 w-4" />
              <span id="view-zoom" aria-live="polite">
                {Number(frame.zoom.toFixed(2))}×
              </span>
            </button>
            <button
              type="button"
              className="view-control"
              aria-label={message('zoom_in')}
              title={`${message('zoom_in')} (+)`}
              disabled={busy || frame.zoom === MAX_ZOOM}
              onClick={() => gestures.zoomBy(2)}
            >
              <PlusIcon className="h-5 w-5" />
            </button>
            <span
              aria-hidden="true"
              className="mx-1 h-5 w-px bg-line sm:mx-2"
            />
            <button
              type="button"
              className="view-control gap-2 sm:px-3"
              disabled={busy || frame.zoom === 1}
              aria-label={message('pan_image')}
              aria-pressed={gestures.hand}
              title={message('pan_hint')}
              onClick={gestures.toggleHand}
            >
              <HandIcon className="h-5 w-5" />
              <span className="hidden text-sm font-semibold sm:inline">
                {message('pan_image')}
              </span>
            </button>
          </section>
        </div>
        <div
          ref={gestures.stageRef}
          className={`image-stage relative flex min-h-60 w-full max-w-[min(92vw,90rem)] flex-1 shrink-0 items-center justify-center py-3 ${busy ? '' : 'touch-none'}`}
        >
          <div className="relative flex flex-none touch-none select-none overflow-hidden rounded-xl shadow-xl shadow-black/15">
            <img
              src={image.src}
              alt=""
              draggable={false}
              className="editor-image transparency-grid pointer-events-none absolute max-w-none"
              style={imageStyle(frame)}
            />
            <canvas
              ref={gestures.canvasRef}
              width={frame.width}
              height={frame.height}
              className="relative"
              style={{ cursor: gestures.cursor }}
            />
            {compareWith && (
              <ImageComparison
                source={compareWith}
                frame={frame}
                navigating={gestures.navigating}
              />
            )}
          </div>
          {children}
        </div>
        <div
          ref={gestures.brushRef}
          hidden
          aria-hidden="true"
          className="fixed left-0 top-0 rounded-full border border-white/50 bg-red-500/45 shadow-[0_0_0_1px_rgba(0,0,0,0.25)] pointer-events-none"
          style={{ width: brushSize, height: brushSize }}
        />
      </>
    )
  }
)
