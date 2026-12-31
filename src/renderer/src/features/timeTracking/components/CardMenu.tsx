import { useEffect } from 'react'
import type { TimeEntry } from '@common/domain'
import { ContextMenu, type MenuEntry } from '@renderer/shared/ui/ContextMenu'
import { useTimeTrackingStore } from '../store'

/** Where the menu opened, and the button that opened it when it was not a right-click. */
export interface MenuPosition {
  x: number
  y: number
  opener: HTMLButtonElement | null
}

/**
 * The rarer actions of a session's card. Opened from its button the menu takes the keyboard and
 * gives it back, which the shared menu leaves to its caller; opened by a right-click it leaves the
 * focus where it was.
 */
export function CardMenu({ entry, position, onClose }: {
  entry: Extract<TimeEntry, { source: 'auto' }>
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
  if (entry.isWork === false && !entry.workConfirmed) {
    entries.push({ label: 'Je pracovní', onClick: () => void store.confirmWork(entry) })
  }
  entries.push({
    label: entry.resumable ? 'Přegenerovat' : 'Přegenerovat (přepis není dostupný)',
    disabled: !entry.resumable,
    onClick: () => void store.regenerate(entry)
  })

  function close(): void {
    onClose()
    opener?.focus()
  }

  return <ContextMenu x={position.x} y={position.y} anchor={opener} entries={entries} onClose={close} />
}
