import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { RunningTimer, TimeEntry } from '@common/domain'
import { addDays, weekStartOf } from '@common/week'

const toastMocks = vi.hoisted(() => ({ push: vi.fn(), reportError: vi.fn() }))
vi.mock('./ipc')
vi.mock('@renderer/shared/ui/toast', () => ({
  reportError: toastMocks.reportError,
  useToastStore: { getState: () => ({ push: toastMocks.push }) }
}))
import * as api from './ipc'
import { useTimeTrackingStore } from './store'
import { formatWeekRange } from './time'

const mocked = vi.mocked(api)

const CURRENT_WEEK = weekStartOf(Date.now())

const entry = (id: string, over: Partial<TimeEntry> = {}): TimeEntry => ({
  id,
  source: 'auto',
  sessionId: 's1', measuredDay: CURRENT_WEEK, cwd: '/work', resumable: true, isWork: null, workConfirmed: false, firstTimestamp: 1, lastTimestamp: 2,
  day: CURRENT_WEEK,
  description: `Entry ${id}`,
  issueKey: null,
  durationMs: 60_000,
  ...over
}) as TimeEntry

const TIMER: RunningTimer = {
  startedAt: 1_700_000_000_000,
  description: 'Refactor validators',
  issueKey: 'PROJ-611'
}

const reset = (): void => {
  useTimeTrackingStore.setState(
    {
      status: 'idle',
      error: null,
      weekStart: CURRENT_WEEK,
      openedIn: CURRENT_WEEK,
      entries: [],
      timer: null,
      summaryOpen: false
    },
    false
  )
}

beforeEach(() => {
  reset()
  vi.clearAllMocks()
  // Every load path reads the timer, so the quiet default is "nothing running".
  mocked.getTimer.mockResolvedValue(null)
})

describe('hydrate', () => {
  test('loads the current week and is ready', async () => {
    mocked.getWeek.mockResolvedValue([entry('a')])
    await useTimeTrackingStore.getState().hydrate()
    const s = useTimeTrackingStore.getState()
    expect(s.status).toBe('ready')
    expect(s.entries.map((e) => e.id)).toEqual(['a'])
    expect(mocked.getWeek).toHaveBeenCalledWith(CURRENT_WEEK)
  })

  test('is a no-op when already loaded', async () => {
    useTimeTrackingStore.setState({ status: 'ready' })
    await useTimeTrackingStore.getState().hydrate()
    expect(mocked.getWeek).not.toHaveBeenCalled()
  })

  test('sets error status when the IPC call fails', async () => {
    mocked.getWeek.mockRejectedValue(new Error('db gone'))
    await useTimeTrackingStore.getState().hydrate()
    expect(useTimeTrackingStore.getState().status).toBe('error')
    expect(useTimeTrackingStore.getState().error).toMatch(/db gone/)
  })
})

describe('week navigation', () => {
  test('prevWeek moves the shown week back by seven days and loads it', async () => {
    mocked.getWeek.mockResolvedValue([])
    await useTimeTrackingStore.getState().prevWeek()
    const expected = addDays(CURRENT_WEEK, -7)
    expect(useTimeTrackingStore.getState().weekStart).toBe(expected)
    expect(mocked.getWeek).toHaveBeenCalledWith(expected)
  })

  test('nextWeek moves forward by seven days', async () => {
    mocked.getWeek.mockResolvedValue([])
    await useTimeTrackingStore.getState().nextWeek()
    expect(useTimeTrackingStore.getState().weekStart).toBe(addDays(CURRENT_WEEK, 7))
  })

  test('goToday returns to the current week', async () => {
    mocked.getWeek.mockResolvedValue([])
    await useTimeTrackingStore.getState().prevWeek()
    await useTimeTrackingStore.getState().goToday()
    expect(useTimeTrackingStore.getState().weekStart).toBe(CURRENT_WEEK)
  })

  test('loadWeek clears stale entries while loading', async () => {
    useTimeTrackingStore.setState({ entries: [entry('stale')], status: 'ready' })
    let resolve!: (v: TimeEntry[]) => void
    mocked.getWeek.mockReturnValue(new Promise((r) => (resolve = r)))
    const loading = useTimeTrackingStore.getState().loadWeek(addDays(CURRENT_WEEK, -7))
    expect(useTimeTrackingStore.getState().entries).toEqual([])
    expect(useTimeTrackingStore.getState().status).toBe('loading')
    resolve([entry('fresh')])
    await loading
    expect(useTimeTrackingStore.getState().entries.map((e) => e.id)).toEqual(['fresh'])
  })

  test('a stale response for a week no longer shown is dropped', async () => {
    let resolveFirst!: (v: TimeEntry[]) => void
    mocked.getWeek
      .mockReturnValueOnce(new Promise((r) => (resolveFirst = r)))
      .mockResolvedValueOnce([entry('second')])
    const first = useTimeTrackingStore.getState().loadWeek(addDays(CURRENT_WEEK, -7))
    const second = useTimeTrackingStore.getState().loadWeek(addDays(CURRENT_WEEK, -14))
    resolveFirst([entry('first')])
    await Promise.all([first, second])
    expect(useTimeTrackingStore.getState().entries.map((e) => e.id)).toEqual(['second'])
  })
})

