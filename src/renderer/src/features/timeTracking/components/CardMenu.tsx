import { useEffect } from 'react'
import type { TimeEntry } from '@common/domain'
import { ContextMenu, type MenuEntry } from '@renderer/shared/ui/ContextMenu'
import { useTimeTrackingStore } from '../store'
import { formatShortDay, weekdayBeside } from '../time'

/** Where the menu opened, and the button that opened it when it was not a right-click. */
export interface MenuPosition {
  x: number
  y: number
  opener: HTMLButtonElement | null
}

/**
 * The rarer actions of a card: the two moves every card has, and what only a session's card can do.
 * Opened from its button the menu takes the keyboard and
 * gives it back, which the shared menu leaves to its caller; opened by a right-click it leaves the
 * focus where it was.
 */
export function CardMenu({ entry, position, onClose }: {
  entry: TimeEntry
  position: MenuPosition
  onClose: () => void
}) {
  const { opener } = position

  useEffect(() => {
    if (!opener) return
    const items = document.querySelectorAll<HTMLButtonElement>('.ix-menu [role="menuitem"]')
    const first = [...items].find((item) => !item.disabled)
    first?.focus()
  }, [opener])

  const store = useTimeTrackingStore.getState()
  const entries: MenuEntry[] = []
  const before = weekdayBeside(entry.day, -1)
  const after = weekdayBeside(entry.day, 1)
  entries.push(
    { label: `Move to ${formatShortDay(before)} (⌥←)`, onClick: () => void store.moveEntry(entry, before) },
    { label: `Move to ${formatShortDay(after)} (⌥→)`, onClick: () => void store.moveEntry(entry, after) }
  )
  if (entry.source === 'auto') entries.push({ separator: true })
  if (entry.source === 'auto' && entry.isWork === false && !entry.workConfirmed) {
    entries.push({ label: 'Je pracovní', onClick: () => void store.confirmWork(entry) })
  }
  if (entry.source === 'auto') {
    entries.push({
      label: entry.resumable ? 'Přegenerovat' : 'Přegenerovat (přepis není dostupný)',
      disabled: !entry.resumable,
      onClick: () => void store.regenerate(entry)
    })
  }

  function close(): void {
    onClose()
    opener?.focus()
  }

  return <ContextMenu x={position.x} y={position.y} anchor={opener} entries={entries} onClose={close} />
}
