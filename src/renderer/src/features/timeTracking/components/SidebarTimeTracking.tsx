import { useMemo } from 'react'
import { IconRefresh } from '@renderer/shared/ui/icons'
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
  const rows = useMemo(() => rollupByIssue(entries), [entries])

  // Not `disabled` while it runs: that would drop the keyboard focus to the page.
  function refresh(): void {
    if (!loading) void useTimeTrackingStore.getState().refresh()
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
          {loading ? <span className="ix-spinner" aria-hidden /> : <IconRefresh width={14} height={14} />}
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