describe('a week left open', () => {
  const LAST_WEEK = addDays(CURRENT_WEEK, -7)

  test('moves on to the current one', async () => {
    mocked.getWeek.mockResolvedValue([])
    useTimeTrackingStore.setState({ status: 'ready', weekStart: LAST_WEEK, openedIn: LAST_WEEK })
    await useTimeTrackingStore.getState().catchUp()
    expect(useTimeTrackingStore.getState().weekStart).toBe(CURRENT_WEEK)
    expect(mocked.getWeek).toHaveBeenCalledWith(CURRENT_WEEK)
  })

  test('stays when the user browsed to it', async () => {
    mocked.getWeek.mockResolvedValue([])
    await useTimeTrackingStore.getState().loadWeek(LAST_WEEK)
    mocked.getWeek.mockClear()
    await useTimeTrackingStore.getState().catchUp()
    expect(useTimeTrackingStore.getState().weekStart).toBe(LAST_WEEK)
    expect(mocked.getWeek).not.toHaveBeenCalled()
  })
})

describe('refresh', () => {
  test('re-scans and replaces the entries', async () => {
    useTimeTrackingStore.setState({ status: 'ready', entries: [entry('old')] })
    mocked.refreshWeek.mockResolvedValue([entry('fresh')])
    await useTimeTrackingStore.getState().refresh()
    const s = useTimeTrackingStore.getState()
    expect(s.status).toBe('ready')
    expect(s.entries.map((e) => e.id)).toEqual(['fresh'])
    expect(mocked.refreshWeek).toHaveBeenCalledWith(CURRENT_WEEK)
  })

  test('a failed refresh keeps existing entries and stays ready', async () => {
    useTimeTrackingStore.setState({ status: 'ready', entries: [entry('kept')] })
    mocked.refreshWeek.mockRejectedValue(new Error('scan failed'))
    await useTimeTrackingStore.getState().refresh()
    const s = useTimeTrackingStore.getState()
    expect(s.status).toBe('ready')
    expect(s.entries.map((e) => e.id)).toEqual(['kept'])
  })
})

describe('mutations reload the shown week', () => {
  test('addManual creates then reloads', async () => {
    const created = entry('m1', { source: 'manual' })
    mocked.addManual.mockResolvedValue(created)
    mocked.getWeek.mockResolvedValue([created])
    await useTimeTrackingStore.getState().addManual({
      day: CURRENT_WEEK,
      description: 'Meeting',
      issueKey: null,
      durationMs: 30 * 60_000
    })
    expect(mocked.addManual).toHaveBeenCalledOnce()
    expect(useTimeTrackingStore.getState().entries.map((e) => e.id)).toEqual(['m1'])
  })

  test('updateEntry sends the entry\'s source and id then reloads', async () => {
    const e = entry('s1')
    mocked.updateEntry.mockResolvedValue({ ...e, durationMs: 1 })
    mocked.getWeek.mockResolvedValue([{ ...e, durationMs: 1 }])
    await useTimeTrackingStore
      .getState()
      .updateEntry(e, { description: 'Entry s1', issueKey: 'AB-1', durationMs: 1 })
    expect(mocked.updateEntry).toHaveBeenCalledWith({ source: 'auto', sessionId: 's1', day: CURRENT_WEEK }, {
      description: 'Entry s1',
      issueKey: 'AB-1',
      durationMs: 1
    })
    expect(useTimeTrackingStore.getState().entries[0].durationMs).toBe(1)
  })

  test('removeEntry deletes then reloads', async () => {
    const e = entry('m1', { source: 'manual' })
    useTimeTrackingStore.setState({ status: 'ready', entries: [e] })
    mocked.deleteEntry.mockResolvedValue('undo-1')
    mocked.getWeek.mockResolvedValue([])
    await useTimeTrackingStore.getState().removeEntry(e)
    expect(mocked.deleteEntry).toHaveBeenCalledWith({ source: 'manual', id: 'm1' })
    expect(useTimeTrackingStore.getState().entries).toEqual([])
  })

  test('a failed mutation still reloads so the board resyncs', async () => {
    const e = entry('s1')
    mocked.updateEntry.mockRejectedValue(new Error('nope'))
    mocked.getWeek.mockResolvedValue([e])
    await useTimeTrackingStore
      .getState()
      .updateEntry(e, { description: 'Entry s1', issueKey: null, durationMs: 1 })
    expect(useTimeTrackingStore.getState().entries.map((x) => x.id)).toEqual(['s1'])
    expect(useTimeTrackingStore.getState().status).toBe('ready')
  })
})

