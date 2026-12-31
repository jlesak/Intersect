import type {
  NewManualTimeEntry,
  RunningTimer,
  TimeEntry,
  TimeEntryRef,
  TimeEntryUpdate
} from '@common/domain'
import { addDays, weekStartOf } from '@common/week'
import { createStore } from '@renderer/shared/store/createStore'
import { reportError, useToastStore } from '@renderer/shared/ui/toast'
import * as api from './ipc'
import { formatWeekRange, loggedEntryNotice } from './time'
import { weekAsCsv, weekAsText } from './weekExport'

type Status = 'idle' | 'loading' | 'ready' | 'error'

/** A card an action has just put on the board, and the part of it that should take the keyboard. */
export interface FreshCard {
  id: string
  focus: 'none' | 'card' | 'description'
}

type GroupEntry = Extract<TimeEntry, { source: 'group' }>

/** The two shapes the shown week can be copied in. */
export type WeekExportFormat = 'text' | 'csv'

interface TimeTrackingState {
  status: Status
  error: string | null
  /** The shown week's Monday day key (`yyyy-mm-dd`, local calendar). */
  weekStart: string
  /** The week that was the current one when the shown week was opened. */
  openedIn: string
  /** The shown week's merged entries, in main's day-then-time order. */
  entries: TimeEntry[]
  selection: { day: string; ids: string[]; anchor: string } | null
  /** The entry line's unsent text and picked day, kept while another section is open. */
  entryLine: string
  entryDay: string | null
  /** The card the last action produced, until that card has scrolled itself into view. */
  fresh: FreshCard | null
  /** The work timer currently running, or null. Elapsed time is derived from it, never stored. */
  timer: RunningTimer | null
  /**
   * Whether the weekly summary panel is expanded. Session-lived on purpose: the board is the
   * primary surface, so every visit starts with it at full height.
   */
  summaryOpen: boolean
  /** First-open load of the current week (no-op unless idle). */
  hydrate(): Promise<void>
  /**
   * Move on to the current week when the shown one was current once and has only been left open
   * since. A week the user browsed to stays.
   */
  catchUp(): Promise<void>
  reload(): Promise<void>
  subscribe(): () => void
  loadWeek(weekStart: string): Promise<void>
  prevWeek(): Promise<void>
  nextWeek(): Promise<void>
  goToday(): Promise<void>
  /** Force a session re-scan from disk, then reload the shown week. */
  refresh(): Promise<void>
  /**
   * Log a manual entry, answering whether it was really written. Quick capture confirms the entry
   * to a user who is not looking at the board, so it has to know a failure from a success.
   */
  addManual(input: NewManualTimeEntry): Promise<boolean>
  /** Answers whether the change was saved, so a card knows which of its fields still are not. */
  updateEntry(entry: TimeEntry, update: Partial<TimeEntryUpdate>): Promise<boolean>
  removeEntry(entry: TimeEntry): Promise<void>
  /** Delete one member of a group. */
  removeMember(group: GroupEntry, member: TimeEntry): Promise<void>
  selectEntry(entry: TimeEntry, dayEntries: TimeEntry[], shift: boolean): void
  clearSelection(): void
  setEntryLine(text: string): void
  setEntryDay(day: string | null): void
  /** The card named by `fresh` has shown itself, so nothing else may act on the cue. */
  claimFresh(): void
  groupSelected(day: string): Promise<void>
  groupDayByIssue(day: string): Promise<void>
  updateGroup(id: string, update: Partial<TimeEntryUpdate>): Promise<boolean>
  ungroup(id: string): Promise<void>
  confirmWork(entry: TimeEntry): Promise<void>
  regenerate(entry: TimeEntry): Promise<void>
  /** Show or hide the weekly summary panel. */
  toggleSummary(): void
  /**
   * Put the shown week on the clipboard for a company timesheet, as a readable tab-separated
   * block or as CSV. Reads the week first whenever it has not been loaded, so the export covers
   * the week itself rather than whichever surface happened to mount.
   */
  copyWeek(format: WeekExportFormat): Promise<void>
  /**
   * Read the running timer without loading a week. Called at boot so a timer left running across
   * a relaunch is on screen wherever the user happens to open the app.
   */
  loadTimer(): Promise<void>
  startTimer(description: string, issueKey: string | null): Promise<void>
  updateTimer(description: string, issueKey: string | null): Promise<void>
  /** Stop and log the span, then re-read the week so the new entry is on the board. */
  stopTimer(): Promise<void>
}

