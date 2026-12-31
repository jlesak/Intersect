import type { CalendarMeeting, MeetingProposal, MeetingSnapshot, TimeEntry } from '@common/domain'
import { ipc } from '@renderer/shared/ipc/client'

export const get = (day: string): Promise<MeetingSnapshot> => ipc().meetings.get(day)
export const open = (day: string): Promise<MeetingSnapshot> => ipc().meetings.open(day)
export const refresh = (day: string): Promise<MeetingSnapshot> => ipc().meetings.refresh(day)
export const listProposals = (weekStart: string): Promise<MeetingProposal[]> =>
  ipc().meetings.listProposals(weekStart)
export const accept = (source: CalendarMeeting['source'], externalId: string): Promise<TimeEntry | null> =>
  ipc().meetings.accept(source, externalId)
export const acceptAll = (day: string): Promise<TimeEntry[]> => ipc().meetings.acceptAll(day)
export const decline = (source: CalendarMeeting['source'], externalId: string): Promise<void> =>
  ipc().meetings.decline(source, externalId)
/** The core pushes one event for everything on the board, suggestions included. */
export const onChanged = (cb: () => void): (() => void) => ipc().timeTracking.onChanged(cb)
export const openExternal = (url: string): Promise<void> => ipc().system.openExternal(url)
