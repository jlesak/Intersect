import type {
  NewManualTimeEntry,
  RestoredEntry,
  RunningTimer,
  SingleEntryRef,
  TimeEntry,
  TimeEntryRef,
  TimeEntryUpdate
} from '@common/domain'
import { ipc } from '@renderer/shared/ipc/client'

// Thin, mockable seam between the time tracking store and the preload bridge.
export const getWeek = (weekStart: string): Promise<TimeEntry[]> =>
  ipc().timeTracking.getWeek(weekStart)
export const refreshWeek = (weekStart: string): Promise<TimeEntry[]> =>
  ipc().timeTracking.refreshWeek(weekStart)
export const addManual = (input: NewManualTimeEntry): Promise<TimeEntry> =>
  ipc().timeTracking.addManual(input)
export const updateEntry = (
  ref: TimeEntryRef,
  update: Partial<TimeEntryUpdate>
): Promise<TimeEntry> => ipc().timeTracking.updateEntry(ref, update)
export const deleteEntry = (ref: SingleEntryRef): Promise<string> =>
  ipc().timeTracking.deleteEntry(ref)
export const undoDelete = (token: string): Promise<RestoredEntry> =>
  ipc().timeTracking.undoDelete(token)
export const moveEntry = (ref: TimeEntryRef, day: string): Promise<void> =>
  ipc().timeTracking.moveEntry(ref, day)
export const groupEntries = (refs: TimeEntryRef[]): Promise<string> =>
  ipc().timeTracking.groupEntries(refs)
export const groupDayByIssue = (day: string): Promise<string[]> =>
  ipc().timeTracking.groupDayByIssue(day)
export const updateGroup = (id: string, update: Partial<TimeEntryUpdate>): Promise<void> =>
  ipc().timeTracking.updateGroup(id, update)
export const ungroup = (id: string): Promise<void> => ipc().timeTracking.ungroup(id)
export const confirmWork = (ref: Extract<TimeEntryRef, { source: 'auto' }>): Promise<void> =>
  ipc().timeTracking.confirmWork(ref)
export const regenerate = (ref: Extract<TimeEntryRef, { source: 'auto' }>): Promise<void> =>
  ipc().timeTracking.regenerate(ref)
export const getTimer = (): Promise<RunningTimer | null> => ipc().timeTracking.getTimer()
export const startTimer = (description: string, issueKey: string | null): Promise<RunningTimer> =>
  ipc().timeTracking.startTimer(description, issueKey)
export const updateTimer = (description: string, issueKey: string | null): Promise<RunningTimer> =>
  ipc().timeTracking.updateTimer(description, issueKey)
export const stopTimer = (): Promise<TimeEntry | null> => ipc().timeTracking.stopTimer()

export const onChanged = (cb: () => void): (() => void) => ipc().timeTracking.onChanged(cb)