const reference = (entry: TimeEntry): TimeEntryRef => entry.source === 'auto'
  ? { source: 'auto', sessionId: entry.sessionId, day: entry.day }
  : { source: entry.source, id: entry.id }

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export const useTimeTrackingStore = createStore<TimeTrackingState>()((set, get) => {
  let readSequence = 0
  /** Reload the shown week; a response for a week no longer shown is dropped. */
  async function reload(): Promise<void> {
    const weekStart = get().weekStart
    const request = ++readSequence
    try {
      const entries = await api.getWeek(weekStart)
      if (get().weekStart !== weekStart || request !== readSequence) return
      set({ status: 'ready', error: null, entries })
    } catch (e) {
      if (get().weekStart !== weekStart || request !== readSequence) return
      set({ status: 'error', error: message(e) })
    }
  }

  /** Read the running timer from the core. A failure leaves the last known value alone. */
  async function loadTimer(): Promise<void> {
    try {
      set({ timer: await api.getTimer() })
    } catch {
      // The board is still usable without the timer; a toast here would fire on every reload.
    }
  }

  /**
   * Run a mutation, then re-read the week so the board always shows main's truth. Answers whether
   * the mutation itself succeeded; a failure has already been reported to the user.
   */
  async function mutate(op: () => Promise<unknown>, failure: string): Promise<boolean> {
    ++readSequence
    let ok = true
    try {
      await op()
    } catch (e) {
      ok = false
      reportError(failure, e)
    }
    await reload()
    return ok
  }

  return {
    reload,
    subscribe() { return api.onChanged(() => {
      if (get().status !== 'idle') void reload()
    }) },
    status: 'idle',
    error: null,
    weekStart: weekStartOf(Date.now()),
    openedIn: weekStartOf(Date.now()),
    entries: [],
    selection: null,
    entryLine: '',
    entryDay: null,
    fresh: null,
    timer: null,
    summaryOpen: false,

    toggleSummary() {
      set((s) => ({ summaryOpen: !s.summaryOpen }))
    },

    async copyWeek(format) {
      const label = format === 'csv' ? 'CSV' : 'text'
      // The palette offers this from every section, so the export cannot assume a board has ever
      // been on screen. Reading whatever happens to be in memory would put an empty timesheet on
      // the clipboard, so an unread week is read here first. A retry after a failed load belongs
      // here too: the alternative is exporting the blank board that failure left behind.
      if (get().status !== 'ready') await get().loadWeek(get().weekStart)

      const { status, entries, error, weekStart } = get()
      if (status !== 'ready') {
        reportError(`Could not copy the week as ${label}`, error ?? 'the week could not be read')
        return
      }

      try {
        await navigator.clipboard.writeText(
          format === 'csv' ? weekAsCsv(entries) : weekAsText(entries)
        )
      } catch (e) {
        reportError(`Could not copy the week as ${label}`, e)
        return
      }
      // Nothing on screen changes when a copy succeeds, so the confirmation is the only evidence
      // the user gets that the clipboard now holds their week. It names the range because the
      // palette copies a week the user may not be looking at.
      const range = formatWeekRange(weekStart)
      useToastStore
        .getState()
        .push(
          entries.length === 0
            ? `The week ${range} has no entries. Copied the ${label} header alone.`
            : `Copied ${entries.length} ${entries.length === 1 ? 'entry' : 'entries'} as ${label} (${range}).`
        )
    },

    async loadTimer() {
      await loadTimer()
    },

    async hydrate() {
      if (get().status !== 'idle') return
      set({ status: 'loading', error: null })
      await reload()
      await loadTimer()
    },

    async catchUp() {
      const { weekStart, openedIn } = get()
      const current = weekStartOf(Date.now())
      const leftOpen = weekStart === openedIn && openedIn !== current
      if (leftOpen) await get().loadWeek(current)
    },

    async loadWeek(weekStart) {
      set({
        weekStart, openedIn: weekStartOf(Date.now()), status: 'loading', error: null,
        entries: [], selection: null, fresh: null
      })
      await reload()
    },

    async prevWeek() {
      await get().loadWeek(addDays(get().weekStart, -7))
    },

    async nextWeek() {
      await get().loadWeek(addDays(get().weekStart, 7))
    },

    async goToday() {
      await get().loadWeek(weekStartOf(Date.now()))
    },

    async refresh() {
      const weekStart = get().weekStart
      const request = ++readSequence
      set({ status: 'loading' })
      try {
        const entries = await api.refreshWeek(weekStart)
        if (get().weekStart !== weekStart || request !== readSequence) return
        set({ status: 'ready', error: null, entries })
      } catch (e) {
        if (get().weekStart !== weekStart || request !== readSequence) return
        set({ status: get().entries.length > 0 ? 'ready' : 'error', error: message(e) })
        reportError('Could not refresh time tracking', e)
      }
      await loadTimer()
    },

    async addManual(input) {
      const add = async (): Promise<void> => {
        const entry = await api.addManual(input)
        set({ fresh: { id: entry.id, focus: 'none' } })
      }
      return mutate(add, 'Could not add the entry')
    },

    async updateEntry(entry, update) {
      return mutate(() => api.updateEntry(reference(entry), update), 'Could not save the change')
    },

    selectEntry(entry, dayEntries, shift) {
      if (entry.source === 'group') return
      const previous = get().selection
      const day = entry.day
      if (shift && previous?.day === day) {
        const from = dayEntries.findIndex(item => item.id === previous.anchor)
        const to = dayEntries.findIndex(item => item.id === entry.id)
        if (from >= 0 && to >= 0) {
          set({ selection: { day, anchor: previous.anchor,
            ids: dayEntries.slice(Math.min(from, to), Math.max(from, to) + 1)
              .filter(item => item.source !== 'group').map(item => item.id) } })
          return
        }
      }
      set({ selection: { day, anchor: entry.id, ids: previous?.day === day &&
        previous.ids.includes(entry.id) ? previous.ids.filter(id => id !== entry.id) :
        [...(previous?.day === day ? previous.ids : []), entry.id] } })
    },

    clearSelection() {
      set({ selection: null })
    },

    setEntryLine(text) {
      set({ entryLine: text })
    },

    setEntryDay(day) {
      set({ entryDay: day })
    },

    claimFresh() {
      set({ fresh: null })
    },

    async groupSelected(day) {
      const selection = get().selection
      if (selection?.day !== day || selection.ids.length < 2) return
      const entries = get().entries.filter(entry => entry.day === day &&
        selection.ids.includes(entry.id))
      if (entries.length < 2) return
      // Ended before the answer comes back, so a second G cannot group the same cards twice.
      set({ selection: null })
      // A new group is named after its members, so its description is the next thing to type.
      const group = async (): Promise<void> => {
        const id = await api.groupEntries(entries.map(reference))
        set({ fresh: { id, focus: 'description' } })
      }
      const grouped = await mutate(group, 'Could not group the entries')
      if (!grouped && get().selection === null) set({ selection })
    },

    async groupDayByIssue(day) {
      const group = async (): Promise<void> => {
        const [first] = await api.groupDayByIssue(day)
        if (first) set({ fresh: { id: first, focus: 'card' } })
      }
      if (await mutate(group, 'Could not group the day')) set({ selection: null })
    },

    async updateGroup(id, update) {
      return mutate(() => api.updateGroup(id, update), 'Could not save the group')
    },

    async ungroup(id) {
      const group = get().entries.find((entry) => entry.id === id)
      const first = group?.source === 'group' ? group.members[0] : undefined
      const split = async (): Promise<void> => {
        await api.ungroup(id)
        if (first) set({ fresh: { id: first.id, focus: 'card' } })
      }
      await mutate(split, 'Could not split the group')
    },

    async removeEntry(entry) {
      await mutate(() => api.deleteEntry(reference(entry)), 'Could not delete the entry')
    },

    async removeMember(group, member) {
      const rest = group.members.filter((other) => other.id !== member.id)
      const remove = async (): Promise<void> => {
        await api.deleteEntry(reference(member))
        // The core dissolves a group of one, and its last member is what stays on the board.
        if (rest.length === 1) set({ fresh: { id: rest[0].id, focus: 'card' } })
      }
      await mutate(remove, 'Could not delete the entry')
    },

    async confirmWork(entry) {
      if (entry.source !== 'auto') return
      await mutate(() => api.confirmWork({ source: 'auto', sessionId: entry.sessionId,
        day: entry.day }), 'Could not mark the card as work')
    },

    async regenerate(entry) {
      if (entry.source !== 'auto') return
      await mutate(() => api.regenerate({ source: 'auto', sessionId: entry.sessionId,
        day: entry.day }), 'Could not queue the summary')
    },

    async startTimer(description, issueKey) {
      try {
        set({ timer: await api.startTimer(description, issueKey) })
      } catch (e) {
        reportError('Could not start the timer', e)
      }
    },

    async updateTimer(description, issueKey) {
      try {
        set({ timer: await api.updateTimer(description, issueKey) })
      } catch (e) {
        reportError('Could not change what the timer is tracking', e)
      }
    },

    async stopTimer() {
      let logged: TimeEntry | null
      try {
        logged = await api.stopTimer()
        set({ timer: null, fresh: logged && { id: logged.id, focus: 'none' } })
      } catch (e) {
        reportError('Could not stop the timer', e)
        // The core is the authority on whether it is still running, so ask rather than guess.
        await loadTimer()
        return
      }
      // A span the board cannot show is still a span that was recorded, and the user has to be
      // told where it went rather than left staring at an unchanged board.
      const notice = logged && loggedEntryNotice(logged)
      if (notice) useToastStore.getState().push(notice)
      await reload()
    }
  }
})
