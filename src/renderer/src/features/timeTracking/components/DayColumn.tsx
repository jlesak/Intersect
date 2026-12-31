import type { AgentRuntimeDay, MeetingProposal, TimeEntry } from '@common/domain'
import { IconClose, IconPlus } from '@renderer/shared/ui/icons'
import { focusDay, focusSelection } from '../boardFocus'
import { formatAgentRuntime, formatDayDate, formatTotal, totalMs } from '../time'
import { EntryCard } from './EntryCard'
import { IconCheckAll, IconGroup } from './icons'
import { MeetingProposalCard } from './MeetingProposalCard'
import { useMeetingsStore } from '../meetingsStore'
import { useTimeTrackingStore } from '../store'

/**
 * One weekday of the board: its name, date and total over the day's cards. `isTarget` marks the day
 * the entry line above is about to log to. `runtime`, when present, is the day's agent-runtime
 * figure: read-only context under the cards, never itself a worklog.
 */
export function DayColumn({
  day,
  name,
  entries,
  isToday,
  isTarget = false,
  runtime,
  proposals = [],
  onAdd
}: {
  day: string
  name: string
  entries: TimeEntry[]
  isToday: boolean
  isTarget?: boolean
  runtime?: AgentRuntimeDay
  proposals?: MeetingProposal[]
  onAdd: (day: string) => void
}) {
  const selection = useTimeTrackingStore((state) => state.selection)
  const selected = selection?.day === day ? selection.ids.filter((id) =>
    entries.some((entry) => entry.id === id && entry.source !== 'group')) : []
  const selecting = selected.length > 0
  const state = `${isToday ? ' ix-tt__day--today' : ''}${isTarget ? ' ix-tt__day--target' : ''}`

  return (
    <section
      className={`ix-tt__day${state}`}
      data-day={day}
      aria-label={`${name} ${formatDayDate(day)}`}
      aria-current={isToday ? 'date' : undefined}
    >
      <header className="ix-tt__day-head">
        <div className="ix-tt__day-line">
          {/* A narrow column shows the first three letters alone. */}
          <h2 className="ix-tt__day-name">
            {name.slice(0, 3)}
            <span>{name.slice(3)}</span>
          </h2>
          <span className="ix-tt__day-date">{formatDayDate(day)}</span>
          <button
            type="button"
            className="ix-iconbtn ix-tt__add"
            title={isToday ? 'Add entry (N)' : 'Add entry'}
            aria-label="Add entry"
            onClick={() => onAdd(day)}
          >
            <IconPlus width={14} height={14} />
          </button>
        </div>
        <div className="ix-tt__day-line">
          <span className={`ix-tt__day-total${entries.length === 0 ? ' ix-tt__day-total--none' : ''}`}>
            {entries.length === 0 ? '—' : formatTotal(totalMs(entries))}
          </span>
          {selecting ? (
            <SelectionActions day={day} count={selected.length} />
          ) : (
            sharesAnIssue(entries) && (
              <button
                type="button"
                className="ix-iconbtn ix-tt__group-by-issue"
                title="Seskupit den podle issue"
                aria-label="Seskupit den podle issue"
                onClick={() => void useTimeTrackingStore.getState().groupDayByIssue(day)}
              >
                <IconGroup />
              </button>
            )
          )}
        </div>
      </header>

      <div className="ix-tt__day-body">
        {isToday && proposals.length > 1 && (
          <button
            type="button"
            className="ix-btn ix-btn--ghost ix-tt-proposal__all"
            onClick={(e) => {
              focusDay(e.currentTarget)
              void useMeetingsStore.getState().acceptAll(day)
            }}
          >
            <IconCheckAll />
            Accept all
          </button>
        )}
        {isToday && proposals.map((proposal) => (
          <MeetingProposalCard key={`${proposal.source}:${proposal.externalId}`} proposal={proposal} />
        ))}
        {entries.map((entry) => (
          <EntryCard
            key={entry.id}
            entry={entry}
            selected={selected.includes(entry.id)}
            selecting={selecting}
            onSelect={(shift) => useTimeTrackingStore.getState().selectEntry(entry, entries, shift)}
          />
        ))}
        {runtime && (
          <div
            className="ix-tt__day-runtime ix-ctx__hint"
            data-runtime-day={day}
            title={runtime.hasLowConfidence ? 'Includes coarse transcript estimate' : undefined}
          >
            {formatAgentRuntime(runtime)}
          </div>
        )}
      </div>
    </section>
  )
}

/** What a day's selection can do, in place of the day's own actions while it lasts. */
function SelectionActions({ day, count }: { day: string; count: number }) {
  const store = useTimeTrackingStore.getState()
  return (
    <span className="ix-tt__selection">
      {count >= 2 && (
        <button
          type="button"
          className="ix-iconbtn ix-tt__group"
          title="Seskupit (G)"
          aria-label="Seskupit"
          onClick={() => void store.groupSelected(day)}
        >
          <IconGroup />
        </button>
      )}
      <button
        type="button"
        className="ix-iconbtn"
        title="Clear selection (Esc)"
        aria-label="Clear selection"
        onClick={(e) => {
          focusSelection(e.currentTarget)
          store.clearSelection()
        }}
      >
        <IconClose width={13} height={13} />
      </button>
    </span>
  )
}

/**
 * Whether grouping the day by issue would do anything: at least two loose cards on one issue. A
 * card marked as not work stays out of it, as it does in the core.
 */
function sharesAnIssue(entries: TimeEntry[]): boolean {
  const seen = new Set<string>()
  for (const entry of entries) {
    if (entry.source === 'group' || !entry.issueKey) continue
    if (entry.source === 'auto' && entry.isWork === false) continue
    if (seen.has(entry.issueKey)) return true
    seen.add(entry.issueKey)
  }
  return false
}
