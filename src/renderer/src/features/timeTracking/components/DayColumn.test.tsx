import * as React from 'react'
import { fireEvent, render as mount, screen } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { AgentRuntimeDay, TimeEntry } from '@common/domain'

vi.mock('../ipc')
import { useTimeTrackingStore } from '../store'
import { DayColumn } from './DayColumn'

function entry(over: Partial<TimeEntry> = {}): TimeEntry {
  return {
    id: 'e1',
    source: 'auto',
  sessionId: 's1', cwd: '/work', resumable: true, isWork: null, workConfirmed: false, firstTimestamp: 1, lastTimestamp: 2,
    day: '2026-07-06',
    description: 'Session e1',
    issueKey: null,
    durationMs: 60 * 60_000,
    ...over
  } as TimeEntry
}

function render(over: {
  entries?: TimeEntry[]
  runtime?: AgentRuntimeDay
}): HTMLDivElement {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(
    React.createElement(DayColumn, {
      day: '2026-07-06',
      name: 'Monday',
      isToday: false,
      entries: over.entries ?? [],
      runtime: over.runtime,
      onAdd: () => {}
    })
  )
  return host
}

describe('DayColumn agent-runtime supporting figure', () => {
  test('renders the runtime figure distinctly from worklog EntryCards', () => {
    const host = render({
      entries: [entry()],
      runtime: { localDate: '2026-07-06', minutes: 94, agents: 2, hasLowConfidence: false }
    })

    const runtime = host.querySelector('.ix-tt__day-runtime')
    expect(runtime).not.toBeNull()
    expect(runtime?.textContent).toBe('2 agents · 1h 34m runtime')

    // It is context, not a worklog: it carries the hint class and is NOT inside an EntryCard.
    expect(runtime?.classList.contains('ix-ctx__hint')).toBe(true)
    expect(runtime?.closest('.ix-tt-card')).toBeNull()

    // The worklog card is a separate element with no runtime marker on it.
    const card = host.querySelector('.ix-tt-card')
    expect(card).not.toBeNull()
    expect(card?.querySelector('.ix-tt__day-runtime')).toBeNull()
  })

  test('marks a low-confidence (JSONL-derived) figure as approximate', () => {
    const host = render({
      runtime: { localDate: '2026-07-06', minutes: 8, agents: 1, hasLowConfidence: true }
    })
    const runtime = host.querySelector('.ix-tt__day-runtime')
    expect(runtime?.textContent).toBe('1 agent · ~8m runtime')
    expect(runtime?.getAttribute('title')).toBe('Includes coarse transcript estimate')
  })

  test('shows no runtime line when there is no evidence for the day', () => {
    const host = render({ entries: [entry()] })
    expect(host.querySelector('.ix-tt__day-runtime')).toBeNull()
  })
})

describe('DayColumn actions', () => {
  afterEach(() => useTimeTrackingStore.setState({ selection: null }))

  const DAY = '2026-07-06'
  const column = (entries: TimeEntry[], onAdd = vi.fn()): ReturnType<typeof vi.fn> => {
    mount(<DayColumn day={DAY} name="Monday" isToday={false} entries={entries} onAdd={onAdd} />)
    return onAdd
  }
  const groupByIssue = (): HTMLElement | null =>
    screen.queryByRole('button', { name: 'Seskupit den podle issue' })

  test('the plus asks for an entry on its own day', () => {
    const onAdd = column([])
    fireEvent.click(screen.getByRole('button', { name: 'Add entry' }))
    expect(onAdd).toHaveBeenCalledWith(DAY)
  })

  test('grouping by issue is offered once two loose cards share an issue', () => {
    column([entry({ id: 'a', issueKey: 'ABC-1' }), entry({ id: 'b', issueKey: 'ABC-1' })])
    expect(groupByIssue()).not.toBeNull()
  })

  test('grouping by issue is not offered where it would do nothing', () => {
    column([
      entry({ id: 'a', issueKey: 'ABC-1' }),
      entry({ id: 'b', issueKey: 'ABC-2' }),
      entry({ id: 'c', issueKey: null }),
      entry({ id: 'd', issueKey: null }),
      // Not work, so the core leaves it out of a group however its key reads.
      entry({ id: 'e', issueKey: 'ABC-1', isWork: false } as Partial<TimeEntry>)
    ])
    expect(groupByIssue()).toBeNull()
  })

  test('clearing the selection leaves the keyboard on the card that was selected', () => {
    column([entry({ id: 'a' }), entry({ id: 'b' })])
    fireEvent.click(screen.getAllByRole('button', { name: 'Select' })[1])
    const clear = screen.getByRole('button', { name: 'Clear selection' })
    clear.focus()
    fireEvent.click(clear)
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
    expect(document.activeElement).toBe(document.querySelectorAll('.ix-tt-card')[1])
  })

  test('a selection puts a checkbox on every loose card and its own actions in the header', () => {
    const groupSelected = vi.fn(() => Promise.resolve())
    useTimeTrackingStore.setState({ groupSelected })
    column([entry({ id: 'a' }), entry({ id: 'b' }), entry({ id: 'c' })])
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)

    fireEvent.click(screen.getAllByRole('button', { name: 'Select' })[0])
    const boxes = screen.getAllByRole('checkbox')
    expect(boxes.map((box) => box.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false'])
    // One card is not a group yet.
    expect(screen.queryByRole('button', { name: 'Seskupit' })).toBeNull()

    fireEvent.click(boxes[1])
    fireEvent.click(screen.getByRole('button', { name: 'Seskupit' }))
    expect(groupSelected).toHaveBeenCalledWith(DAY)

    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
  })
})
