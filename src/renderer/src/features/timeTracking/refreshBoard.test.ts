import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { MeetingSnapshot } from '@common/domain'

vi.mock('./ipc')
vi.mock('./meetingsIpc')
import * as api from './ipc'
import * as meetings from './meetingsIpc'
import { useToastStore } from '@renderer/shared/ui/toast'
import { refreshBoard } from './refreshBoard'

const WEDNESDAY = '2026-08-05'
const SATURDAY = '2026-08-08'
const snapshot = (error: string | null): MeetingSnapshot => ({
  day: WEDNESDAY, syncedAt: null, meetings: [], error
})
const toasts = (): string[] => useToastStore.getState().toasts.map((toast) => toast.message)

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${WEDNESDAY}T12:00:00`))
  vi.mocked(api.refreshWeek).mockResolvedValue([])
  vi.mocked(meetings.refresh).mockResolvedValue(snapshot(null))
  useToastStore.setState({ toasts: [] })
})
afterEach(() => { vi.useRealTimers() })

test('Refresh re-scans the sessions and fetches the meetings of today', async () => {
  await refreshBoard()
  expect(api.refreshWeek).toHaveBeenCalledOnce()
  expect(vi.mocked(meetings.refresh).mock.calls).toEqual([[WEDNESDAY]])
  expect(toasts()).toEqual([])
})

test('a calendar that does not answer is named, because the board shows no error for it', async () => {
  vi.mocked(meetings.refresh).mockResolvedValue(snapshot('permission required'))
  await refreshBoard()
  expect(toasts()).toEqual(['Could not refresh meetings: permission required'])
})

test('a weekend fetches no meetings: the board has no column for them', async () => {
  vi.setSystemTime(new Date(`${SATURDAY}T12:00:00`))
  await refreshBoard()
  expect(api.refreshWeek).toHaveBeenCalledOnce()
  expect(meetings.refresh).not.toHaveBeenCalled()
})
