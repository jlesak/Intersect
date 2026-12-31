import { useRef, type KeyboardEvent, type MouseEvent } from 'react'
import type { MeetingProposal } from '@common/domain'
import { useProjectsStore } from '@renderer/features/projects'
import { IconCalendar, IconClose } from '@renderer/shared/ui/icons'
import { focusByArrow, focusPastProposal, isSecondClick } from '../boardFocus'
import { useMeetingsStore } from '../meetingsStore'
import { formatTotal } from '../time'
import { IconCheck } from './icons'

/**
 * A meeting that could become an entry. The dashed outline says it is not logged yet, and its two
 * answers are always on screen: a suggestion exists only to be answered.
 */
export function MeetingProposalCard({ proposal }: { proposal: MeetingProposal }) {
  const projectName = useProjectsStore((s) =>
    proposal.projectId ? s.projects.find((p) => p.id === proposal.projectId)?.name ?? 'Other' : null)
  const target = proposal.issueKey ?? projectName ?? 'no issue'
  const card = useRef<HTMLDivElement>(null)

  /** The card leaves with its answer, so the keyboard moves on first. */
  function answer(
    e: MouseEvent<HTMLButtonElement>,
    send: (proposal: MeetingProposal) => Promise<void>
  ): void {
    if (isSecondClick(e)) return
    if (card.current) focusPastProposal(card.current, e.currentTarget)
    void send(proposal)
  }

  function keyDown(e: KeyboardEvent<HTMLDivElement>): void {
    const accept = card.current?.querySelector<HTMLElement>('.ix-tt-proposal__accept')
    if (accept && focusByArrow(accept, e.key)) e.preventDefault()
  }

  return (
    <div
      ref={card}
      className="ix-tt-proposal"
      role="group"
      aria-label={`Suggested meeting: ${proposal.description}`}
      data-proposal-id={proposal.externalId}
      onKeyDown={keyDown}
    >
      <div className="ix-tt-proposal__title" title={proposal.description}>
        <IconCalendar width={13} height={13} aria-hidden />
        <span>{proposal.description}</span>
      </div>
      <div className="ix-tt-proposal__foot">
        <span className="ix-tt-proposal__target">
          {formatTotal(proposal.durationMs)} · {target}
        </span>
        <span className="ix-tt-proposal__actions">
          <button
            type="button"
            className="ix-iconbtn"
            title="Decline"
            aria-label="Decline"
            onClick={(e) => answer(e, useMeetingsStore.getState().decline)}
          >
            <IconClose width={13} height={13} />
          </button>
          <button
            type="button"
            className="ix-iconbtn ix-tt-proposal__accept"
            title="Accept"
            aria-label="Accept"
            onClick={(e) => answer(e, useMeetingsStore.getState().accept)}
          >
            <IconCheck />
          </button>
        </span>
      </div>
    </div>
  )
}
