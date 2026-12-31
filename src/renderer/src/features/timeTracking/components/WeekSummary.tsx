import { useMemo } from 'react'
import { useProjectsStore } from '@renderer/features/projects'
import { IconChevronDown } from '@renderer/shared/ui/icons'
import { useTimeTrackingStore } from '../store'
import { formatTotal, totalMs } from '../time'
import { rollupByIssue, rollupByProject, type RollupRow } from '../rollup'
import { IconCopy } from './icons'

/** The panel the week total opens. Named so the button can point at it. */
const PANEL_ID = 'ix-tt-summary'

/**
 * Both rollups of the shown week, over the same entries the board and the grand total read, so the
 * figures on screen can never disagree.
 *
 * Derived with useMemo rather than in a selector: they build fresh nested arrays, which would leave
 * the store snapshot unstable and re-render the caller without end.
 */
function useRollups(): { byIssue: RollupRow[]; byProject: RollupRow[] } {
  const entries = useTimeTrackingStore((s) => s.entries)
  const projects = useProjectsStore((s) => s.projects)
  const overrides = useProjectsStore((s) => s.overrides)
  const byIssue = useMemo(() => rollupByIssue(entries), [entries])
  const byProject = useMemo(
    () => rollupByProject(entries, projects, overrides),
    [entries, projects, overrides]
  )
  return { byIssue, byProject }
}

/** The week's total, which opens its breakdown, and the two timesheet exports. */
export function WeekTotal() {
  const entries = useTimeTrackingStore((s) => s.entries)
  const open = useTimeTrackingStore((s) => s.summaryOpen)
  const { byIssue, byProject } = useRollups()
  const store = useTimeTrackingStore.getState()

  return (
    <div className="ix-tt-summary__head">
      <button
        type="button"
        className="ix-tt-summary__toggle"
        title={`Summary: ${counted(byIssue, 'issue')} · ${counted(byProject, 'project')}`}
        aria-expanded={open}
        aria-controls={open ? PANEL_ID : undefined}
        onClick={() => store.toggleSummary()}
      >
        <span className="ix-tt__sr">Summary </span>
        <span className="ix-tt__total">
          {formatTotal(totalMs(entries))} <span>total</span>
        </span>
        <IconChevronDown width={12} height={12} />
      </button>
      {/* The board is Monday to Friday, and so is everything copied from it. The titles say so
          rather than leaving someone to discover a missing Saturday in their timesheet. */}
      <button
        type="button"
        className="ix-iconbtn"
        title="Copy text (Monday to Friday)"
        aria-label="Copy text"
        onClick={() => void store.copyWeek('text')}
      >
        <IconCopy />
      </button>
      <button
        type="button"
        className="ix-iconbtn ix-tt-summary__csv"
        title="Copy CSV (Monday to Friday, decimal hours)"
        aria-label="Copy CSV"
        onClick={() => void store.copyWeek('csv')}
      >
        CSV
      </button>
    </div>
  )
}

/** The shown week rolled up two ways, on screen while the week total is open. */
export function WeekSummary() {
  const open = useTimeTrackingStore((s) => s.summaryOpen)
  const { byIssue, byProject } = useRollups()
  if (!open) return null

  return (
    <section id={PANEL_ID} className="ix-tt-summary" aria-label="Summary">
      <div className="ix-tt-summary__body">
        <Rollup title="By issue" rows={byIssue} />
        <Rollup title="By project" rows={byProject} />
      </div>
    </section>
  )
}

/**
 * How many buckets of a rollup are a real issue or project, e.g. `2 issues`. The catch-alls are
 * neither, and counting them would overstate how much of the week is attributed.
 */
function counted(rows: RollupRow[], noun: string): string {
  const count = rows.filter((r) => !r.catchAll).length
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

/** One rollup column: its heading and its buckets, heaviest first. */
function Rollup({ title, rows }: { title: string; rows: RollupRow[] }) {
  return (
    <div className="ix-tt-summary__group" data-rollup={title}>
      <h2 className="ix-tt-summary__group-head">{title}</h2>
      {rows.length === 0 ? (
        <div className="ix-tt-summary__empty">Nothing logged this week</div>
      ) : (
        rows.map((row) => (
          <div key={row.key} className="ix-tt-summary__row">
            <span
              className={`ix-tt-summary__label${row.catchAll ? ' ix-tt-summary__label--catch-all' : ''}`}
              title={row.label}
            >
              {row.label}
            </span>
            <span className="ix-tt-summary__entries" title={row.entries === 1 ? '1 entry' : `${row.entries} entries`}>
              {row.entries}
            </span>
            <span className="ix-tt-summary__total">{formatTotal(row.totalMs)}</span>
          </div>
        ))
      )}
    </div>
  )
}
