import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { type BrushStroke, drawStroke } from './brush'
import {
  FIT_VIEW,
  type ImageFrame,
  type ImageView,
  type Point,
  imagePoint,
  moveView,
  panView,
} from './imageView'

interface GestureOptions {
  frame: ImageFrame
  brushSize: number
  comparing: boolean
  disabled: boolean
  onStroke: (stroke: BrushStroke) => void
  onViewChange: (view: ImageView) => void
}

function pinchGeometry(points: Map<number, Point>) {
  const [a, b] = points.values()
  if (!a || !b) return
  return {
    center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
  }
}

function clientPoint(event: PointerEvent) {
  return { x: event.clientX, y: event.clientY }
}

export function useCanvasGestures({
  frame,
  brushSize,
  comparing,
  disabled,
  onStroke,
  onViewChange,
}: GestureOptions) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const contextRef = useRef<CanvasRenderingContext2D>()
  const brushRef = useRef<HTMLDivElement>(null)
  const previewTimeout = useRef<number>()
  const [hand, setHand] = useState(false)
  const [spaceHeld, setSpaceHeld] = useState(false)
  const [dragging, setDragging] = useState(false)
  const activeStroke = useRef<BrushStroke>()
  const latestFrame = useRef(frame)

  const hideBrush = useCallback(() => {
    window.clearTimeout(previewTimeout.current)
    if (brushRef.current) brushRef.current.hidden = true
  }, [])

  const previewBrush = useCallback(
    (size: number) => {
      const canvas = canvasRef.current
      const brush = brushRef.current
      if (!canvas || !brush) return
      setHand(false)
      const rect = canvas.getBoundingClientRect()
      const x = rect.left + (rect.width - size) / 2
      const y = rect.top + (rect.height - size) / 2
      brush.style.transform = `translate3d(${x}px, ${y}px, 0)`
      brush.hidden = false
      window.clearTimeout(previewTimeout.current)
      previewTimeout.current = window.setTimeout(hideBrush, 2000)
    },
    [hideBrush]
  )

  useLayoutEffect(() => {
    const context = canvasRef.current?.getContext('2d')
    if (!context) throw new Error('Unable to get editor canvas context')
    contextRef.current = context
    return () => {
      contextRef.current = undefined
    }
  }, [])

  const draw = useCallback(() => {
    const context = contextRef.current
    if (!context) return
    const { left, top, width, height, imageWidth, imageHeight } =
      latestFrame.current
    context.clearRect(0, 0, width, height)
    if (!activeStroke.current) return
    context.save()
    context.translate(-left, -top)
    drawStroke(context, activeStroke.current, undefined, {
      width: imageWidth,
      height: imageHeight,
    })
    context.restore()
  }, [])

  // A resize can happen during a stroke. Reproject it without replacing the
  // pointer listeners or allocating a bitmap as large as the zoomed image.
  useLayoutEffect(() => {
    latestFrame.current = frame
    if (activeStroke.current) draw()
  }, [frame, draw])

  const changeView = useCallback(
    (next: ImageView) => {
      if (activeStroke.current) return
      onViewChange(next)
    },
    [onViewChange]
  )

  const zoomBy = useCallback(
    (factor: number) => {
      const view = latestFrame.current
      changeView(moveView(view, view.zoom * factor))
    },
    [changeView]
  )

  useLayoutEffect(() => {
    if (disabled || hand) hideBrush()
  }, [hideBrush, disabled, hand])
  useLayoutEffect(() => {
    if (comparing) hideBrush()
    setHand(false)
  }, [comparing, hideBrush])
  useLayoutEffect(() => {
    // Don't replace the gesture handlers halfway through a pinch that
    // temporarily reaches fit and then spreads out again.
    if (!dragging && frame.zoom === 1) setHand(false)
  }, [dragging, frame.zoom])
  useLayoutEffect(() => hideBrush, [hideBrush])

  useLayoutEffect(() => {
    const canvas = canvasRef.current
    const brush = brushRef.current
    const surface = canvas?.parentElement
    const stage = stageRef.current
    if (!canvas || !brush || !surface || !stage || disabled) return
    let painting: number | undefined
    let pan: { id: number; from: Point; frame: ImageFrame } | undefined
    let pinch:
      | { center: Point; distance: number; frame: ImageFrame; origin: Point }
      | undefined
    const touches = new Map<number, Point>()
    let space = false
    let paintFrame: number | undefined
    let brushFrame: number | undefined
    let navigationFrame: number | undefined
    let pendingView: ImageView | undefined
    let brushX = 0
    let brushY = 0

    const positionBrush = (event: PointerEvent) => {
      if (comparing || hand || space || pan || pinch) return
      if (previewTimeout.current !== undefined) {
        window.clearTimeout(previewTimeout.current)
        previewTimeout.current = undefined
      }
      brushX = event.clientX - brushSize / 2
      brushY = event.clientY - brushSize / 2
      if (brushFrame !== undefined) return
      brushFrame = window.requestAnimationFrame(() => {
        brushFrame = undefined
        brush.style.transform = `translate3d(${brushX}px, ${brushY}px, 0)`
      })
      if (brush.hidden) brush.hidden = false
    }

    const finishStroke = () => {
      const stroke = activeStroke.current
      if (!stroke) return
      if (paintFrame !== undefined) window.cancelAnimationFrame(paintFrame)
      paintFrame = undefined
      activeStroke.current = undefined
      painting = undefined
      draw()
      return stroke
    }
    const append = (event: PointerEvent, rect: DOMRect) => {
      const stroke = activeStroke.current
      if (!stroke) return
      const point = imagePoint(
        latestFrame.current,
        event.clientX - rect.left,
        event.clientY - rect.top
      )
      const previous = stroke.pts.at(-1)
      if (previous?.x === point.x && previous.y === point.y) return
      stroke.pts.push(point)
      if (event.type === 'pointerup' || paintFrame !== undefined) return
      paintFrame = window.requestAnimationFrame(() => {
        paintFrame = undefined
        draw()
      })
    }
    const center = () => {
      const rect = canvas.getBoundingClientRect()
      return {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      }
    }
    // A pinch can deliver separate moves for both fingers within one frame.
    // Pan/pinch transforms are absolute relative to the gesture's starting view.
    const flushView = () => {
      if (navigationFrame !== undefined)
        window.cancelAnimationFrame(navigationFrame)
      navigationFrame = undefined
      if (pendingView) changeView(pendingView)
      pendingView = undefined
    }
    const scheduleView = (next: ImageView) => {
      pendingView = next
      navigationFrame ??= window.requestAnimationFrame(flushView)
    }
    const down = (event: PointerEvent) => {
      if (event.pointerType === 'touch') {
        if (!touches.size && !event.isPrimary) return
        touches.set(event.pointerId, clientPoint(event))
        if (touches.size > 1) {
          // The first finger may already have painted a preview. A pinch takes
          // ownership of both fingers and must never submit that stroke.
          event.preventDefault()
          if (touches.size === 2) {
            flushView()
            finishStroke()
            pan = undefined
            hideBrush()
            const start = pinchGeometry(touches)
            if (start)
              pinch = { ...start, frame: latestFrame.current, origin: center() }
            setDragging(true)
          }
          canvas.setPointerCapture(event.pointerId)
          return
        }
      }
      if (!(event.target instanceof Node) || !surface.contains(event.target))
        return
      if (!event.isPrimary || painting !== undefined || pan || pinch) return
      if (event.button === 1 || (event.button === 0 && (hand || space))) {
        event.preventDefault()
        hideBrush()
        canvas.setPointerCapture(event.pointerId)
        pan = {
          id: event.pointerId,
          from: clientPoint(event),
          frame: latestFrame.current,
        }
        setDragging(true)
        return
      }
      if (comparing || event.target !== canvas || event.button !== 0) return
      event.preventDefault()
      painting = event.pointerId
      canvas.setPointerCapture(event.pointerId)
      activeStroke.current = {
        pts: [],
        size: brushSize / latestFrame.current.imageWidth,
      }
      append(event, canvas.getBoundingClientRect())
    }

    const move = (event: PointerEvent) => {
      if (touches.has(event.pointerId)) {
        touches.set(event.pointerId, clientPoint(event))
        if (pinch) {
          const next = pinchGeometry(touches)
          if (next) {
            const { frame, distance, center, origin } = pinch
            scheduleView(
              moveView(
                frame,
                (frame.zoom * next.distance) / distance,
                { x: center.x - origin.x, y: center.y - origin.y },
                { x: next.center.x - origin.x, y: next.center.y - origin.y }
              )
            )
          }
          return
        }
      }
      if (pan?.id === event.pointerId) {
        scheduleView(
          panView(
            pan.frame,
            event.clientX - pan.from.x,
            event.clientY - pan.from.y
          )
        )
        return
      }
      if (event.target === canvas) positionBrush(event)
      if (painting !== event.pointerId) return
      event.preventDefault()
      const rect = canvas.getBoundingClientRect()
      // Keep coalesced pen samples and the final position, but draw once a frame.
      for (const sample of event.getCoalescedEvents?.() ?? [])
        append(sample, rect)
      append(event, rect)
    }

    const end = (event: PointerEvent) => {
      touches.delete(event.pointerId)
      if (pinch || pan?.id === event.pointerId) flushView()
      if (pinch && !touches.size) {
        pinch = undefined
        setDragging(false)
      }
      if (pan?.id === event.pointerId) {
        pan = undefined
        setDragging(false)
      }
      if (event.pointerType === 'touch') hideBrush()
      if (painting !== event.pointerId) return
      if (event.type === 'pointerup')
        append(event, canvas.getBoundingClientRect())
      const stroke = finishStroke()
      if (event.type === 'pointerup' && stroke) onStroke(stroke)
    }

    const cancel = () => {
      if (navigationFrame !== undefined)
        window.cancelAnimationFrame(navigationFrame)
      navigationFrame = undefined
      pendingView = undefined
      const ids = [...touches.keys(), painting, pan?.id]
      touches.clear()
      pan = pinch = undefined
      finishStroke()
      for (const id of ids) {
        if (id !== undefined && canvas.hasPointerCapture(id))
          canvas.releasePointerCapture(id)
      }
      space = false
      setSpaceHeld(false)
      setDragging(false)
    }
    const blur = () => {
      cancel()
      hideBrush()
    }
    const visibility = () => {
      if (document.hidden) blur()
    }
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || !event.deltaY)
        return
      const view = latestFrame.current
      if (view.zoom === 1 && event.deltaY > 0) return
      event.preventDefault()
      if (painting !== undefined || pan || pinch) return
      const unit =
        event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? view.height : 1
      const factor = Math.exp((-event.deltaY * unit) / 500)
      const origin = center()
      changeView(
        moveView(view, view.zoom * factor, {
          x: event.clientX - origin.x,
          y: event.clientY - origin.y,
        })
      )
    }
    const keyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.isComposing ||
        document.querySelector(
          'dialog[open], [role="dialog"][aria-modal="true"]'
        )
      )
        return
      if (
        event.key === 'Escape' &&
        !event.shiftKey &&
        (painting !== undefined || pan || pinch || hand || space)
      ) {
        event.preventDefault()
        cancel()
        setHand(false)
        return
      }
      const target = event.target
      if (
        painting !== undefined ||
        pan ||
        pinch ||
        (target instanceof HTMLElement &&
          (target.isContentEditable ||
            target.closest(
              'input:not([type="range"]), textarea, select, dialog, [role="dialog"]'
            )))
      )
        return
      const view = latestFrame.current
      if (event.key === ' ' && view.zoom > 1 && surface.matches(':hover')) {
        space = true
        setSpaceHeld(true)
        hideBrush()
      } else if (target instanceof HTMLInputElement) return
      else if (event.key === '+' || event.key === '=') zoomBy(2)
      else if (event.key === '-') zoomBy(0.5)
      else if (event.key === '0') changeView(FIT_VIEW)
      else if (view.zoom > 1 && event.key.startsWith('Arrow')) {
        const dx =
          Number(event.key === 'ArrowLeft') - Number(event.key === 'ArrowRight')
        const dy =
          Number(event.key === 'ArrowUp') - Number(event.key === 'ArrowDown')
        changeView(panView(view, (dx * view.width) / 8, (dy * view.height) / 8))
      } else return
      event.preventDefault()
    }
    const keyUp = (event: KeyboardEvent) => {
      if (event.key !== ' ' || !space) return
      space = false
      setSpaceHeld(false)
    }

    // A second finger can land in the margin of a letterboxed photo.
    const listeners = new AbortController()
    const { signal } = listeners
    const capture = { capture: true, signal }
    stage.addEventListener('pointerdown', down, capture)
    stage.addEventListener('pointermove', move, capture)
    stage.addEventListener('pointerup', end, capture)
    stage.addEventListener('pointercancel', end, capture)
    canvas.addEventListener('lostpointercapture', end, { signal })
    canvas.addEventListener('pointerenter', positionBrush, { signal })
    canvas.addEventListener('pointerleave', hideBrush, { signal })
    surface.addEventListener('wheel', wheel, { passive: false, signal })
    window.addEventListener('keydown', keyDown, { signal })
    window.addEventListener('keyup', keyUp, { signal })
    window.addEventListener('blur', blur, { signal })
    document.addEventListener('visibilitychange', visibility, { signal })
    return () => {
      listeners.abort()
      if (brushFrame !== undefined) window.cancelAnimationFrame(brushFrame)
      cancel()
    }
  }, [
    brushSize,
    comparing,
    disabled,
    hand,
    changeView,
    draw,
    hideBrush,
    onStroke,
    zoomBy,
  ])

  return {
    canvasRef,
    stageRef,
    brushRef,
    previewBrush,
    hand,
    toggleHand: () => setHand(current => !current),
    navigating: hand || spaceHeld || dragging,
    cursor: dragging ? 'grabbing' : hand || spaceHeld ? 'grab' : 'none',
    zoomBy,
    fit: () => changeView(FIT_VIEW),
  }
}