describe('the card an action produced', () => {
  const state = (): ReturnType<typeof useTimeTrackingStore.getState> => useTimeTrackingStore.getState()

  beforeEach(() => {
    useTimeTrackingStore.setState({ fresh: null, selection: null })
    mocked.getWeek.mockResolvedValue([])
  })

  test('a logged entry is pointed out without taking the keyboard from the line', async () => {
    mocked.addManual.mockResolvedValue(entry('new'))
    await state().addManual({ day: CURRENT_WEEK, description: 'x', issueKey: null, durationMs: 60_000 })
    expect(state().fresh).toEqual({ id: 'new', focus: 'none' })
  })

  test('an entry that failed points at nothing', async () => {
    mocked.addManual.mockRejectedValue(new Error('locked'))
    await state().addManual({ day: CURRENT_WEEK, description: 'x', issueKey: null, durationMs: 60_000 })
    expect(state().fresh).toBeNull()
  })

  test('a new group asks for its name next, and ends the selection that made it', async () => {
    mocked.groupEntries.mockResolvedValue('group-1')
    useTimeTrackingStore.setState({
      entries: [entry('a'), entry('b')],
      selection: { day: CURRENT_WEEK, ids: ['a', 'b'], anchor: 'b' }
    })
    await state().groupSelected(CURRENT_WEEK)
    expect(state().fresh).toEqual({ id: 'group-1', focus: 'description' })
    expect(state().selection).toBeNull()
  })

  test('a failed grouping keeps the selection to try again', async () => {
    mocked.groupEntries.mockRejectedValue(new Error('locked'))
    const selection = { day: CURRENT_WEEK, ids: ['a', 'b'], anchor: 'b' }
    useTimeTrackingStore.setState({ entries: [entry('a'), entry('b')], selection })
    await state().groupSelected(CURRENT_WEEK)
    expect(state().fresh).toBeNull()
    expect(state().selection).toEqual(selection)
  })

  test('a second G while the first is unanswered groups nothing more', async () => {
    mocked.groupEntries.mockResolvedValue('group-1')
    useTimeTrackingStore.setState({
      entries: [entry('a'), entry('b')],
      selection: { day: CURRENT_WEEK, ids: ['a', 'b'], anchor: 'b' }
    })
    await Promise.all([state().groupSelected(CURRENT_WEEK), state().groupSelected(CURRENT_WEEK)])
    expect(mocked.groupEntries).toHaveBeenCalledOnce()
  })

  test('grouping a day by issue moves to the first group it made', async () => {
    mocked.groupDayByIssue.mockResolvedValue(['group-1', 'group-2'])
    await state().groupDayByIssue(CURRENT_WEEK)
    expect(state().fresh).toEqual({ id: 'group-1', focus: 'card' })
  })

  test('deleting the second last member moves to the one the group leaves behind', async () => {
    const group = { ...entry('g'), source: 'group' as const, members: [entry('a'), entry('b')] }
    await state().removeMember(group as Extract<TimeEntry, { source: 'group' }>,
      group.members[0] as never)
    expect(mocked.deleteEntry).toHaveBeenCalledOnce()
    expect(state().fresh).toEqual({ id: 'b', focus: 'card' })
  })

  test('splitting a group moves to the first card that comes out of it', async () => {
    const group = { ...entry('g'), source: 'group', members: [entry('a'), entry('b')] } as TimeEntry
    useTimeTrackingStore.setState({ entries: [group] })
    await state().ungroup('g')
    expect(state().fresh).toEqual({ id: 'a', focus: 'card' })
  })

  test('another week starts with nothing to point out', async () => {
    useTimeTrackingStore.setState({ fresh: { id: 'a', focus: 'card' } })
    await state().nextWeek()
    expect(state().fresh).toBeNull()
  })
})

