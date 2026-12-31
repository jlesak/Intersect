import { useState, type FocusEvent, type KeyboardEvent, type RefObject } from 'react'
import { weekdayKeys } from '@common/week'
import { IconChevronDown } from '@renderer/shared/ui/icons'
import { useToastStore } from '@renderer/shared/ui/toast'
import { labelledCapture, parseTimeCapture } from '../captureInput'
import { useTimeTrackingStore } from '../store'
import { formatShortDay, loggedOffBoardMessage } from '../time'

/**
 * The one line that logs an entry: `45m ABC-123 code review`, in the same grammar as the `time:`
 * quick capture. Enter saves and leaves the line empty and focused, so several entries in a row
 * never need the mouse. Up and Down pick another day without leaving the line.
 *
 * Only Enter saves. A line left half-written stays as it is, and so does its day, because leaving a
 * field is not a decision to log anything. Both live in the store, so they outlast the section.
 */
export function EntryComposer({ day, today, days, defaultDay, input, onStep, onLeave }: {
  day: string
  today: string
  /** The days an entry can go to, in order. */
  days: string[]
  /** The day an entry goes to when nobody picks one. */
  defaultDay: string
  input: RefObject<HTMLInputElement | null>
  /** The day before or after this one was asked for. */
  onStep: (step: 1 | -1) => void
  /** Escape on an empty line: the user is done here. */
  onLeave: () => void
}) {
  const line = useTimeTrackingStore((s) => s.entryLine)
  const { setEntryLine: setLine, setEntryDay: setDay } = useTimeTrackingStore.getState()
  const [error, setError] = useState<string | null>(null)

  async function save(): Promise<void> {
    const typed = line.trim()
    if (typed === '') return
    const capture = parseTimeCapture(typed)
    if (!capture) {
      setError('Start with a time like 45m or 1h 30m')
      return
    }
    const entry = labelledCapture(capture)
    if (!entry) {
      setError('Add a description')
      return
    }

    // Cleared before the answer comes back, so the next entry can be typed straight away. A day
    // picked on the board is kept for it; one that was only held for the text is not.
    setLine('')
    if (day === defaultDay || !isOnBoard(day)) setDay(null)
    const { durationMs, issueKey, description } = entry
    const saved = await useTimeTrackingStore
      .getState()
      .addManual({ day, durationMs, issueKey, description })
    if (!saved) {
      giveBack(typed)
      return
    }
    // An entry on the board shows up as a card, which is confirmation enough.
    if (!isOnBoard(day)) useToastStore.getState().push(loggedOffBoardMessage({ day, durationMs, issueKey }))
  }

  /** Return a line that was not saved, with its day, without overwriting one typed since. */
  function giveBack(typed: string): void {
    if (useTimeTrackingStore.getState().entryLine !== '') {
      useToastStore.getState().push(`Not logged: ${typed}`)
      return
    }
    setLine(typed)
    setDay(day)
  }

  /** The first character ties the line to the day it was started for. */
  function type(text: string): void {
    if (line === '' && text !== '') setDay(day)
    setLine(text)
    setError(null)
  }

  function keyDown(e: KeyboardEvent<HTMLInputElement>): void {
    if (e.key === 'Enter') void save()
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      onStep(e.key === 'ArrowDown' ? 1 : -1)
    }
    if (e.key === 'Escape') {
      setError(null)
      if (line === '') onLeave()
      else setLine('')
    }
  }

  /**
   * An empty line has nothing to keep a picked day for, and the next entry is most likely today's.
   * The field is still the active element when the whole window loses focus: that is not leaving.
   */
  function blurred(e: FocusEvent<HTMLDivElement>): void {
    const composer = e.currentTarget
    const stayedInside = composer.contains(e.relatedTarget) || composer.contains(document.activeElement)
    if (line === '' && !stayedInside) setDay(null)
  }

  return (
    <div className={`ix-tt-compose${error ? ' ix-tt-compose--invalid' : ''}`} onBlur={blurred}>
      <span className={`ix-tt-compose__day${day === today ? '' : ' ix-tt-compose__day--other'}`}>
        <select
          aria-label="Day"
          title="Day (↑ ↓ in the line)"
          value={day}
          onChange={(e) => {
            setDay(e.target.value)
            input.current?.focus()
          }}
        >
          {days.map((key) => (
            <option key={key} value={key}>
              {formatShortDay(key)}
            </option>
          ))}
        </select>
        <IconChevronDown width={11} height={11} aria-hidden />
      </span>
      <input
        ref={input}
        className="ix-tt-compose__line"
        aria-label="New entry"
        aria-invalid={error !== null}
        aria-describedby={error ? 'ix-tt-compose-error' : undefined}
        placeholder="45m ABC-123 code review"
        autoFocus
        spellCheck={false}
        value={line}
        onChange={(e) => type(e.target.value)}
        onKeyDown={keyDown}
      />
      {error && (
        <div id="ix-tt-compose-error" className="ix-tt-compose__error" role="alert">
          {error}
        </div>
      )}
    </div>
  )
}

/** Whether the shown week has a column for the day. */
function isOnBoard(day: string): boolean {
  return weekdayKeys(useTimeTrackingStore.getState().weekStart).includes(day)
}
