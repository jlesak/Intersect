/**
 * Moving the keyboard around the board. Cards are found by where they sit on screen, because
 * "the card below" and "the next day that has any" are questions about the layout, not the data.
 */

const cardsIn = (day: Element | null): HTMLElement[] =>
  day ? [...day.querySelectorAll<HTMLElement>('.ix-tt-card')] : []

/** Where the arrows stop: every suggestion's Accept, then every card, in the order on screen. */
const stopsIn = (day: Element | null): HTMLElement[] =>
  day ? [...day.querySelectorAll<HTMLElement>('.ix-tt-proposal__accept, .ix-tt-card')] : []

const dayOf = (inside: Element): Element | null => inside.closest('.ix-tt__day')

/** The nearest day before or after this one that has something to land on. */
function dayWithStops(from: Element, step: 'nextElementSibling' | 'previousElementSibling'): Element | null {
  let day = from[step]
  while (day && stopsIn(day).length === 0) day = day[step]
  return day
}

/** Move from one stop to the one an arrow key points at. Answers whether the key was an arrow. */
export function focusByArrow(stop: HTMLElement, key: string): boolean {
  const day = dayOf(stop)
  if (!day) return false
  const siblings = stopsIn(day)
  const index = siblings.indexOf(stop)

  if (key === 'ArrowUp' || key === 'ArrowDown') {
    const next = siblings[index + (key === 'ArrowDown' ? 1 : -1)]
    next?.focus()
    return true
  }
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const target = dayWithStops(day, key === 'ArrowRight' ? 'nextElementSibling' : 'previousElementSibling')
    const stops = stopsIn(target)
    const next = stops[Math.min(index, stops.length - 1)]
    next?.focus()
    return true
  }
  return false
}

/** Put the keyboard on the day's first selected card. */
export function focusSelection(inside: Element): void {
  dayOf(inside)?.querySelector<HTMLElement>('.ix-tt-card--selected')?.focus()
}

/** Put the keyboard on the day's first card, or on its add button when it has no card. */
export function focusDay(inside: Element): void {
  const day = dayOf(inside)
  const heir = cardsIn(day)[0] ?? day?.querySelector<HTMLElement>('.ix-tt__add')
  heir?.focus()
}

/**
 * Hand the keyboard on before a card is deleted: to the card that takes its place, else the one
 * above, else the day's own add button. Without this the focus falls to the page and the next key
 * goes nowhere.
 */
export function focusPastCard(card: HTMLElement): void {
  const siblings = cardsIn(dayOf(card))
  const index = siblings.indexOf(card)
  const next = siblings[index + 1] ?? siblings[index - 1]
  const heir = next ?? dayOf(card)?.querySelector<HTMLElement>('.ix-tt__add')
  heir?.focus()
}

/**
 * The same for a meeting suggestion about to be answered. The keyboard goes on to the same answer
 * of the next one, so pressing Enter twice on Decline can never accept a meeting.
 */
export function focusPastProposal(proposal: HTMLElement, answer: HTMLElement): void {
  const day = dayOf(proposal)
  const siblings = day ? [...day.querySelectorAll<HTMLElement>('.ix-tt-proposal')] : []
  const index = siblings.indexOf(proposal)
  const next = siblings[index + 1] ?? siblings[index - 1]
  const position = [...proposal.querySelectorAll('button')].indexOf(answer as HTMLButtonElement)
  const sameAnswer = next?.querySelectorAll('button')[position]
  if (sameAnswer) sameAnswer.focus()
  else focusDay(proposal)
}

/** Put the keyboard on a day's first card, or on the board's first card when that day has none. */
export function focusFirstCard(board: HTMLElement, day: string): void {
  const wanted = cardsIn(board.querySelector(`[data-day="${day}"]`))
  const target = wanted[0] ?? cardsIn(board)[0]
  target?.focus()
}

/**
 * The second click of a double click. After an action that removes its own button it lands on
 * whatever has moved into that place, which nobody has decided to press.
 */
export const isSecondClick = (e: { detail: number }): boolean => e.detail > 1

/** Whether a key press belongs to whatever the user is typing into. */
export function isTyping(): boolean {
  const active = document.activeElement
  return active instanceof HTMLElement && active.matches('input, textarea, select, [contenteditable="true"]')
}
