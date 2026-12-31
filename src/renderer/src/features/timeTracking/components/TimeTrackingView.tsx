import { useEffect, useRef, type KeyboardEvent } from 'react'
import { addDays, dateOfDayKey, dayKeyOf, weekdayKeys, weekStartOf } from '@common/week'
import { IconChevronLeft, IconChevronRight } from '@renderer/shared/ui/icons'
import { useTimeTrackingStore } from '../store'
import { useMeetingsStore } from '../meetingsStore'
import { useNow } from '@renderer/shared/ui/useNow'
import { useAgentRuntimeStore } from '../agentRuntimeStore'
import { focusFirstCard, isTyping } from '../boardFocus'
import { dayName, defaultEntryDay, formatWeekRange, groupByDay } from '../time'
import { DayColumn } from './DayColumn'
import { DeletedNote } from './DeletedNote'
import { EntryComposer } from './EntryComposer'
import { TimerControl } from './TimerControl'
import { WeekSummary, WeekTotal } from './WeekSummary'

/**
 * The Time Tracking section's main region: the shown week and its total, the line that logs an
 * entry beside the timer, and the five-weekday board. Loads the current week on first mount,
 * mirroring how SessionsView hydrates.
 */
export function TimeTrackingView() {
  const now = useNow(60_000)
  const today = dayKeyOf(now)
  const currentWeek = weekStartOf(now)
  const proposals = useMeetingsStore((s) => s.proposals)
  const weekStart = useTimeTrackingStore((s) => s.weekStart)
  const entries = useTimeTrackingStore((s) => s.entries)
  const status = useTimeTrackingStore((s) => s.status)
  const error = useTimeTrackingStore((s) => s.error)
  const runtimeByDay = useAgentRuntimeStore((s) => s.byDay)

  // The day picked for the next entry, or null while the entry line follows the default one.
  const pickedDay = useTimeTrackingStore((s) => s.entryDay)
  const setPickedDay = useTimeTrackingStore.getState().setEntryDay
  const composer = useRef<HTMLInputElement>(null)
  const board = useRef<HTMLDivElement>(null)
  const nextWeek = useRef<HTMLButtonElement>(null)
  const pressedIn = useRef<EventTarget | null>(null)

  useEffect(() => {
    void useTimeTrackingStore.getState().hydrate()
  }, [])

  // A section left open over the weekend would keep aiming new entries at last week.
  useEffect(() => {
    void useTimeTrackingStore.getState().catchUp()
  }, [currentWeek])

  // The agent-runtime figures track the shown week alongside the worklog board.
  useEffect(() => {
    void useAgentRuntimeStore.getState().loadWeek(weekStart)
  }, [weekStart])

  useEffect(() => {
    void useMeetingsStore.getState().loadProposals(weekStart)
  }, [weekStart])

  // An empty line starts every visit at its default day.
  useEffect(() => {
    const { entryLine, setEntryDay } = useTimeTrackingStore.getState()
    if (entryLine === '') setEntryDay(null)
  }, [])

  // A picked day belongs to the week it was picked in, unless text is already waiting for it.
  useEffect(() => {
    const { entryLine, entryDay: picked, setEntryDay } = useTimeTrackingStore.getState()
    if (entryLine === '' && picked && weekOf(picked) !== weekStart) setEntryDay(null)
  }, [weekStart])

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.ctrlKey || e.altKey || isTyping() || !boardHasKeyboard()) return
      const key = e.key.toLowerCase()
      if (key === 'n' && !e.metaKey) {
        e.preventDefault()
        composer.current?.focus()
      }
      if (key === 'z' && e.metaKey && !e.shiftKey) {
        e.preventDefault()
        if (!e.repeat) void useTimeTrackingStore.getState().undoDelete()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  /** Take the keyboard to the entry line, aimed at a day. */
  function compose(day: string): void {
    composer.current?.focus()
    setPickedDay(day)
  }

  /** Aim the line one day on. Past the edge of the week the board follows it into the next one. */
  function stepDay(step: 1 | -1): void {
    const next = entryDays[entryDays.indexOf(entryDay) + step]
    if (next) {
      setPickedDay(next)
      return
    }
    const week = addDays(weekStart, step * 7)
    setPickedDay(step === 1 ? week : addDays(week, 4))
    void store.loadWeek(week)
  }

  /**
   * A key still held down when an action moves the focus must not act or type in the new place: a
   * held G would name the group `gggg`, a held Enter would accept the next meeting too. Only a key
   * pressed in the same place repeats, and the arrows and Tab, whose job is to move.
   */
  function ignoreHeldKey(e: KeyboardEvent): void {
    if (!e.repeat) {
      pressedIn.current = e.target
      return
    }
    const moves = e.key === 'Tab' || e.key.startsWith('Arrow')
    if (moves || pressedIn.current === e.target) return
    e.preventDefault()
    e.stopPropagation()
  }

  /** The button goes away with its click, so the keyboard moves to the one beside it. */
  function goToday(): void {
    nextWeek.current?.focus()
    void store.goToday()
  }

  const days = weekdayKeys(weekStart)
  const byDay = groupByDay(entries)
  const isThisWeek = weekStart === currentWeek
  const defaultDay = defaultEntryDay(weekStart, today)
  const entryDay = pickedDay ?? defaultDay
  // A weekend day has no column, but the time spent on it still has to be loggable. A half-written
  // line can also be waiting for a day of another week.
  const entryDays = [...new Set([...days, defaultDay, entryDay])].sort()
  const store = useTimeTrackingStore.getState()

  return (
    <div className="ix-main ix-tt-shell">
      <div className="ix-tt" onKeyDownCapture={ignoreHeldKey}>
        <header className="ix-tt__topbar">
          <h1 className="ix-tt__sr">Time Tracking</h1>
          <div className="ix-tt__bar">
            <div className="ix-tt__nav">
              <button
                type="button"
                className="ix-iconbtn"
                title="Previous week"
                aria-label="Previous week"
                onClick={() => void store.prevWeek()}
              >
                <IconChevronLeft width={14} height={14} />
              </button>
              <span className="ix-tt__range">{formatWeekRange(weekStart)}</span>
              <button
                ref={nextWeek}
                type="button"
                className="ix-iconbtn"
                title="Next week"
                aria-label="Next week"
                onClick={() => void store.nextWeek()}
              >
                <IconChevronRight width={14} height={14} />
              </button>
              {!isThisWeek && (
                <button type="button" className="ix-btn" onClick={goToday}>
                  Today
                </button>
              )}
            </div>
            <WeekTotal />
          </div>
          <div className="ix-tt__bar">
            <EntryComposer
              day={entryDay}
              today={today}
              days={entryDays}
              defaultDay={defaultDay}
              input={composer}
              onStep={stepDay}
              onLeave={() => board.current && focusFirstCard(board.current, entryDay)}
            />
            <TimerControl variant="board" onLabelled={() => composer.current?.focus()} />
          </div>
        </header>

        {status === 'error' && (
          <div className="ix-tt__error" role="alert">
            <span>Could not load the week{error ? `: ${error}` : ''}</span>
            <button type="button" className="ix-btn" onClick={() => void store.loadWeek(weekStart)}>
              Try again
            </button>
          </div>
        )}

        <WeekSummary />

        <div ref={board} className="ix-tt__board">
          {days.map((day) => (
            <DayColumn
              key={day}
              day={day}
              name={dayName(day)}
              entries={byDay.get(day) ?? []}
              isToday={day === today}
              isTarget={day === entryDay}
              runtime={runtimeByDay[day]}
              proposals={proposals.filter((p) => p.day === day)}
              onAdd={compose}
            />
          ))}
        </div>
        <DeletedNote />
      </div>
    </div>
  )
}

const weekOf = (day: string): string => weekStartOf(dateOfDayKey(day).getTime())

/** Whether a key can only be meant for the board: nothing else holds the focus. */
function boardHasKeyboard(): boolean {
  const active = document.activeElement
  return active === null || active === document.body || active.closest('.ix-tt') !== null
}
