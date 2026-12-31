import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { MeetingProposal, NewManualTimeEntry, TimeEntry } from '@common/domain'

vi.mock('../ipc')
vi.mock('../meetingsIpc')
vi.mock('../agentRuntimeIpc')
import * as api from '../ipc'
import * as meetings from '../meetingsIpc'
import * as runtime from '../agentRuntimeIpc'
import { useAgentRuntimeStore } from '../agentRuntimeStore'
import { useMeetingsStore } from '../meetingsStore'
import { useTimeTrackingStore } from '../store'
import { useToastStore } from '@renderer/shared/ui/toast'
import { DeletedNote } from './DeletedNote'
import { TimeTrackingView } from './TimeTrackingView'

const mocked = vi.mocked(api)

// A fixed week, so "today", "the weekend" and "another week" are all the test's own choice.
const MONDAY = '2026-08-03'
const TUESDAY = '2026-08-04'
const WEDNESDAY = '2026-08-05'
const FRIDAY = '2026-08-07'
const SATURDAY = '2026-08-08'

/** The week the core would answer with; adding to it is what logging an entry does. */
let board: TimeEntry[] = []

const manual = (id: string, over: Partial<TimeEntry> = {}): TimeEntry =>
  ({ id, source: 'manual', day: MONDAY, description: `Entry ${id}`, issueKey: null, durationMs: 60_000, ...over }) as TimeEntry

const line = (): HTMLInputElement => screen.getByLabelText('New entry')
const day = (): string => (screen.getByLabelText('Day') as HTMLSelectElement).value
const column = (key: string): HTMLElement => document.querySelector(`[data-day="${key}"]`) as HTMLElement
const toasts = (): string[] => useToastStore.getState().toasts.map((toast) => toast.message)

async function press(key: string, target: Element = document.activeElement ?? document.body): Promise<void> {
  await act(async () => {
    fireEvent.keyDown(target, { key })
  })
}

async function log(text: string): Promise<void> {
  fireEvent.change(line(), { target: { value: text } })
  await press('Enter', line())
}

