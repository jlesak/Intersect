import { dayKeyOf } from '@common/week'
import { registerCapture } from '@renderer/shared/registries/captureRegistry'
import { registerCommand } from '@renderer/shared/registries/commandRegistry'
import { registerSidebarSection } from '@renderer/shared/registries/sidebarRegistry'
import { IconClock } from '@renderer/shared/ui/icons'
import { SidebarTimeTracking } from './components/SidebarTimeTracking'
import { TimerRailBadge } from './components/SidebarTimer'
import { TimeTrackingView } from './components/TimeTrackingView'
import { useToastStore } from '@renderer/shared/ui/toast'
import { labelledCapture, parseTimeCapture } from './captureInput'
import { refreshBoard } from './refreshBoard'
import { formatTotal, loggedEntryMessage } from './time'
import { useTimeTrackingStore } from './store'
import { useAgentRuntimeStore } from './agentRuntimeStore'

/**
 * Registers the Time Tracking sidebar section (owning the main area), its refresh and week-export
 * commands, and the `time:` quick capture. A captured span is always logged to today: the point of capturing one is
 * that the work just happened.
 */
export function registerTimeTrackingFeature(): void {
  registerSidebarSection({
    id: 'timeTracking',
    order: 12,
    label: 'Time Tracking',
    icon: IconClock,
    badge: TimerRailBadge,
    component: SidebarTimeTracking,
    mainComponent: TimeTrackingView
  })
  registerCommand({
    id: 'timeTracking.refresh',
    title: 'Refresh Time Tracking',
    group: 'Refresh',
    keywords: ['worklog', 'hours', 'timesheet', 'sync', 'reload'],
    handler: async () => {
      // Refresh the board and the agent-runtime supporting figures together.
      await Promise.all([
        refreshBoard(),
        useAgentRuntimeStore.getState().refresh()
      ])
    }
  })
  registerCommand({
    id: 'timeTracking.copyWeekText',
    title: 'Copy Week as Text',
    group: 'Time Tracking',
    keywords: ['worklog', 'timesheet', 'export', 'clipboard', 'paste'],
    handler: () => useTimeTrackingStore.getState().copyWeek('text')
  })
  registerCommand({
    id: 'timeTracking.copyWeekCsv',
    title: 'Copy Week as CSV',
    group: 'Time Tracking',
    keywords: ['worklog', 'timesheet', 'export', 'clipboard', 'spreadsheet'],
    handler: () => useTimeTrackingStore.getState().copyWeek('csv')
  })
  registerCapture({
    prefix: 'time:',
    hint: 'Log time - "time: 30m FID-123 sprint review"',
    preview(rest) {
      const parsed = parseTimeCapture(rest)
      // Promise only what can be logged: the core refuses an entry that names nothing.
      if (!parsed || !labelledCapture(parsed)) return null
      const against = parsed.issueKey ?? 'no issue'
      const what = parsed.description === '' ? '' : `: ${parsed.description}`
      return `Log ${formatTotal(parsed.durationMs)} today against ${against}${what}`
    },
    async run(rest) {
      const parsed = parseTimeCapture(rest)
      const entry = parsed && labelledCapture(parsed)
      if (!entry) return
      const day = dayKeyOf(Date.now())
      // The board is not on screen to contradict a false confirmation, so the store has to say
      // whether the entry was really written. A failure has already raised its own message.
      const written = await useTimeTrackingStore.getState().addManual({
        day,
        description: entry.description,
        issueKey: entry.issueKey,
        durationMs: entry.durationMs
      })
      if (!written) return
      // Captured from wherever the user was, the board is not on screen to show the new card, so
      // the entry has to say it landed. A span written to a weekend borrows the timer's wording
      // for the same reason it exists: the weekday board will not show it.
      useToastStore
        .getState()
        .push(loggedEntryMessage({ day, durationMs: entry.durationMs, issueKey: entry.issueKey }))
    }
  })
}