describe('undoing a delete', () => {
  const state = () => useTimeTrackingStore.getState()
  const remove = (id: string, token: string) => {
    mocked.deleteEntry.mockResolvedValueOnce(token)
    return state().removeEntry(entry(id, { source: 'manual' }))
  }

  beforeEach(() => {
    useTimeTrackingStore.setState({ status: 'ready', deletes: [], deletedNote: null, fresh: null })
    mocked.getWeek.mockResolvedValue([])
  })

  test('brings the last delete back and moves to its card', async () => {
    await remove('a', 'undo-a')
    expect(state().deletedNote).toBe('undo-a')
    mocked.undoDelete.mockResolvedValue({ id: 'a', day: CURRENT_WEEK })
    await state().undoDelete()
    expect(mocked.undoDelete.mock.calls).toEqual([['undo-a']])
    expect(state()).toMatchObject({ deletes: [], deletedNote: null, fresh: { id: 'a', focus: 'card' } })
  })

  test('goes back through several deletes, the last one first, and then does nothing', async () => {
    await remove('a', 'undo-a')
    await remove('b', 'undo-b')
    mocked.undoDelete.mockResolvedValue({ id: 'x', day: CURRENT_WEEK })
    for (let i = 0; i < 3; i++) await state().undoDelete()
    expect(mocked.undoDelete.mock.calls).toEqual([['undo-b'], ['undo-a']])
  })

  test('waits for a delete that is still on its way', async () => {
    let answer!: (token: string) => void
    mocked.deleteEntry.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    const deleting = state().removeEntry(entry('a', { source: 'manual' }))
    mocked.undoDelete.mockResolvedValue({ id: 'a', day: CURRENT_WEEK })
    const undoing = state().undoDelete()
    expect(mocked.undoDelete).not.toHaveBeenCalled()
    answer('undo-a')
    await Promise.all([deleting, undoing])
    expect(mocked.undoDelete).toHaveBeenCalledWith('undo-a')
  })

  test('a card deleted in another week is shown in its own week', async () => {
    await remove('a', 'undo-a')
    await state().nextWeek()
    mocked.undoDelete.mockResolvedValue({ id: 'a', day: addDays(CURRENT_WEEK, 2) })
    await state().undoDelete()
    expect(state()).toMatchObject({ weekStart: CURRENT_WEEK, fresh: { id: 'a', focus: 'card' } })
  })

  test('a delete that failed leaves nothing to undo, and a failed undo is reported', async () => {
    mocked.deleteEntry.mockRejectedValueOnce(new Error('locked'))
    await state().removeEntry(entry('a', { source: 'manual' }))
    expect(state()).toMatchObject({ deletes: [], deletedNote: null })
    await remove('b', 'undo-b')
    mocked.undoDelete.mockRejectedValue(new Error('This delete can no longer be undone'))
    await state().undoDelete()
    expect(toastMocks.reportError).toHaveBeenLastCalledWith('Could not undo the delete', expect.any(Error))
    expect(state().fresh).toBeNull()
  })

  test('a deleted group member can be undone as well', async () => {
    const members = ['a', 'b', 'c'].map((id) => entry(id, { source: 'manual' }))
    const group = entry('g', { source: 'group', members } as Partial<TimeEntry>)
    mocked.deleteEntry.mockResolvedValue('undo-a')
    await state().removeMember(group as Extract<TimeEntry, { source: 'group' }>, members[0] as never)
    expect(state().deletes).toEqual(['undo-a'])
  })
})