/** Mount the section as the app does, on the given local day at noon. */
async function open(today: string): Promise<void> {
  vi.setSystemTime(new Date(`${today}T12:00:00`))
  useTimeTrackingStore.setState({
    status: 'idle', entries: [], weekStart: MONDAY, fresh: null, selection: null, entryLine: '', entryDay: null
  })
  await act(async () => {
    render(<TimeTrackingView />)
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  board = []
  mocked.getWeek.mockImplementation(async () => board)
  mocked.getTimer.mockResolvedValue(null)
  mocked.addManual.mockImplementation(async (input: NewManualTimeEntry) => {
    const entry = manual(`new-${board.length}`, input)
    board = [...board, entry]
    return entry
  })
  let deleted: TimeEntry[] = []
  mocked.deleteEntry.mockImplementation(async (ref) => {
    deleted = board.filter((entry) => ref.source === 'manual' && entry.id === ref.id)
    board = board.filter((entry) => !deleted.includes(entry))
    return 'undo-1'
  })
  mocked.undoDelete.mockImplementation(async () => {
    board = [...deleted, ...board]
    return { id: deleted[0].id, day: deleted[0].day }
  })
  mocked.moveEntry.mockImplementation(async (ref, day) => {
    board = board.map((entry) => ref.source === 'manual' && entry.id === ref.id ? { ...entry, day } : entry)
  })
  vi.mocked(meetings.listProposals).mockResolvedValue([])
  vi.mocked(runtime.getWeek).mockResolvedValue([])
  useToastStore.setState({ toasts: [] })
  useAgentRuntimeStore.setState({ byDay: {} })
  useMeetingsStore.setState({ proposals: [] })
})

afterEach(() => {
  vi.useRealTimers()
  useTimeTrackingStore.setState({ status: 'idle', entries: [], fresh: null, selection: null })
})

describe('logging an entry in one line', () => {
  test('the line is ready to type in as soon as the section opens, aimed at today', async () => {
    await open(WEDNESDAY)
    expect(document.activeElement).toBe(line())
    expect(day()).toBe(WEDNESDAY)
  })

  test('Enter logs the line and leaves it empty and focused for the next one', async () => {
    await open(WEDNESDAY)
    await log('45m ABC-123 code review')
    expect(mocked.addManual).toHaveBeenCalledWith({
      day: WEDNESDAY, durationMs: 45 * 60_000, issueKey: 'ABC-123', description: 'code review'
    })
    expect(line().value).toBe('')
    expect(document.activeElement).toBe(line())
    expect(within(column(WEDNESDAY)).getByLabelText<HTMLInputElement>('Description').value).toBe('code review')
    // The card is the confirmation.
    expect(toasts()).toEqual([])
  })

  test('an entry without an issue needs nothing in its place', async () => {
    await open(WEDNESDAY)
    await log('30m team planning')
    expect(mocked.addManual).toHaveBeenCalledWith({
      day: WEDNESDAY, durationMs: 30 * 60_000, issueKey: null, description: 'team planning'
    })
  })

  test('the arrows pick another day without leaving the line', async () => {
    await open(TUESDAY)
    await press('ArrowUp', line())
    expect(day()).toBe(MONDAY)
    await log('45m code review')
    expect(mocked.addManual).toHaveBeenCalledWith(expect.objectContaining({ day: MONDAY }))
    // Several entries for one past day in a row need the day picked once.
    expect(day()).toBe(MONDAY)
  })

  test('past the ends of the week the arrows go on, and the board follows', async () => {
    await open(MONDAY)
    fireEvent.change(line(), { target: { value: '45m code' } })
    await press('ArrowUp', line())
    expect(day()).toBe('2026-07-31')
    expect(column('2026-07-31')).not.toBeNull()
    expect(line().value).toBe('45m code')
    await press('ArrowDown', line())
    expect(day()).toBe(MONDAY)
    expect(column(MONDAY)).not.toBeNull()
  })

  test('a half-written line keeps its day while the board shows another week, and through N', async () => {
    await open(WEDNESDAY)
    await press('ArrowUp', line())
    fireEvent.change(line(), { target: { value: '45m code' } })
    await act(async () => screen.getByRole('button', { name: 'Previous week' }).click())
    expect(day()).toBe(TUESDAY)
    act(() => screen.getByRole('button', { name: 'Previous week' }).focus())
    await press('n')
    expect(document.activeElement).toBe(line())
    expect(day()).toBe(TUESDAY)
    await press('Enter', line())
    expect(mocked.addManual).toHaveBeenCalledWith(expect.objectContaining({ day: TUESDAY }))
  })

  test('text of another week is logged to its own day, once, and a message says where', async () => {
    await open(WEDNESDAY)
    fireEvent.change(line(), { target: { value: '45m ABC-1 code' } })
    await act(async () => screen.getByRole('button', { name: 'Previous week' }).click())
    await press('Enter', line())
    expect(mocked.addManual).toHaveBeenCalledWith(expect.objectContaining({ day: WEDNESDAY }))
    expect(toasts()).toEqual(['Logged 45m to ABC-1 on Wed 05.08.'])
    // The next entry goes to a day that is on screen.
    expect(day()).toBe('2026-07-31')
  })

  test('a half-written line and its day are still there after a visit to another section', async () => {
    await open(WEDNESDAY)
    await press('ArrowUp', line())
    fireEvent.change(line(), { target: { value: '45m code' } })
    cleanup()
    await act(async () => {
      render(<TimeTrackingView />)
    })
    expect(line().value).toBe('45m code')
    expect(day()).toBe(TUESDAY)
  })

  test('an empty line starts the next visit at today', async () => {
    await open(WEDNESDAY)
    await press('ArrowUp', line())
    cleanup()
    await act(async () => {
      render(<TimeTrackingView />)
    })
    expect(day()).toBe(WEDNESDAY)
  })

  test('leaving an empty line through the day list forgets the picked day too', async () => {
    await open(WEDNESDAY)
    await press('ArrowUp', line())
    act(() => screen.getByLabelText('Day').focus())
    expect(day()).toBe(TUESDAY)
    act(() => screen.getByRole('button', { name: 'Start' }).focus())
    expect(day()).toBe(WEDNESDAY)
  })

  test('a line refused after the user left comes back with the day it was for', async () => {
    let refuse!: (error: Error) => void
    mocked.addManual.mockReturnValue(new Promise((_resolve, reject) => { refuse = reject }))
    await open(WEDNESDAY)
    await press('ArrowUp', line())
    await log('45m code review')
    act(() => line().blur())
    await act(async () => refuse(new Error('database is locked')))
    expect(line().value).toBe('45m code review')
    expect(day()).toBe(TUESDAY)
  })

  test('a day\'s plus aims the line at that day', async () => {
    await open(WEDNESDAY)
    fireEvent.click(within(column(FRIDAY)).getByRole('button', { name: 'Add entry' }))
    expect(day()).toBe(FRIDAY)
    expect(document.activeElement).toBe(line())
  })

  test('leaving an empty line forgets the picked day, so the next entry is not logged to it by accident', async () => {
    await open(WEDNESDAY)
    const chip = screen.getByLabelText('Day').parentElement as HTMLElement
    expect(chip.className).not.toContain('--other')
    await press('ArrowUp', line())
    expect(chip.className).toContain('--other')
    act(() => line().blur())
    expect(day()).toBe(WEDNESDAY)
    expect(chip.className).not.toContain('--other')
  })

  test('leaving a half-written line keeps it, its day, and logs nothing', async () => {
    await open(WEDNESDAY)
    await press('ArrowUp', line())
    fireEvent.change(line(), { target: { value: '45m code' } })
    act(() => line().blur())
    expect(line().value).toBe('45m code')
    expect(day()).toBe(TUESDAY)
    expect(mocked.addManual).not.toHaveBeenCalled()
  })

  test.each([
    ['code review', 'Start with a time'],
    ['45m', 'Add a description']
  ])('%j is refused with a reason, and stays to be corrected', async (text, reason) => {
    await open(WEDNESDAY)
    await log(text)
    expect(screen.getByRole('alert').textContent).toContain(reason)
    expect(line().value).toBe(text)
    expect(line().getAttribute('aria-invalid')).toBe('true')
    expect(mocked.addManual).not.toHaveBeenCalled()
    fireEvent.change(line(), { target: { value: `${text} ` } })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('Enter on an empty line does nothing', async () => {
    await open(WEDNESDAY)
    await press('Enter', line())
    expect(mocked.addManual).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('a line the core refused comes back to be tried again', async () => {
    mocked.addManual.mockRejectedValue(new Error('database is locked'))
    await open(WEDNESDAY)
    await log('45m code review')
    expect(line().value).toBe('45m code review')
    expect(toasts()).toEqual(['Could not add the entry: database is locked'])
  })

  test('a refused line never overwrites the one typed after it', async () => {
    let refuse!: (error: Error) => void
    mocked.addManual.mockReturnValue(new Promise((_resolve, reject) => { refuse = reject }))
    await open(WEDNESDAY)
    await log('45m code review')
    fireEvent.change(line(), { target: { value: '30m plan' } })
    await act(async () => refuse(new Error('database is locked')))
    expect(line().value).toBe('30m plan')
    expect(toasts()).toContain('Not logged: 45m code review')
  })

  test('on a weekend the entry goes to the true day, and a message says where it went', async () => {
    await open(SATURDAY)
    expect(day()).toBe(SATURDAY)
    await log('45m ABC-123 hotfix')
    expect(mocked.addManual).toHaveBeenCalledWith(expect.objectContaining({ day: SATURDAY }))
    expect(toasts()[0]).toContain('Saturday')
  })
})

describe('moving between the line and the board', () => {
  test('Escape clears the line first and leaves for the day\'s first card second', async () => {
    board = [manual('a', { day: WEDNESDAY })]
    await open(WEDNESDAY)
    fireEvent.change(line(), { target: { value: '45m' } })
    await press('Escape', line())
    expect(line().value).toBe('')
    expect(document.activeElement).toBe(line())
    await press('Escape', line())
    expect(document.activeElement).toBe(column(WEDNESDAY).querySelector('.ix-tt-card'))
  })

  test('N returns to the line and to today, but is an ordinary letter while typing', async () => {
    board = [manual('a')]
    await open(WEDNESDAY)
    const card = column(MONDAY).querySelector('.ix-tt-card') as HTMLElement
    await act(async () => within(column(FRIDAY)).getByRole('button', { name: 'Add entry' }).click())
    expect(day()).toBe(FRIDAY)
    act(() => card.focus())
    await press('n')
    expect(document.activeElement).toBe(line())
    expect(day()).toBe(WEDNESDAY)

    const title = within(card).getByLabelText('Description')
    act(() => title.focus())
    await press('n')
    expect(document.activeElement).toBe(title)
  })

  test('a key held since before the focus moved does nothing in its new place', async () => {
    board = [manual('a')]
    await open(WEDNESDAY)
    const card = column(MONDAY).querySelector('.ix-tt-card') as HTMLElement
    const title = within(card).getByLabelText('Description')
    act(() => card.focus())
    await press('Enter')
    expect(document.activeElement).toBe(title)
    expect(fireEvent.keyDown(title, { key: 'Enter', repeat: true })).toBe(false)
    expect(document.activeElement).toBe(title)
    // A key pressed in the field itself repeats as in any field.
    fireEvent.keyDown(title, { key: 'x' })
    expect(fireEvent.keyDown(title, { key: 'x', repeat: true })).toBe(true)
  })

  test('N is left alone while the focus is somewhere outside the module', async () => {
    await open(WEDNESDAY)
    const outside = document.body.appendChild(document.createElement('button'))
    act(() => outside.focus())
    await press('n')
    expect(document.activeElement).toBe(outside)
    outside.remove()
  })

  test('the arrows walk the cards of a day and across the days that have any', async () => {
    board = [manual('a'), manual('b'), manual('c', { day: WEDNESDAY })]
    await open(WEDNESDAY)
    const cards = [...document.querySelectorAll<HTMLElement>('.ix-tt-card')]
    act(() => cards[0].focus())
    await press('ArrowDown')
    expect(document.activeElement).toBe(cards[1])
    await press('ArrowRight')
    expect(document.activeElement).toBe(cards[2])
    await press('ArrowRight')
    expect(document.activeElement).toBe(cards[2])
    await press('ArrowLeft')
    expect(document.activeElement).toBe(cards[0])
  })

  test('deleting hands the focus to the next card, and to the plus after the last', async () => {
    board = [manual('a'), manual('b')]
    await open(WEDNESDAY)
    const monday = within(column(MONDAY))
    await act(async () => monday.getAllByRole('button', { name: 'Delete' })[0].click())
    expect((document.activeElement as HTMLElement).getAttribute('aria-label')).toBe('Entry b')
    await act(async () => monday.getByRole('button', { name: 'Delete' }).click())
    expect(document.activeElement).toBe(monday.getByRole('button', { name: 'Add entry' }))
  })
})

describe('undo', () => {
  const card = (id: string): HTMLElement => screen.getByRole('group', { name: `Entry ${id}` })
  const undo = async (target: Element = document.activeElement ?? document.body): Promise<boolean> => {
    let taken = false
    await act(async () => { taken = !fireEvent.keyDown(target, { key: 'z', metaKey: true }) })
    return taken
  }
  const removeWithKey = async (id: string): Promise<void> => {
    card(id).focus()
    await act(async () => { fireEvent.keyDown(card(id), { key: 'Backspace', metaKey: true }) })
  }

  beforeEach(() => useTimeTrackingStore.setState({ deletes: [], deletedNote: null }))

  test('a delete says so, and its button brings the card back with the keyboard on it', async () => {
    board = [manual('a'), manual('b')]
    await open(MONDAY)
    await removeWithKey('a')
    expect(screen.getByRole('status').textContent).toBe('DeletedUndo')
    await act(async () => { screen.getByRole('button', { name: 'Undo' }).click() })
    expect(document.activeElement).toBe(card('a'))
    expect(screen.getByRole('status').textContent).toBe('')
  })

  test('Cmd+Z on the board brings the card back, also after the note is gone', async () => {
    board = [manual('a')]
    await open(MONDAY)
    await removeWithKey('a')
    act(() => useTimeTrackingStore.getState().dismissDeletedNote())
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(await undo()).toBe(true)
    expect(document.activeElement).toBe(card('a'))
  })

  test('Cmd+Z in a text field is the field’s own', async () => {
    board = [manual('a')]
    await open(MONDAY)
    await removeWithKey('a')
    line().focus()
    expect(await undo()).toBe(false)
    expect(mocked.undoDelete).not.toHaveBeenCalled()
  })

  test('the note leaves by itself, but not while it is being used', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(`${MONDAY}T12:00:00`))
    try {
      render(<DeletedNote />)
      const note = (): HTMLElement | null => screen.queryByRole('button', { name: 'Undo' })
      act(() => useTimeTrackingStore.setState({ deletedNote: 'undo-1' }))
      act(() => { note()!.focus() })
      act(() => { vi.advanceTimersByTime(60_000) })
      expect(note()).not.toBeNull()
      act(() => { note()!.blur() })
      act(() => { vi.advanceTimersByTime(60_000) })
      expect(note()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

test('Option+Right moves a card to the next day and the keyboard goes with it', async () => {
  board = [manual('a')]
  await open(MONDAY)
  const card = (): HTMLElement => screen.getByRole('group', { name: 'Entry a' })
  card().focus()
  await act(async () => { fireEvent.keyDown(card(), { key: 'ArrowRight', altKey: true }) })
  expect(column(TUESDAY).contains(card())).toBe(true)
  expect(document.activeElement).toBe(card())
})

describe('the week on screen', () => {
  test('Today is offered only while another week is shown', async () => {
    await open(WEDNESDAY)
    expect(screen.queryByRole('button', { name: 'Today' })).toBeNull()
    await act(async () => screen.getByRole('button', { name: 'Previous week' }).click())
    expect(day()).toBe('2026-07-31')
    await act(async () => screen.getByRole('button', { name: 'Today' }).click())
    expect(day()).toBe(WEDNESDAY)
    // The button is gone, and the keyboard is on the one beside it.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Next week' }))
  })

  test('today is named to assistive technology, not by its look alone', async () => {
    await open(WEDNESDAY)
    const current = document.querySelectorAll('[aria-current="date"]')
    expect([...current].map((el) => el.getAttribute('data-day'))).toEqual([WEDNESDAY])
  })
})

describe('meeting suggestions', () => {
  const proposal = (id: string, on = WEDNESDAY): MeetingProposal => ({
    source: 'microsoft365', externalId: id, day: on, description: `Meeting ${id}`,
    startAt: 0, durationMs: 30 * 60_000, issueKey: null, projectId: null
  })
  let pending: MeetingProposal[] = []

  beforeEach(() => {
    vi.mocked(meetings.listProposals).mockImplementation(async () => pending)
    vi.mocked(meetings.accept).mockImplementation(async (_source, id) => {
      pending = pending.filter((p) => p.externalId !== id)
      return null
    })
  })

  test('a past day offers its own suggestions, and Accept all stays inside the day', async () => {
    pending = [proposal('a', MONDAY), proposal('b', MONDAY), proposal('c')]
    await open(WEDNESDAY)
    expect(meetings.listProposals).toHaveBeenLastCalledWith(MONDAY)
    expect(within(column(MONDAY)).getAllByRole('button', { name: 'Accept' })).toHaveLength(2)
    expect(within(column(WEDNESDAY)).getAllByRole('button', { name: 'Accept' })).toHaveLength(1)
    await act(async () => within(column(MONDAY)).getByRole('button', { name: 'Accept all' }).click())
    expect(vi.mocked(meetings.acceptAll).mock.calls).toEqual([[MONDAY]])
  })

  test('another week shows the suggestions of that week', async () => {
    await open(WEDNESDAY)
    await act(async () => screen.getByRole('button', { name: 'Previous week' }).click())
    expect(meetings.listProposals).toHaveBeenLastCalledWith('2026-07-27')
  })

  test('answering one moves the keyboard to the next, so a row of them needs one key each', async () => {
    pending = [proposal('a'), proposal('b')]
    await open(WEDNESDAY)
    const accept = (): HTMLElement[] => screen.getAllByRole('button', { name: 'Accept' })
    await act(async () => accept()[0].click())
    expect(accept()).toHaveLength(1)
    expect(document.activeElement).toBe(accept()[0])
  })

  test('declining one moves on to declining the next, never to accepting it', async () => {
    pending = [proposal('a'), proposal('b')]
    await open(WEDNESDAY)
    const decline = (): HTMLElement[] => screen.getAllByRole('button', { name: 'Decline' })
    const second = decline()[1]
    await act(async () => decline()[0].click())
    expect(document.activeElement).toBe(second)
  })

  test('a double click answers one suggestion, not the one that takes its place', async () => {
    pending = [proposal('a'), proposal('b')]
    await open(WEDNESDAY)
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Accept' })[0], { detail: 1 })
    })
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Accept' })[0], { detail: 2 })
    })
    expect(meetings.accept).toHaveBeenCalledOnce()
  })

  test('the arrows reach the suggestions above the cards', async () => {
    pending = [proposal('a'), proposal('b')]
    board = [manual('c', { day: WEDNESDAY })]
    await open(WEDNESDAY)
    const accept = screen.getAllByRole('button', { name: 'Accept' })
    act(() => (column(WEDNESDAY).querySelector('.ix-tt-card') as HTMLElement).focus())
    await press('ArrowUp')
    expect(document.activeElement).toBe(accept[1])
    await press('ArrowUp')
    expect(document.activeElement).toBe(accept[0])
    await press('ArrowDown')
    expect(document.activeElement).toBe(accept[1])
  })

  test('Accept all leaves the keyboard on the day', async () => {
    pending = [proposal('a'), proposal('b')]
    await open(WEDNESDAY)
    await act(async () => screen.getByRole('button', { name: 'Accept all' }).click())
    expect(document.activeElement).toBe(within(column(WEDNESDAY)).getByRole('button', { name: 'Add entry' }))
  })

  test('Accept all is there for several and gone for one', async () => {
    pending = [proposal('a'), proposal('b')]
    await open(WEDNESDAY)
    expect(screen.queryByRole('button', { name: 'Accept all' })).not.toBeNull()
    await act(async () => screen.getAllByRole('button', { name: 'Accept' })[0].click())
    expect(screen.queryByRole('button', { name: 'Accept all' })).toBeNull()
  })
})
