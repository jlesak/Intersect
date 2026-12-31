import { dayKeyOf, isWeekday } from '@common/week'
import { useToastStore } from '@renderer/shared/ui/toast'
import { useMeetingsStore } from './meetingsStore'
import { useTimeTrackingStore } from './store'

/** Read everything the board shows again: the sessions of the week and the meetings of today. */
export async function refreshBoard(): Promise<void> {
  await Promise.all([useTimeTrackingStore.getState().refresh(), refreshMeetings()])
}

/** The Dashboard shows a failed sync beside its meetings. The board has no place for one. */
async function refreshMeetings(): Promise<void> {
  const today = dayKeyOf(Date.now())
  if (!isWeekday(today)) return
  const error = await useMeetingsStore.getState().refresh(today)
  if (error) useToastStore.getState().push(`Could not refresh meetings: ${error}`)
}
