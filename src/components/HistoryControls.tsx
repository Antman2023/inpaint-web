import { ReplyIcon } from '@heroicons/react/outline'
import { useEffect, useRef } from 'react'
import type { EditHistory } from '../history'
import type { HistoryEntry } from '../imageResources'
import { message } from '../i18n'

interface HistoryProps {
  history: EditHistory<HistoryEntry>
  disabled: boolean
  onUndo: () => void
  onRedo: () => void
  onSelect: (index: number) => void
  onPreview: (id: number | undefined) => void
}

export default function HistoryControls({
  history,
  disabled,
  onUndo,
  onRedo,
  onSelect,
  onPreview,
}: HistoryProps) {
  const listRef = useRef<HTMLElement>(null)
  useEffect(() => {
    const list = listRef.current
    if (!list || !history.entries.length) return
    const selected = list.querySelector<HTMLElement>('[aria-pressed="true"]')
    list.scrollTo({
      left: selected
        ? selected.offsetLeft - (list.clientWidth - selected.offsetWidth) / 2
        : 0,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'instant'
        : 'smooth',
    })
  }, [history])

  return (
    <>
      <div className="flex items-center">
        <button
          type="button"
          className="view-control"
          disabled={disabled || history.index < 0}
          title={`${message('undo')} (Ctrl/⌘ Z)`}
          onClick={onUndo}
        >
          <ReplyIcon className="h-5 w-5" />
          <span className="sr-only">{message('undo')}</span>
        </button>
        <button
          type="button"
          className="view-control"
          disabled={disabled || history.index >= history.entries.length - 1}
          title={`${message('redo')} (Ctrl/⌘ Shift Z)`}
          onClick={onRedo}
        >
          <ReplyIcon className="h-5 w-5 -scale-x-100" />
          <span className="sr-only">{message('redo')}</span>
        </button>
      </div>
      {!!history.entries.length && (
        <section
          ref={listRef}
          aria-label={message('history_label')}
          className="history-scrollbar relative order-last flex w-full min-w-0 items-center gap-2 overflow-x-auto p-1.5 sm:order-none sm:w-auto sm:flex-1"
        >
          {history.entries.map((entry, index) => (
            <button
              type="button"
              key={entry.id}
              disabled={disabled}
              aria-label={`${message('back_here')} ${entry.id}`}
              aria-pressed={index === history.index}
              className="theme-control relative h-11 w-16 flex-none cursor-pointer overflow-hidden rounded-md hover:ring-2 hover:ring-muted aria-pressed:ring-2 aria-pressed:ring-primary-detail aria-pressed:ring-offset-2 aria-pressed:ring-offset-canvas disabled:pointer-events-none"
              onPointerEnter={event => {
                if (event.pointerType === 'mouse' && !disabled)
                  onPreview(entry.id)
              }}
              onPointerLeave={() => onPreview(undefined)}
              onClick={() => onSelect(index)}
            >
              <img
                src={entry.thumbnail}
                alt={`${message('history_step')} ${entry.id}`}
                draggable={false}
                className="transparency-grid h-full w-full object-contain"
              />
              <span
                aria-hidden="true"
                className="absolute bottom-0 right-0 rounded-tl bg-black/70 px-1 text-xs font-semibold tabular-nums text-white"
              >
                {entry.id}
              </span>
            </button>
          ))}
        </section>
      )}
    </>
  )
}
