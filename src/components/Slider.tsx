import type { ReactNode } from 'react'

type SliderProps = {
  label?: ReactNode
  value?: number
  min?: number
  max?: number
  disabled?: boolean
  onChange: (value: number) => void
  onStart?: () => void
}

export default function Slider(props: SliderProps) {
  const { value, label, min, max, disabled, onChange, onStart } = props

  return (
    <label className="inline-flex w-full min-w-0 items-center gap-3 text-sm font-medium text-ink md:w-auto">
      <span className="whitespace-nowrap text-muted">{label}</span>
      <input
        aria-label={typeof label === 'string' ? label : undefined}
        aria-valuetext={value === undefined ? undefined : `${value} px`}
        className="theme-slider h-11 min-w-24 flex-1 cursor-pointer appearance-none bg-transparent sm:w-32 disabled:cursor-default disabled:opacity-35"
        type="range"
        disabled={disabled}
        step={1}
        min={min}
        max={max}
        value={value}
        onPointerDown={onStart}
        onChange={ev => {
          ev.preventDefault()
          ev.stopPropagation()
          onChange(Number(ev.currentTarget.value))
        }}
      />
      <span
        aria-hidden="true"
        className="min-w-[6ch] text-right text-muted tabular-nums"
      >
        {value} px
      </span>
    </label>
  )
}
