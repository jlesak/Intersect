import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { IconPlay } from '@renderer/shared/ui/icons'
import { useNow } from '@renderer/shared/ui/useNow'
import { formatWorkLabel, parseWorkLabel } from '../captureInput'
import { isSecondClick } from '../boardFocus'
import { useTimeTrackingStore } from '../store'
import { formatElapsed } from '../time'
import { IconStop } from './icons'

/**
 * Start/Stop for the work timer, with the elapsed span and the label while one runs. Mounted both
 * in the Time Tracking topbar and in the Dashboard's time zone, so it reads the store itself rather
 * than taking the timer as a prop.
 *
 * Start is deliberately one click with nothing to fill in first, so recording the time never waits
 * on deciding what to call it. Naming it is the very next keystroke instead: the label field is
 * focused the moment the clock starts, and stays editable for the whole span - a name typed at
 * 09:00 and corrected at 09:40 both reach the logged entry, because the core reads the description
 * off the running row at the moment it stops.
 *
 * The label is one line in the capture grammar on every surface, so `ABC-123 code review` sets the
 * issue as well. The `board` variant is the Time Tracking header's own, with icons in place of words.
 */
export function TimerControl({ variant = 'default', onLabelled }: {
  variant?: 'default' | 'board'
  /** Enter or Escape has ended the typing: where the keyboard goes next. */
  onLabelled?: () => void
}) {
  const onBoard = variant === 'board'
  const timer = useTimeTrackingStore((s) => s.timer)
  // Nothing on screen changes by itself while idle, so the clock stops with the timer.
  const now = useNow(timer ? 1000 : null)
  const [busy, setBusy] = useState(false)
  // The disabled attribute only bites after a re-render, and the two clicks of a double-click can
  // both land before one happens - so the guard that actually holds is this one, not the styling.
  const inFlight = useRef(false)
  // The label being typed. Local, so a keystroke is not a round trip to main; the store stays the
  // authority and re-seeds the draft whenever main's copy of it changes.
  const saved = timer ? formatWorkLabel(timer) : ''
  const [label, setLabel] = useState(saved)
  const labelField = useRef<HTMLInputElement>(null)
  // A ref (not state) so the Escape keydown is already visible to the blur it triggers.
  const discarding = useRef(false)
  // Set by this control's own Start, so the timer only takes the keyboard on the surface the user
  // actually clicked - the same control is mounted on two or three surfaces at once.
  const focusOnStart = useRef(false)
  // The mirror of it: stopping removes the Stop button from under the keyboard, and Start is what
  // stands in its place.
  const startButton = useRef<HTMLButtonElement>(null)
  const focusOnStop = useRef(false)

  // The start as well as the label: two unlabelled timers in a row are still two timers.
  const startedAt = timer?.startedAt
  useEffect(() => setLabel(saved), [saved, startedAt])

  useEffect(() => {
    if (!timer || !focusOnStart.current) return
    focusOnStart.current = false
    labelField.current?.focus()
  }, [timer])

  useEffect(() => {
    // Busy as well as stopped: a disabled button refuses the focus.
    if (timer || busy || !focusOnStop.current) return
    focusOnStop.current = false
    // The stop is a round trip, and the user may have moved on to another field meanwhile.
    if (document.activeElement === document.body) startButton.current?.focus()
  }, [timer, busy])

  /**
   * Starting and stopping are round trips to main. A second click while one is unanswered either
   * reports a failure the user did nothing wrong to cause, or starts a timer and discards it in
   * the same gesture, so the control refuses until its own call has come back.
   */
  function run(action: () => Promise<void>): void {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    void action().finally(() => {
      inFlight.current = false
      setBusy(false)
    })
  }

  /**
   * Save the typed label against the running timer. The timer is read from the store rather than
   * from the render that built this handler, so a commit racing an earlier one compares against
   * main's latest answer. A failed save leaves the text on screen: the toast has told the user, and
   * their next Enter or blur is how they retry.
   */
  async function commitLabel(): Promise<void> {
    if (discarding.current) {
      discarding.current = false
      const current = useTimeTrackingStore.getState().timer
      setLabel(current ? formatWorkLabel(current) : '')
      return
    }
    const running = useTimeTrackingStore.getState().timer
    // A timer stopped from another surface has nothing to save.
    if (!running) return
    const next = parseWorkLabel(label)
    // Untouched text is not an edit.
    const unchanged = next.description === running.description && next.issueKey === running.issueKey
    if (unchanged) return
    await useTimeTrackingStore.getState().updateTimer(next.description, next.issueKey)
  }

  function start(): void {
    run(async () => {
      focusOnStart.current = true
      await useTimeTrackingStore.getState().startTimer('', null)
      // A start that failed must not leave a claim on the keyboard for whichever surface starts
      // the next timer.
      if (!useTimeTrackingStore.getState().timer) focusOnStart.current = false
    })
  }

  function stop(): void {
    run(async () => {
      // Clicking Stop blurs the field first in a browser, but a Stop reached by keyboard or from
      // another surface does not - and a label typed but never committed would be lost with the
      // span it named. Saving it here, before the stop, is what makes that safe.
      await commitLabel()
      focusOnStop.current = onBoard
      await useTimeTrackingStore.getState().stopTimer()
      if (useTimeTrackingStore.getState().timer) focusOnStop.current = false
    })
  }

  /** Blur on Enter so the input's onBlur is the single commit path; Escape discards first. */
  function keyDown(e: KeyboardEvent<HTMLInputElement>): void {
    if (e.key !== 'Enter' && e.key !== 'Escape') return
    if (e.key === 'Escape') discarding.current = true
    e.currentTarget.blur()
    onLabelled?.()
  }

  if (!timer && onBoard) {
    return (
      <button
        ref={startButton}
        type="button"
        className="ix-timer ix-timer--idle ix-timer__action"
        title="Start timer"
        aria-label="Start"
        disabled={busy}
        onClick={(e) => { if (!isSecondClick(e)) start() }}
      >
        <IconPlay width={12} height={12} />
        <span aria-hidden>{formatElapsed(0)}</span>
      </button>
    )
  }

  if (!timer) {
    return (
      <div className="ix-timer">
        <button
          type="button"
          className="ix-btn ix-btn--primary ix-timer__action"
          disabled={busy}
          onClick={start}
        >
          Start
        </button>
      </div>
    )
  }

  return (
    <div className="ix-timer ix-timer--running">
      <span className="ix-timer__elapsed">{formatElapsed(now - timer.startedAt)}</span>
      <input
        ref={labelField}
        className="ix-input ix-timer__label"
        value={label}
        placeholder="ABC-123 code review"
        aria-label="What the timer is tracking"
        onChange={(e) => setLabel(e.target.value)}
        onKeyDown={keyDown}
        onBlur={() => void commitLabel()}
      />
      {onBoard ? (
        <button
          type="button"
          className="ix-timer__action"
          title="Stop timer"
          aria-label="Stop"
          disabled={busy}
          onClick={stop}
        >
          <IconStop />
        </button>
      ) : (
        <button
          type="button"
          className="ix-btn ix-btn--primary ix-timer__action"
          disabled={busy}
          onClick={stop}
        >
          Stop
        </button>
      )}
    </div>
  )
}