describe('moving an entry', () => {
  const state = () => useTimeTrackingStore.getState()
  beforeEach(() => {
    useTimeTrackingStore.setState({ status: 'ready', fresh: null })
    mocked.getWeek.mockResolvedValue([])
  })

  test('names the card by its measured day and follows it with the keyboard', async () => {
    const measuredDay = addDays(CURRENT_WEEK, 1)
    const target = addDays(CURRENT_WEEK, 3)
    const moved = entry('s1:x', { day: addDays(CURRENT_WEEK, 2), measuredDay } as Partial<TimeEntry>)
    await state().moveEntry(moved, target)
    expect(mocked.moveEntry).toHaveBeenCalledWith(
      { source: 'auto', sessionId: 's1', day: measuredDay }, target)
    expect(state()).toMatchObject({ weekStart: CURRENT_WEEK, fresh: { id: 's1:x', focus: 'card' } })
  })

  test('the board follows a card into another week', async () => {
    await state().moveEntry(entry('a', { source: 'manual' }), addDays(CURRENT_WEEK, 7))
    expect(state()).toMatchObject({ weekStart: addDays(CURRENT_WEEK, 7), fresh: { id: 'a' } })
  })

  test('a move that failed leaves the board where it is', async () => {
    mocked.moveEntry.mockRejectedValueOnce(new Error('locked'))
    await state().moveEntry(entry('a', { source: 'manual' }), addDays(CURRENT_WEEK, 7))
    expect(state()).toMatchObject({ weekStart: CURRENT_WEEK, fresh: null })
    expect(toastMocks.reportError).toHaveBeenCalledWith('Could not move the entry', expect.any(Error))
  })
})

describe('the work timer', () => {
  beforeEach(() => {
    mocked.getWeek.mockResolvedValue([])
  })

  test('hydrate loads whatever timer the core already has running', async () => {
    mocked.getTimer.mockResolvedValue(TIMER)
    await useTimeTrackingStore.getState().hydrate()
    expect(useTimeTrackingStore.getState().timer).toEqual(TIMER)
  })

  test('refresh re-reads the timer, so a stale one does not linger', async () => {
    useTimeTrackingStore.setState({ status: 'ready', timer: TIMER })
    mocked.refreshWeek.mockResolvedValue([])
    await useTimeTrackingStore.getState().refresh()
    expect(useTimeTrackingStore.getState().timer).toBeNull()
  })

  test('start puts the returned timer in state', async () => {
    mocked.startTimer.mockResolvedValue(TIMER)
    await useTimeTrackingStore.getState().startTimer('Refactor validators', 'PROJ-611')
    expect(mocked.startTimer).toHaveBeenCalledWith('Refactor validators', 'PROJ-611')
    expect(useTimeTrackingStore.getState().timer).toEqual(TIMER)
  })

  test('stop clears the timer and re-reads the week so the new entry appears', async () => {
    useTimeTrackingStore.setState({ timer: TIMER })
    mocked.stopTimer.mockResolvedValue(entry('t1', { source: 'manual' }))
    await useTimeTrackingStore.getState().stopTimer()
    expect(useTimeTrackingStore.getState().timer).toBeNull()
    expect(mocked.getWeek).toHaveBeenCalledWith(CURRENT_WEEK)
    expect(useTimeTrackingStore.getState().entries).toEqual([])
  })

  test('a stop that lands on a weekend tells the user where the time went', async () => {
    useTimeTrackingStore.setState({ timer: TIMER })
    // Saturday 2026-08-01: the entry exists on its true day, on no column of the board.
    mocked.stopTimer.mockResolvedValue(
      entry('t1', { source: 'manual', day: '2026-08-01', durationMs: 45 * 60_000 })
    )
    await useTimeTrackingStore.getState().stopTimer()
    expect(toastMocks.push).toHaveBeenCalledWith(
      '45m logged on Saturday 01.08. The weekday board does not show weekend days.'
    )
    expect(toastMocks.reportError).not.toHaveBeenCalled()
  })

  test('a stop on a weekday says nothing - the card speaks for itself', async () => {
    useTimeTrackingStore.setState({ timer: TIMER })
    mocked.stopTimer.mockResolvedValue(entry('t1', { source: 'manual', day: '2026-07-31' }))
    await useTimeTrackingStore.getState().stopTimer()
    expect(toastMocks.push).not.toHaveBeenCalled()
  })

  test('a discarded misclick says nothing - there is no entry to explain', async () => {
    useTimeTrackingStore.setState({ timer: TIMER })
    mocked.stopTimer.mockResolvedValue(null)
    await useTimeTrackingStore.getState().stopTimer()
    expect(toastMocks.push).not.toHaveBeenCalled()
  })

  test('a failed start leaves nothing running rather than a phantom timer', async () => {
    mocked.startTimer.mockRejectedValue(new Error('A timer is already running'))
    await useTimeTrackingStore.getState().startTimer('Second', null)
    expect(useTimeTrackingStore.getState().timer).toBeNull()
  })

  test('a failed stop re-reads the timer, so the control keeps offering Stop', async () => {
    useTimeTrackingStore.setState({ timer: TIMER })
    mocked.stopTimer.mockRejectedValue(new Error('db gone'))
    mocked.getTimer.mockResolvedValue(TIMER)
    await useTimeTrackingStore.getState().stopTimer()
    expect(useTimeTrackingStore.getState().timer).toEqual(TIMER)
  })

  test('update replaces the attribution in state', async () => {
    useTimeTrackingStore.setState({ timer: { ...TIMER, description: '', issueKey: null } })
    mocked.updateTimer.mockResolvedValue(TIMER)
    await useTimeTrackingStore.getState().updateTimer('Refactor validators', 'PROJ-611')
    expect(useTimeTrackingStore.getState().timer).toEqual(TIMER)
  })
})

