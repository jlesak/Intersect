import type { TimeEntry } from '@common/domain'
import { IconMore, IconTrash } from '@renderer/shared/ui/icons'
import { isSecondClick } from '../boardFocus'
import { useTimeTrackingStore } from '../store'
import type { MenuPosition } from './CardMenu'
import { IconSelect, IconSplit, IconTerminal } from './icons'

/**
 * What can be done to a card beyond editing it. The bar floats over the card's top edge, on hover
 * and on keyboard focus, so it costs the card no room and never covers what the card says. Delete
 * stands apart from the rest, because it cannot be undone.
 */
export function CardActions({ entry, menuOpen, onSelect, onResume, onMenu, onDelete }: {
  entry: TimeEntry
  menuOpen: boolean
  onSelect?: (shift: boolean) => void
  onResume: () => void
  onMenu: (position: MenuPosition) => void
  onDelete: () => void
}) {
  if (entry.source === 'group') {
    return (
      <div className="ix-tt-card__actions">
        <button
          type="button"
          className="ix-iconbtn"
          title="Rozdělit"
          aria-label="Rozdělit"
          onClick={() => void useTimeTrackingStore.getState().ungroup(entry.id)}
        >
          <IconSplit />
        </button>
      </div>
    )
  }

  function openMenu(button: HTMLButtonElement): void {
    const box = button.getBoundingClientRect()
    onMenu({ x: box.left, y: box.bottom + 4, opener: button })
  }

  return (
    <div className={`ix-tt-card__actions${menuOpen ? ' ix-tt-card__actions--open' : ''}`}>
      {onSelect && (
        <button
          type="button"
          className="ix-iconbtn"
          title="Select (Space)"
          aria-label="Select"
          onClick={(e) => onSelect(e.shiftKey)}
        >
          <IconSelect />
        </button>
      )}
      {entry.source === 'auto' && entry.resumable && (
        <button
          type="button"
          className="ix-iconbtn"
          title="Resume"
          aria-label="Resume"
          onClick={onResume}
        >
          <IconTerminal />
        </button>
      )}
      {entry.source === 'auto' && (
        <button
          type="button"
          className="ix-iconbtn"
          title="More"
          aria-label="More"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(e) => openMenu(e.currentTarget)}
        >
          <IconMore width={14} height={14} />
        </button>
      )}
      <button
        type="button"
        className="ix-iconbtn ix-tt-card__delete"
        title="Delete (⌘⌫)"
        aria-label="Delete"
        onClick={(e) => { if (!isSecondClick(e)) onDelete() }}
      >
        <IconTrash width={13} height={13} />
      </button>
    </div>
  )
}
