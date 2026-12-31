import { useMemo } from 'react'
import { IconRefresh } from '@renderer/shared/ui/icons'
import { useMeetingsStore } from '../meetingsStore'
import { refreshBoard } from '../refreshBoard'
import { rollupByIssue } from '../rollup'
import { useTimeTrackingStore } from '../store'
import { formatTotal } from '../time'

/**
 * The sidebar rail for the Time Tracking section: where the shown week went, issue by issue. It
 * answers the one question the day columns cannot, without costing the board any room.
 */
export function SidebarTimeTracking() {
  const entries = useTimeTrackingStore((s) => s.entries)
  const loading = useTimeTrackingStore((s) => s.status === 'loading')
  const fetchingMeetings = useMeetingsStore((s) => s.loading)
  const rows = useMemo(() => rollupByIssue(entries), [entries])

  // Not `disabled` while it runs: that would drop the keyboard focus to the page. A calendar can
  // take a minute to answer, so it does not hold back the next refresh.
  function refresh(): void {
    if (!loading) void refreshBoard()
  }

  return (
    <div className="ix-sidebar__body">
      <div className="ix-sidebar__section">
        <span className="ix-tt-issues__head">By issue</span>
        <button
          type="button"
          className="ix-iconbtn"
          title="Refresh"
          aria-label="Refresh"
          aria-disabled={loading}
          onClick={refresh}
        >
          {loading || fetchingMeetings
            ? <span className="ix-spinner" aria-hidden />
            : <IconRefresh width={14} height={14} />}
        </button>
      </div>
      <ul className="ix-sidebar__list ix-tt-issues">
        {rows.map((row) => (
          <li key={row.key} className="ix-tt-issues__row">
            <span title={row.label}>{row.label}</span>
            <span>{formatTotal(row.totalMs)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