describe('the weekly summary panel', () => {
  test('starts collapsed so the board keeps its full height', () => {
    expect(useTimeTrackingStore.getState().summaryOpen).toBe(false)
  })

  test('toggles open and shut', () => {
    useTimeTrackingStore.getState().toggleSummary()
    expect(useTimeTrackingStore.getState().summaryOpen).toBe(true)
    useTimeTrackingStore.getState().toggleSummary()
    expect(useTimeTrackingStore.getState().summaryOpen).toBe(false)
  })
})

describe('copying the week', () => {
  const clipboard = { writeText: vi.fn<(text: string) => Promise<void>>() }
  const RANGE = formatWeekRange(CURRENT_WEEK)

  /** A board already on screen: the week has been read and these are the entries it holds. */
  const loaded = (...entries: TimeEntry[]): void => {
    useTimeTrackingStore.setState({ status: 'ready', error: null, entries })
  }

  beforeEach(() => {
    clipboard.writeText.mockReset().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true })
  })

  test('puts the shown week on the clipboard as a readable block', async () => {
    loaded(entry('a', { issueKey: 'PROJ-611', description: 'Refactor', durationMs: 90 * 60_000 }))
    await useTimeTrackingStore.getState().copyWeek('text')
    expect(clipboard.writeText).toHaveBeenCalledWith(
      `Date\tIssue\tDescription\tDuration\n${CURRENT_WEEK}\tPROJ-611\tRefactor\t1h 30m\nTotal\t\t\t1h 30m`
    )
    expect(toastMocks.push).toHaveBeenCalledWith(`Copied 1 entry as text (${RANGE}).`)
  })

  test('CSV writes decimal hours a timesheet column can sum', async () => {
    loaded(entry('a', { issueKey: null, description: 'Sprint review', durationMs: 30 * 60_000 }))
    await useTimeTrackingStore.getState().copyWeek('csv')
    expect(clipboard.writeText).toHaveBeenCalledWith(
      `Date,Issue,Description,Duration\n${CURRENT_WEEK},,Sprint review,0.50`
    )
    expect(toastMocks.push).toHaveBeenCalledWith(`Copied 1 entry as CSV (${RANGE}).`)
  })

  // The palette offers the export from every section, so the ordinary case is a renderer where
  // the board has never been mounted and the week has therefore never been read.
  test('a copy from a never-loaded store reads the week rather than exporting nothing', async () => {
    mocked.getWeek.mockResolvedValue([
      entry('a', { issueKey: 'PROJ-611', description: 'Refactor', durationMs: 90 * 60_000 })
    ])
    expect(useTimeTrackingStore.getState().status).toBe('idle')

    await useTimeTrackingStore.getState().copyWeek('csv')

    expect(mocked.getWeek).toHaveBeenCalledWith(CURRENT_WEEK)
    expect(clipboard.writeText).toHaveBeenCalledWith(
      `Date,Issue,Description,Duration\n${CURRENT_WEEK},PROJ-611,Refactor,1.50`
    )
    expect(toastMocks.push).toHaveBeenCalledWith(`Copied 1 entry as CSV (${RANGE}).`)
  })

  test('a copy after a failed load reads the week again instead of exporting the blank board', async () => {
    useTimeTrackingStore.setState({ status: 'error', error: 'db gone', entries: [] })
    mocked.getWeek.mockResolvedValue([
      entry('a', { issueKey: null, description: 'Sprint review', durationMs: 30 * 60_000 })
    ])

    await useTimeTrackingStore.getState().copyWeek('csv')

    expect(clipboard.writeText).toHaveBeenCalledWith(
      `Date,Issue,Description,Duration\n${CURRENT_WEEK},,Sprint review,0.50`
    )
  })

  test('a week that cannot be read is reported as a failure, never claimed to be empty', async () => {
    mocked.getWeek.mockRejectedValue(new Error('db gone'))

    await useTimeTrackingStore.getState().copyWeek('csv')

    expect(clipboard.writeText).not.toHaveBeenCalled()
    expect(toastMocks.push).not.toHaveBeenCalled()
    expect(toastMocks.reportError).toHaveBeenCalledWith('Could not copy the week as CSV', 'db gone')
  })

  test('a genuinely empty week says so, and names the week it means', async () => {
    mocked.getWeek.mockResolvedValue([])
    await useTimeTrackingStore.getState().copyWeek('csv')
    expect(clipboard.writeText).toHaveBeenCalledWith('Date,Issue,Description,Duration')
    expect(toastMocks.push).toHaveBeenCalledWith(
      `The week ${RANGE} has no entries. Copied the CSV header alone.`
    )
  })

  test('a refused clipboard is reported, never an unhandled rejection', async () => {
    loaded(entry('a'))
    clipboard.writeText.mockRejectedValue(new Error('denied'))
    await useTimeTrackingStore.getState().copyWeek('text')
    expect(toastMocks.reportError).toHaveBeenCalled()
    expect(toastMocks.push).not.toHaveBeenCalled()
  })
})

