import type { MouseEvent } from 'react'
import type { TimeEntry } from '@common/domain'
import { formatDuration } from '@renderer/features/sessions'
import { IconTrash } from '@renderer/shared/ui/icons'
import { isSecondClick } from '../boardFocus'
import { useTimeTrackingStore } from '../store'

type GroupEntry = Extract<TimeEntry, { source: 'group' }>

/**
 * The entries inside an expanded group. A member names its issue only when it differs from the
 * group's own: repeating one key down the list says nothing new.
 */
export function GroupMembers({ group }: { group: GroupEntry }) {
  /** The member's own button goes away with it, so the keyboard moves up to the group. */
  function remove(member: GroupEntry['members'][number], e: MouseEvent<HTMLButtonElement>): void {
    if (isSecondClick(e)) return
    e.currentTarget.closest<HTMLElement>('.ix-tt-card')?.focus()
    void useTimeTrackingStore.getState().removeMember(group, member)
  }

  return (
    <ul className="ix-tt-card__members">
      {group.members.map((member) => {
        const ownKey = member.issueKey !== group.issueKey ? member.issueKey : null
        return (
          <li key={`${member.source}:${member.id}`} className="ix-tt-card__member">
            <span className="ix-tt-card__member-label" title={member.description}>
              {member.description}
            </span>
            {ownKey && <span className="ix-tt-card__member-key">{ownKey}</span>}
            <span className="ix-tt-card__member-dur">{formatDuration(member.durationMs)}</span>
            <button
              type="button"
              className="ix-iconbtn"
              title="Delete member"
              aria-label="Delete member"
              onClick={(e) => remove(member, e)}
            >
              <IconTrash width={12} height={12} />
            </button>
          </li>
        )
      })}
    </ul>
  )
}
