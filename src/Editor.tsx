// @refresh reset
// Hot updates need fresh controllers and history URLs after cleanup releases them.
import { DownloadIcon, EyeIcon } from '@heroicons/react/outline'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  useRef,
  useReducer,
} from 'react'
import Button from './components/Button'
import Slider from './components/Slider'
import { downloadImage, imageFileName, useImage } from './utils'
import {
  createHistoryEntry,
  releaseEntry,
  type HistoryEntry,
} from './imageResources'
import Progress from './components/Progress'
import { waitForAbort } from './cancellation'
import Modal from './components/Modal'
import { message } from './i18n'
import type { InpaintStage } from './adapters/inpainting'
import { getSession, withRuntime, warmupInpaint } from './adapters/runtime'
import type { UpscaleStatus } from './adapters/superResolution'
import { historyReducer } from './history'
import { getUpscalePlan } from './imageSize'
import RepairRuntime from './components/RepairRuntime'
import HistoryControls from './components/HistoryControls'
import ImageWorkspace, {
  type WorkspaceHandle,
} from './components/ImageWorkspace'
import type { BrushStroke } from './brush'

interface EditorProps {
  file: File
}

export default function Editor(props: EditorProps) {
  const { file } = props
  const [lifetime] = useState(() => new AbortController())
  useEffect(() => {
    // Prepare while the user positions the image and paints the mask.
    void warmupInpaint(lifetime.signal).catch(error => {
      if (!lifetime.signal.aborted) console.warn('Model warmup failed', error)
    })
  }, [lifetime])
  const [brushSize, setBrushSize] = useState(40)
  const [original, isOriginalLoaded, imageError, retryImage] = useImage(file)
  const [history, dispatchHistory] = useReducer(historyReducer<HistoryEntry>, {
    entries: [],
    index: -1,
  })
  const currentRender = history.entries[history.index]?.image
  const sourceImage = currentRender ?? original
  const upscalePlan = getUpscalePlan(
    sourceImage.naturalWidth,
    sourceImage.naturalHeight
  )
  const canUndo = history.index >= 0
  const canRedo = history.index < history.entries.length - 1
  const workspaceRef = useRef<WorkspaceHandle>(null)
  const [showOriginal, setShowOriginal] = useState(false)
  const [hoveredEntryId, setHoveredEntryId] = useState<number>()
  const displayImage = showOriginal
    ? sourceImage
    : (history.entries.find(entry => entry.id === hoveredEntryId)?.image ??
      sourceImage)
  const [isInpaintingLoading, setIsProcessingLoading] = useState(false)
  const [processingError, setProcessingError] = useState<
    | { operation: 'inpaint'; details: string; retry: () => void }
    | { operation: 'upscale'; details: string }
  >()
  const [generateProgress, setGenerateProgress] = useState(0)
  const [upscaleStatus, setUpscaleStatus] = useState<UpscaleStatus>()
  const processingBusy = useRef(false)
  const operationRef = useRef<AbortController>()
  const [cancelling, setCancelling] = useState(false)
  const toolbarRef = useRef<HTMLFieldSetElement>(null)
  useEffect(() => {
    // Import removes the focused file input or example button. Restore a useful
    // keyboard starting point without stealing focus from navigation or dialogs.
    if (isOriginalLoaded && document.activeElement === document.body) {
      toolbarRef.current?.focus({ preventScroll: true })
    }
  }, [isOriginalLoaded])
  const [ownedEntries] = useState(() => new Map<number, HistoryEntry>())
  const nextEntryId = useRef(0)
  useLayoutEffect(() => {
    const retained = new Set(history.entries.map(entry => entry.id))
    for (const [id, entry] of ownedEntries) {
      if (!retained.has(id)) {
        releaseEntry(entry)
        ownedEntries.delete(id)
      }
    }
  }, [history.entries, ownedEntries])

  const cancelProcessing = useCallback(() => {
    if (!operationRef.current || operationRef.current.signal.aborted) return
    setCancelling(true)
    operationRef.current.abort()
  }, [])
  const [downloaded, setDownloaded] = useState(true)
  const [downloadProgress, setDownloadProgress] = useState<number | null>(0)
  const [inpaintStage, setInpaintStage] = useState<InpaintStage | null>(null)
  const [inpaintModelProgress, setInpaintModelProgress] = useState<
    number | null
  >()
  const mountedRef = useRef(true)

  const onloading = useCallback(() => {
    const controller = new AbortController()
    const abort = () => controller.abort(lifetime.signal.reason)
    lifetime.signal.addEventListener('abort', abort, { once: true })
    if (lifetime.signal.aborted) abort()
    operationRef.current = controller
    setCancelling(false)
    setHoveredEntryId(undefined)
    setProcessingError(undefined)
    processingBusy.current = true
    setIsProcessingLoading(true)
    setInpaintStage('processing_model')
    setInpaintModelProgress(undefined)
    return {
      signal: controller.signal,
      close: () => {
        lifetime.signal.removeEventListener('abort', abort)
        operationRef.current = undefined
        processingBusy.current = false
        if (mountedRef.current) {
          setCancelling(false)
          setInpaintStage(null)
          setInpaintModelProgress(undefined)
          setIsProcessingLoading(false)
          window.requestAnimationFrame(() => {
            const toolbar = toolbarRef.current
            const focused = document.activeElement
            // Wait for disabled controls and transient dialogs to settle. Keep
            // focus the user moved elsewhere while an inference was finishing.
            if (
              mountedRef.current &&
              !processingBusy.current &&
              !document.querySelector(
                'dialog[open], [role="dialog"][aria-modal="true"]'
              ) &&
              (focused === document.body ||
                (controller.signal.aborted && toolbar?.contains(focused)))
            )
              toolbar?.focus({ preventScroll: true })
          })
        }
      },
    }
  }, [lifetime])

  const commitResult = useCallback(
    async (blob: Blob, signal: AbortSignal) => {
      const entry = await createHistoryEntry(
        blob,
        ++nextEntryId.current,
        signal
      )
      if (!mountedRef.current || signal.aborted) {
        releaseEntry(entry)
        return
      }
      ownedEntries.set(entry.id, entry)
      dispatchHistory({ type: 'append', entry, sizeOf: item => item.bytes })
    },
    [ownedEntries]
  )

  useLayoutEffect(
    () => () => {
      mountedRef.current = false
      lifetime.abort()
      for (const entry of ownedEntries.values()) releaseEntry(entry)
      ownedEntries.clear()
    },
    [lifetime, ownedEntries]
  )

  const processStroke = useCallback(
    async (stroke: BrushStroke) => {
      if (!isOriginalLoaded || showOriginal || processingBusy.current) return
      const loading = onloading()
      try {
        const start = Date.now()
        console.log('inpaint_start')
        const { default: inpaint } = await waitForAbort(
          import('./adapters/inpainting'),
          loading.signal
        )
        const res = await inpaint(
          sourceImage,
          stroke,
          stage => {
            if (mountedRef.current && !loading.signal.aborted)
              setInpaintStage(stage)
          },
          loading.signal,
          ({ progress, downloading }) => {
            if (mountedRef.current && !loading.signal.aborted)
              setInpaintModelProgress(downloading ? progress : undefined)
          }
        )
        if (!res) {
          throw new Error('empty response')
        }
        await commitResult(res, loading.signal)
        console.log('inpaint_processed', { duration: Date.now() - start })
      } catch (error) {
        if (loading.signal.aborted || !mountedRef.current) return
        setProcessingError({
          operation: 'inpaint',
          details: error instanceof Error ? error.message : String(error),
          retry: () => {
            void processStroke(stroke)
          },
        })
      } finally {
        loading.close()
      }
    },
    [isOriginalLoaded, showOriginal, sourceImage, onloading, commitResult]
  )

  function download() {
    if (processingBusy.current || !isOriginalLoaded) return
    downloadImage(
      sourceImage.currentSrc || sourceImage.src,
      imageFileName(
        file.name,
        currentRender ? 'image/png' : file.type,
        !!currentRender
      )
    )
  }

  const undo = useCallback(() => {
    if (processingBusy.current) return
    setHoveredEntryId(undefined)
    dispatchHistory({ type: 'undo' })
  }, [])

  const redo = useCallback(() => {
    if (processingBusy.current) return
    setHoveredEntryId(undefined)
    dispatchHistory({ type: 'redo' })
  }, [])

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.isComposing ||
        document.querySelector(
          'dialog[open], [role="dialog"][aria-modal="true"]'
        )
      ) {
        return
      }
      if (processingBusy.current) {
        if (
          event.key === 'Escape' &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey
        ) {
          event.preventDefault()
          cancelProcessing()
        }
        return
      }
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.closest('input, textarea, select, dialog, [role="dialog"]'))
      )
        return
      const key = event.key.toLowerCase()
      const modifier = event.metaKey || event.ctrlKey
      const isUndo = modifier && key === 'z' && !event.shiftKey
      const isRedo =
        (modifier && key === 'z' && event.shiftKey) ||
        (event.ctrlKey && !event.metaKey && key === 'y' && !event.shiftKey)
      if (isUndo && canUndo) {
        event.preventDefault()
        undo()
      } else if (isRedo && canRedo) {
        event.preventDefault()
        redo()
      }
    }
    window.addEventListener('keydown', handler)
    return () => {
      window.removeEventListener('keydown', handler)
    }
  }, [canUndo, canRedo, undo, redo, cancelProcessing])

  const backTo = useCallback(
    (index: number) => {
      if (processingBusy.current || index === history.index) return
      setHoveredEntryId(undefined)
      dispatchHistory({ type: 'select', index })
    },
    [history.index]
  )

  const onSuperResolution = useCallback(async () => {
    if (processingBusy.current || !isOriginalLoaded) return
    if (!upscalePlan.ok) return
    const loading = onloading()
    setInpaintStage(null)
    setUpscaleStatus({ stage: 'processing_model' })
    setGenerateProgress(0)
    try {
      // Initialize once: the runtime shares cached/downloaded bytes directly
      // with the session, without a separate full-model existence read.
      await withRuntime(
        () =>
          getSession(
            'superResolution',
            stage => {
              if (mountedRef.current && !loading.signal.aborted)
                setUpscaleStatus({ stage })
            },
            loading.signal,
            ({ progress, downloading }) => {
              if (!mountedRef.current || loading.signal.aborted) return
              setDownloaded(!downloading || progress === 100)
              setDownloadProgress(progress)
            }
          ),
        loading.signal
      )
      loading.signal.throwIfAborted()
      if (!mountedRef.current) return
      setDownloaded(true)
      const start = Date.now()
      console.log('superResolution_start')
      const { default: superResolution } = await waitForAbort(
        import('./adapters/superResolution'),
        loading.signal
      )
      const res = await superResolution(
        sourceImage,
        progress => {
          if (mountedRef.current && !loading.signal.aborted)
            setGenerateProgress(progress)
        },
        status => {
          if (mountedRef.current && !loading.signal.aborted)
            setUpscaleStatus(status)
        },
        loading.signal
      )
      if (!res) {
        throw new Error('empty response')
      }
      await commitResult(res, loading.signal)
      console.log('superResolution_processed', {
        duration: Date.now() - start,
      })
    } catch (error) {
      if (loading.signal.aborted) return
      console.error('superResolution', error)
      if (mountedRef.current) {
        setProcessingError({
          operation: 'upscale',
          details: error instanceof Error ? error.message : String(error),
        })
      }
    } finally {
      loading.close()
      if (mountedRef.current) {
        setUpscaleStatus(undefined)
        setDownloaded(true)
      }
    }
  }, [sourceImage, upscalePlan.ok, isOriginalLoaded, onloading, commitResult])

  return (
    <div
      aria-busy={isInpaintingLoading || (!isOriginalLoaded && !imageError)}
      className="editor-shell theme-surface flex h-full min-h-0 flex-col items-center overflow-y-auto bg-canvas px-3 sm:px-6"
    >
      {!!history.evicted && (
        <p
          role="status"
          className="mt-2 max-w-5xl text-center text-xs text-muted"
        >
          {message('history_trimmed')}
        </p>
      )}
      {!isOriginalLoaded ? (
        <div className="flex min-h-64 flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
          {imageError ? (
            <>
              <p role="alert">{message('editor_image_failed')}</p>
              <Button onClick={retryImage}>{message('repair_retry')}</Button>
            </>
          ) : (
            <p role="status">{message('editor_image_loading')}</p>
          )}
        </div>
      ) : (
        <ImageWorkspace
          ref={workspaceRef}
          image={displayImage}
          compareWith={showOriginal ? original.src : undefined}
          brushSize={brushSize}
          busy={isInpaintingLoading}
          onStroke={processStroke}
          historyControls={
            <HistoryControls
              history={history}
              disabled={isInpaintingLoading}
              onUndo={undo}
              onRedo={redo}
              onSelect={backTo}
              onPreview={setHoveredEntryId}
            />
          }
        >
          {isInpaintingLoading && (
            <div className="theme-surface absolute inset-0 z-10 flex flex-col items-center overflow-y-auto rounded-xl bg-panel/90 p-3 backdrop-blur-sm">
              <div className="my-auto w-full max-w-lg shrink-0 space-y-3 text-center">
                <p className="text-lg font-black" role="status">
                  {message(cancelling ? 'processing_cancelling' : 'processing')}
                </p>
                <p className="processing-description text-sm text-muted">
                  {message('processing_description')}
                </p>
                {cancelling ? null : inpaintStage ? (
                  <>
                    <p role="status" className="text-sm text-muted">
                      {message(inpaintStage)}
                    </p>
                    {inpaintStage === 'processing_model' &&
                      inpaintModelProgress !== undefined && (
                        <Progress
                          percent={inpaintModelProgress}
                          label={message('processing_model')}
                        />
                      )}
                  </>
                ) : (
                  <>
                    <p role="status" className="text-sm text-muted">
                      {upscaleStatus?.stage
                        ? message(upscaleStatus.stage)
                        : `${message('upscale_tile')} ${upscaleStatus?.tile ?? 1} / ${upscaleStatus?.total ?? 1}`}
                    </p>
                    {!upscaleStatus?.stage && (
                      <Progress
                        percent={generateProgress}
                        label={message('upscale')}
                      />
                    )}
                    <p className="text-xs text-muted">
                      {message('upscale_wait')}
                    </p>
                  </>
                )}
                <Button disabled={cancelling} onClick={cancelProcessing}>
                  {message('cancel_processing')}
                </Button>
              </div>
            </div>
          )}
        </ImageWorkspace>
      )}

      {!downloaded && (
        <Modal
          ariaLabel={message('upscaleing_model_download_message')}
          onCancel={cancelProcessing}
        >
          <div className="space-y-5">
            <p className="text-lg font-bold leading-7">
              {message('upscaleing_model_download_message')}
            </p>
            <Progress
              percent={downloadProgress}
              label={message('upscaleing_model_download_message')}
            />
            <Button disabled={cancelling} onClick={cancelProcessing}>
              {message(
                cancelling ? 'processing_cancelling' : 'cancel_processing'
              )}
            </Button>
          </div>
        </Modal>
      )}
      <div className="editor-actions w-full max-w-5xl flex-none">
        {isOriginalLoaded && (
          <p
            id="upscale-details"
            className="mb-2 text-center text-xs leading-5 text-balance text-muted"
          >
            {sourceImage.naturalWidth} × {sourceImage.naturalHeight} px
            {' · '}
            {upscalePlan.ok
              ? `${message('upscale_output')}: ${upscalePlan.width} × ${upscalePlan.height} px`
              : message(upscalePlan.reason)}
          </p>
        )}
        <fieldset
          ref={toolbarRef}
          tabIndex={-1}
          disabled={isInpaintingLoading || !isOriginalLoaded}
          aria-label={message('editor_tools')}
          className="toolbar-enter theme-surface mb-3 grid w-full min-w-0 flex-none grid-cols-3 items-center gap-1 rounded-2xl border border-line bg-panel p-2 shadow-lg shadow-black/5 md:flex md:justify-between md:gap-2 md:p-3"
        >
          <div className="brush-control col-span-3 px-1 md:contents">
            <Slider
              label={message('bruch_size')}
              min={10}
              max={200}
              value={brushSize}
              disabled={showOriginal}
              onChange={size => {
                setBrushSize(size)
                workspaceRef.current?.previewBrush(size)
              }}
              onStart={() => workspaceRef.current?.previewBrush(brushSize)}
            />
          </div>
          <Button
            primary={showOriginal}
            ariaPressed={showOriginal}
            className="!px-1 sm:!px-3"
            icon={<EyeIcon className="hidden h-5 w-5 min-[380px]:block" />}
            onClick={() => {
              setHoveredEntryId(undefined)
              setShowOriginal(current => !current)
            }}
          >
            {message('original')}
          </Button>
          <Button
            className="!px-1 sm:!px-3"
            disabled={showOriginal || !upscalePlan.ok}
            ariaDescribedBy="upscale-details"
            onClick={onSuperResolution}
          >
            {message('upscale')}
          </Button>
          <Button
            primary
            className="!px-1 sm:!px-4"
            icon={<DownloadIcon className="hidden h-5 w-5 min-[380px]:block" />}
            onClick={download}
          >
            {message('download')}
          </Button>
        </fieldset>
      </div>
      {processingError && (
        <Modal
          ariaLabel={message('processing_failed')}
          onClose={() => setProcessingError(undefined)}
        >
          <div className="space-y-4">
            <h2 className="text-xl font-black">
              {message('processing_failed')}
            </h2>
            <p className="text-sm leading-6 text-muted">
              {message(
                processingError.operation === 'inpaint'
                  ? 'inpaint_failed_hint'
                  : 'processing_failed_hint'
              )}
            </p>
            <p role="alert" className="break-words text-sm text-muted">
              {processingError.details}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                primary
                onClick={
                  processingError.operation === 'upscale'
                    ? onSuperResolution
                    : processingError.retry
                }
              >
                {message('repair_retry')}
              </Button>
              <RepairRuntime />
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