describe('loadTimer', () => {
  test('reads the running timer without pulling a week', async () => {
    mocked.getTimer.mockResolvedValue(TIMER)
    await useTimeTrackingStore.getState().loadTimer()
    expect(useTimeTrackingStore.getState().timer).toEqual(TIMER)
    expect(mocked.getWeek).not.toHaveBeenCalled()
  })

  test('a core that cannot answer leaves the board alone rather than erroring', async () => {
    mocked.getTimer.mockRejectedValue(new Error('core down'))
    await useTimeTrackingStore.getState().loadTimer()
    expect(useTimeTrackingStore.getState().timer).toBeNull()
    expect(useTimeTrackingStore.getState().status).toBe('idle')
  })
})


test('a late same-week read cannot replace a newer response', async () => {
  let finish!: (value: TimeEntry[]) => void
  mocked.getWeek.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const first = useTimeTrackingStore.getState().loadWeek(CURRENT_WEEK)
  mocked.getWeek.mockResolvedValueOnce([entry('new')])
  await useTimeTrackingStore.getState().loadWeek(CURRENT_WEEK)
  finish([entry('old')])
  await first
  expect(useTimeTrackingStore.getState().entries.map(e => e.id)).toEqual(['new'])
})


test('A to B to A navigation rejects a late response from the first visit', async () => {
  let finish!: (value: TimeEntry[]) => void
  mocked.getWeek.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const first = useTimeTrackingStore.getState().loadWeek(CURRENT_WEEK)
  mocked.getWeek.mockResolvedValueOnce([entry('b')])
  await useTimeTrackingStore.getState().loadWeek(addDays(CURRENT_WEEK, 7))
  mocked.getWeek.mockResolvedValueOnce([entry('latest-a')])
  await useTimeTrackingStore.getState().loadWeek(CURRENT_WEEK)
  finish([entry('stale-a')])
  await first
  expect(useTimeTrackingStore.getState().entries.map(e => e.id)).toEqual(['latest-a'])
})

test('snapshot push reloads SQLite data without a new scan and returns subscription cleanup', async () => {
  let changed!: () => void
  const unsubscribe = vi.fn()
  mocked.onChanged.mockImplementation(cb => { changed = cb; return unsubscribe })
  mocked.getWeek.mockResolvedValue([entry('before')])
  await useTimeTrackingStore.getState().hydrate()
  const cleanup = useTimeTrackingStore.getState().subscribe()
  mocked.getWeek.mockResolvedValue([entry('after')])
  changed()
  await Promise.resolve()
  expect(useTimeTrackingStore.getState().entries.map(e => e.id)).toEqual(['after'])
  expect(mocked.refreshWeek).not.toHaveBeenCalled()
  cleanup()
  expect(unsubscribe).toHaveBeenCalledOnce()
})
