import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { type ElectronApplication, type Locator, type Page } from '@playwright/test'
import {
  expect,
  addWorkspace,
  launch,
  openRailSection,
  RAIL_LABELS,
  stubQuitConfirm,
  tempDir,
  test,
  userDataDir
} from './harness'

/** The local `yyyy-mm-dd` day key of a Date (mirrors the app's local-calendar bucketing). */
function dayKey(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** This week's weekday at the given offset from Monday (0 = Monday), computed from Date.now(). */
function weekdayThisWeek(offsetFromMonday: number): string {
  const now = new Date()
  const sinceMonday = (now.getDay() + 6) % 7
  return dayKey(
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - sinceMonday + offsetFromMonday)
  )
}

/** An ISO timestamp at a local time of day on the given day key; minute overflow rolls the hour. */
function isoAt(day: string, hour: number, minute = 0): string {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y, m - 1, d, hour, minute).toISOString()
}

// The fixture's four sessions, placed relative to the current week at test runtime: two Monday
// cards, one Tuesday card, plus a Saturday session that must never appear.
const MONDAY = weekdayThisWeek(0)
const TUESDAY = weekdayThisWeek(1)
const WEDNESDAY = weekdayThisWeek(2)
const SATURDAY = weekdayThisWeek(5)

/**
 * A session's active time is the sum of the gaps between its consecutive timestamped records, each
 * gap capped at ten minutes of idle. The fixture therefore states each session as its list of gaps,
 * and every expected card duration and day total below is the arithmetic on these lists:
 *
 * - Monday, `Lock owner on the card`: 8+9+7+9+8+9+6+7 = 63m, so `1h 3m`.
 * - Monday, `Rail spacing pass`: 5+7 = 12m, so `12m`.
 *   Monday's column total is therefore 1h 15m - a figure no single card carries, which is what
 *   makes the day total a real assertion about grouping rather than an echo of one card.
 * - Tuesday, `Board scaffolding`: a single 60m gap, clamped by the idle cap to `10m`. This is the
 *   one session that pins the cap; every other gap stays under ten minutes on purpose.
 * - The whole board: 63 + 12 + 10 = 85m, so `1h 25m total`.
 */
const MONDAY_LONG_GAPS = [8, 9, 7, 9, 8, 9, 6, 7]
const MONDAY_SHORT_GAPS = [5, 7]
const TUESDAY_IDLE_GAPS = [60]

/** Write one session file into a fixture tree. */
function writeSession(projectsDir: string, folder: string, id: string, lines: object[]): void {
  const dir = join(projectsDir, folder)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n'))
}

/**
 * One session file: an untimestamped title record, then alternating user/assistant records placed
 * at the running sum of `gapMinutes` after `startHour`. Several records per session is what lets
 * the fixture dictate an exact active time - two records alone can only ever express one gap.
 */
function session(
  title: string,
  day: string,
  startHour: number,
  gapMinutes: number[],
  gitBranch: string,
  cwd = '/tmp/proj'
): object[] {
  const records: object[] = [
    { type: 'ai-title', aiTitle: title },
    {
      type: 'user',
      message: { role: 'user', content: 'do the work' },
      timestamp: isoAt(day, startHour),
      cwd,
      gitBranch,
      isMeta: false
    }
  ]
  let minute = 0
  gapMinutes.forEach((gap, i) => {
    minute += gap
    const timestamp = isoAt(day, startHour, minute)
    records.push(
      i % 2 === 0
        ? {
            type: 'assistant',
            message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
            timestamp,
            cwd
          }
        : {
            type: 'user',
            message: { role: 'user', content: 'keep going' },
            timestamp,
            cwd,
            isMeta: false
          }
    )
  })
  return records
}

/**
 * A fixture `~/.claude/projects`-shaped tree with sessions at known weekdays/durations/branches of
 * the current week, so the board has deterministic auto entries without touching real user data.
 */
function buildProjectsFixture(): string {
  const projectsDir = tempDir('intersect-tt-')
  const write = (folder: string, id: string, lines: object[]): void =>
    writeSession(projectsDir, folder, id, lines)

  write(
    'proj-a',
    'aaaaaaaa-1111-2222-3333-444444444444',
    session(
      'Lock owner on the card',
      MONDAY,
      9,
      MONDAY_LONG_GAPS,
      'feature/proj-611-lock-owner'
    )
  )
  write(
    'proj-a',
    'dddddddd-1111-2222-3333-444444444444',
    session('Rail spacing pass', MONDAY, 14, MONDAY_SHORT_GAPS, 'feature/proj-650-rail-spacing')
  )
  write(
    'proj-a',
    'bbbbbbbb-5555-6666-7777-888888888888',
    session('Board scaffolding', TUESDAY, 13, TUESDAY_IDLE_GAPS, 'feature/time-tracking')
  )
  write(
    'proj-b',
    'cccccccc-9999-aaaa-bbbb-cccccccccccc',
    session('Weekend experiment', SATURDAY, 10, [9, 9], 'feature/proj-999-weekend')
  )

  return projectsDir
}

/**
 * A fixture week spread over `issues` distinct issue keys, one Monday session each. The summary
 * panel is height-capped, so only a rollup with more buckets than fit can show whether the column
 * scrolls inside the panel or draws its surplus rows over the board below.
 */
function buildManyIssuesFixture(issues: number): string {
  const projectsDir = tempDir('intersect-tt-wide-')
  for (let i = 0; i < issues; i++) {
    const key = 600 + i
    writeSession(
      projectsDir,
      'proj-a',
      `eeeeeeee-0000-0000-0000-${String(i).padStart(12, '0')}`,
      session(`Work item ${key}`, MONDAY, 8, [5], `feature/proj-${key}-work`)
    )
  }
  return projectsDir
}

/** Boot the app against the fixture tree; the harness default would show an empty projects dir. */
async function launchWithFixture(
  profileDir: string,
  projectsDir: string
): Promise<{ app: ElectronApplication; win: Page }> {
  return launch(profileDir, { env: { INTERSECT_CLAUDE_PROJECTS_DIR: projectsDir } })
}

async function openTimeTracking(win: Page): Promise<void> {
  await openRailSection(win, 'Time Tracking', '.ix-tt__board')
}

const dayColumn = (win: Page, day: string): Locator => win.locator(`.ix-tt__day[data-day="${day}"]`)

const entryLine = (win: Page): Locator => win.getByLabel('New entry')

/** Log one line to a day: its plus aims the entry line there, and Enter saves. */
async function logEntry(win: Page, day: string, line: string): Promise<void> {
  await dayColumn(win, day).getByRole('button', { name: 'Add entry' }).click()
  await expect(entryLine(win)).toBeFocused()
  await win.keyboard.type(line)
  await win.keyboard.press('Enter')
}

/** Pin the window, and fail loudly when the screen clamps it. */
async function pinSize(app: ElectronApplication, win: Page, width: number, height: number): Promise<void> {
  const size = await app.evaluate(({ BrowserWindow }, [w, h]) => {
    const window = BrowserWindow.getAllWindows()[0]
    window.setSize(w, h)
    return { outer: window.getSize(), content: window.getContentSize() }
  }, [width, height])
  expect(size.outer).toEqual([width, height])
  await expect.poll(() => win.evaluate(() => [innerWidth, innerHeight])).toEqual(size.content)
}

// The timer is mounted on several surfaces at once (the section topbar, the Dashboard zone, and
// the app shell while one runs), so every locator here names the surface it means.
const topbarTimer = (win: Page): Locator => win.locator('.ix-tt__topbar .ix-timer__action')
const topbarElapsed = (win: Page): Locator => win.locator('.ix-tt__topbar .ix-timer__elapsed')
const shellTimer = (win: Page): Locator => win.locator('.ix-sidebar__timer')
const topbarLabel = (win: Page): Locator => win.locator('.ix-tt__topbar .ix-timer__label')

/** A day's nth card, needed wherever a column holds more than one. */
const cardAt = (column: Locator, index: number): Locator =>
  column.locator('.ix-tt-card').nth(index)

// Today's column only exists when the suite runs on a weekday; a weekend run shows the current week
// without a highlighted column.
const RUNS_ON_WEEKDAY = ![0, 6].includes(new Date().getDay())

test('the rail lists every section and the board shows the week with auto cards in their days', async () => {
  const { win } = await launchWithFixture(userDataDir(), buildProjectsFixture())

  await expect(win.locator('.ix-rail__label')).toHaveText([...RAIL_LABELS])

  await openTimeTracking(win)

  // Five weekday columns Monday through Friday, today's highlighted.
  await expect(win.locator('.ix-tt__day')).toHaveCount(5)
  await expect(win.locator('.ix-tt__day-name')).toHaveText([
    /Monday/,
    /Tuesday/,
    /Wednesday/,
    /Thursday/,
    /Friday/
  ])
  if (RUNS_ON_WEEKDAY) {
    await expect(win.locator('.ix-tt__day--today')).toHaveCount(1)
    await expect(win.locator('.ix-tt__day--today')).toHaveAttribute('aria-current', 'date')
    await expect(win.locator('.ix-tt__day--today')).toHaveAttribute('data-day', dayKey(new Date()))
    // Today is marked on screen as well: its header alone carries a line that is not transparent.
    const lines = await win.locator('.ix-tt__day-head').evaluateAll((heads) =>
      heads.map((head) => getComputedStyle(head).borderTopColor))
    const marked = lines.filter((color) => color !== 'rgba(0, 0, 0, 0)')
    expect(marked).toHaveLength(1)
  }

  // Monday's two session cards, chronological: derived issue key, title and summed active time.
  const monday = dayColumn(win, MONDAY)
  await expect(monday.locator('.ix-tt-card')).toHaveCount(2)
  await expect(cardAt(monday, 0).locator('.ix-tt-card__key')).toHaveValue('PROJ-611')
  await expect(cardAt(monday, 0).locator('.ix-tt-card__title')).toHaveValue('Lock owner on the card')
  await expect(cardAt(monday, 0).locator('.ix-tt-card__dur')).toHaveValue('1h 3m')
  await expect(cardAt(monday, 1).locator('.ix-tt-card__key')).toHaveValue('PROJ-650')
  await expect(cardAt(monday, 1).locator('.ix-tt-card__title')).toHaveValue('Rail spacing pass')
  await expect(cardAt(monday, 1).locator('.ix-tt-card__dur')).toHaveValue('12m')

  // The day total is the sum of both cards, so it matches neither on its own.
  await expect(monday.locator('.ix-tt__day-total')).toHaveText('1h 15m')

  // The Tuesday session has no key in its branch: empty editable key showing "no issue". Its single
  // hour-long gap is idle time, so the ten-minute cap is what the card reports.
  const tuesday = dayColumn(win, TUESDAY)
  await expect(tuesday.locator('.ix-tt-card__key')).toHaveValue('')
  await expect(tuesday.locator('.ix-tt-card__key')).toHaveAttribute('placeholder', 'no issue')
  await expect(tuesday.locator('.ix-tt-card__dur')).toHaveValue('10m')
  await expect(tuesday.locator('.ix-tt__day-total')).toHaveText('10m')

  // The Saturday session is excluded entirely: three cards on the whole board, weekend not counted.
  await expect(win.locator('.ix-tt-card')).toHaveCount(3)
  await expect(win.locator('.ix-tt__total')).toHaveText('1h 25m total')
})

test('a card resumes in its workspace, reuses its open tab, and hides Resume after transcript deletion', async () => {
  const profileDir = userDataDir()
  const initialDir = tempDir('tt-initial-')
  const sessionDir = tempDir('tt-session-')
  const projectsDir = tempDir('tt-resume-')
  const id = 'ffffffff-1111-2222-3333-444444444444'
  const title = `<pasted_content id="x">Fix the card resume. ${'long prompt '.repeat(300)}</pasted_content id="x">`
  writeSession(projectsDir, 'session', id, session(title, MONDAY, 9, [5], 'feature/proj-611', sessionDir))
  const { app, win } = await launch(profileDir, {
    openOther: true,
    env: { INTERSECT_CLAUDE_PROJECTS_DIR: projectsDir }
  })
  await stubQuitConfirm(app)
  await addWorkspace(win, app, initialDir)
  await win.locator('.ix-iconbtn[title="New terminal"]').click()
  await win.locator('.ix-preset', { hasText: 'Claude Code' }).click()
  await expect(win.locator('.ix-tab')).toHaveCount(1)

  await pinSize(app, win, 940, 600)

  await openTimeTracking(win)
  const card = dayColumn(win, MONDAY).locator('.ix-tt-card')
  await expect(card.locator('.ix-tt-card__title')).toHaveValue('Fix the card resume.')
  await expect(card.locator('.ix-tt-card__key')).toHaveValue('PROJ-611')
  await expect(card.locator('.ix-tt-card__dur')).toHaveValue('5m')
  expect(await card.locator('.ix-tt-card__title').evaluate(el => el.getBoundingClientRect().height))
    .toBeLessThan(30)
  await expect(card.locator('.ix-tt-card__metadata')).toHaveCount(0)
  await expect(card.locator('[title="Automatic from Claude Code"]')).toHaveCount(0)
  expect(await card.evaluate(el => el.outerHTML)).not.toContain(sessionDir)

  await win.mouse.move(0, 0)
  await card.locator('.ix-tt-card__key').focus()
  await expect.poll(() => card.locator('.ix-tt-card__actions').evaluate(el =>
    getComputedStyle(el).opacity)).toBe('1')
  // The fields first, then the actions: every one of them is reachable without the mouse.
  for (const label of ['Time spent', 'Select', 'Resume', 'More', 'Delete']) {
    await win.keyboard.press('Tab')
    await expect(card.getByLabel(label, { exact: true })).toBeFocused()
  }
  await card.locator('.ix-tt-card__title').fill('Edited card description')
  await card.getByRole('button', { name: 'Resume' }).click()
  await expect(win.locator('.ix-ws--active .ix-ws__name')).toHaveText(basename(sessionDir))
  await expect(win.locator('.ix-tab')).toHaveCount(1)
  await expect(win.locator('.ix-tab__title')).toHaveText('Edited card description')

  await win.locator('.ix-ws', { hasText: basename(initialDir) }).click()
  await expect(win.locator('.ix-tab')).toHaveCount(1)
  await openTimeTracking(win)
  await card.hover()
  await card.getByRole('button', { name: 'Resume' }).click()
  await expect(win.locator('.ix-ws--active .ix-ws__name')).toHaveText(basename(sessionDir))
  await expect(win.locator('.ix-tab')).toHaveCount(1)
  await expect(win.locator('.ix-tab__title')).toHaveText('Edited card description')

  unlinkSync(join(projectsDir, 'session', `${id}.jsonl`))
  await openTimeTracking(win)
  await win.locator('.ix-sidebar__section').getByRole('button', { name: 'Refresh' }).click()
  await expect(card.locator('.ix-tt-card__title')).toHaveValue('Edited card description')
  await expect(card.getByRole('button', { name: 'Resume' })).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'Delete' })).toHaveCount(1)
})

test('manual add, inline edits and delete update the cards and totals', async () => {
  const { win } = await launchWithFixture(userDataDir(), buildProjectsFixture())
  await openTimeTracking(win)
  await expect(win.locator('.ix-tt-card')).toHaveCount(3)

  // Add a manual entry without an issue key on Wednesday: 85m + 30m = 1h 55m.
  const wednesday = dayColumn(win, WEDNESDAY)
  await logEntry(win, WEDNESDAY, '30m Team sync meeting')

  await expect(wednesday.locator('.ix-tt-card__title')).toHaveValue('Team sync meeting')
  await expect(wednesday.locator('.ix-tt-card [title="Resume"]')).toHaveCount(0)
  await expect(wednesday.locator('.ix-tt-card__key')).toHaveValue('')
  await expect(wednesday.locator('.ix-tt__day-total')).toHaveText('30m')
  await expect(win.locator('.ix-tt__total')).toHaveText('1h 55m total')

  // A nonsense time is rejected with an inline error and no card.
  const thursday = dayColumn(win, weekdayThisWeek(3))
  await logEntry(win, weekdayThisWeek(3), 'lots Broken')
  await expect(win.locator('.ix-tt-compose').getByRole('alert')).toHaveText('Start with a time like 45m or 1h 30m')
  await expect(entryLine(win)).toHaveValue('lots Broken')
  await win.keyboard.press('Escape')
  await expect(win.locator('.ix-tt-compose').getByRole('alert')).toHaveCount(0)
  await expect(entryLine(win)).toHaveValue('')
  await expect(thursday.locator('.ix-tt-card')).toHaveCount(0)

  // Edit the first Monday auto card's duration in place: 1h 3m becomes 2h, so Monday's total moves
  // to 2h + 12m and the week's to 2h 12m + 10m + 30m.
  const monday = dayColumn(win, MONDAY)
  const mondayFirstDur = cardAt(monday, 0).locator('.ix-tt-card__dur')
  await mondayFirstDur.fill('2h')
  await mondayFirstDur.press('Enter')
  await expect(monday.locator('.ix-tt__day-total')).toHaveText('2h 12m')
  await expect(win.locator('.ix-tt__total')).toHaveText('2h 52m total')

  // Edit the Tuesday auto card's issue key in place (it had none).
  const tuesday = dayColumn(win, TUESDAY)
  await tuesday.locator('.ix-tt-card__key').fill('proj-612')
  await tuesday.locator('.ix-tt-card__key').press('Enter')
  await expect(tuesday.locator('.ix-tt-card__key')).toHaveValue('PROJ-612')

  // An unparsable duration edit is refused in plain sight, changes no total, and Escape brings the
  // saved value back.
  await mondayFirstDur.fill('garbage')
  await mondayFirstDur.press('Enter')
  await expect(cardAt(monday, 0).getByRole('alert')).toContainText('Not saved')
  await expect(mondayFirstDur).toHaveValue('garbage')
  await expect(monday.locator('.ix-tt__day-total')).toHaveText('2h 12m')
  await mondayFirstDur.press('Escape')
  await expect(mondayFirstDur).toHaveValue('2h 0m')
  await expect(cardAt(monday, 0).getByRole('alert')).toHaveCount(0)

  // Delete the Tuesday auto card (actions appear on hover): the week loses its 10m.
  const tuesdayCard = tuesday.locator('.ix-tt-card')
  await tuesdayCard.hover()
  await tuesdayCard.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(tuesday.locator('.ix-tt-card')).toHaveCount(0)
  await expect(tuesday.locator('.ix-tt__day-total')).toHaveText('—')
  await expect(win.locator('.ix-tt__total')).toHaveText('2h 42m total')
})

test('selected cards form one durable editable group and split back into original cards', async () => {
  const profileDir = userDataDir()
  const projectsDir = buildProjectsFixture()
  const first = await launchWithFixture(profileDir, projectsDir)
  await openTimeTracking(first.win)
  const monday = dayColumn(first.win, MONDAY)
  await expect(monday.getByRole('button', { name: 'Seskupit', exact: true })).toHaveCount(0)
  await cardAt(monday, 0).click({ modifiers: ['Meta'] })
  await expect(monday.getByRole('button', { name: 'Seskupit', exact: true })).toHaveCount(0)
  await cardAt(monday, 1).click({ modifiers: ['Shift'] })
  await monday.getByRole('button', { name: 'Seskupit', exact: true }).click()
  await expect(monday.locator('.ix-tt-card')).toHaveCount(1)
  const group = monday.locator('.ix-tt-card')
  await expect(group.locator('.ix-tt-card__title')).toHaveValue(
    'Lock owner on the card; Rail spacing pass')
  await expect(group.locator('.ix-tt-card__dur')).toHaveValue('1h 15m')
  await expect(monday.locator('.ix-tt__day-total')).toHaveText('1h 15m')
  // A new group is named next, so its description already has the keyboard.
  await expect(group.locator('.ix-tt-card__title')).toBeFocused()
  await group.getByRole('button', { name: 'Zobrazit členy' }).click()
  await expect(group.locator('.ix-tt-card__member')).toHaveCount(2)
  await group.locator('.ix-tt-card__title').fill('Combined work')
  await group.locator('.ix-tt-card__title').press('Enter')
  await group.locator('.ix-tt-card__key').fill('PROJ-777')
  await group.locator('.ix-tt-card__key').press('Enter')
  await group.locator('.ix-tt-card__dur').fill('2h')
  await group.locator('.ix-tt-card__dur').press('Enter')
  await expect(group.locator('.ix-tt-card__dur')).toHaveValue('2h 0m')
  await first.app.close()

  const second = await launchWithFixture(profileDir, projectsDir)
  await openTimeTracking(second.win)
  const restoredMonday = dayColumn(second.win, MONDAY)
  const restoredGroup = restoredMonday.locator('.ix-tt-card')
  await expect(restoredGroup).toHaveCount(1)
  await expect(restoredGroup.locator('.ix-tt-card__title')).toHaveValue('Combined work')
  await expect(restoredGroup.locator('.ix-tt-card__key')).toHaveValue('PROJ-777')
  await expect(restoredGroup.locator('.ix-tt-card__dur')).toHaveValue('2h 0m')
  await restoredGroup.hover()
  await restoredGroup.getByRole('button', { name: 'Rozdělit' }).click()
  await expect(restoredMonday.locator('.ix-tt-card')).toHaveCount(2)
  await expect(cardAt(restoredMonday, 0).locator('.ix-tt-card__title'))
    .toHaveValue('Lock owner on the card')
  await expect(cardAt(restoredMonday, 1).locator('.ix-tt-card__title'))
    .toHaveValue('Rail spacing pass')
  await expect(restoredMonday.locator('.ix-tt__day-total')).toHaveText('1h 15m')
})

test('day action groups matching issue keys and leaves the unkeyed card single', async () => {
  const { win } = await launchWithFixture(userDataDir(), buildProjectsFixture())
  await openTimeTracking(win)
  const monday = dayColumn(win, MONDAY)
  const groupDay = monday.getByRole('button', { name: 'Seskupit den podle issue' })
  // Monday's two sessions are on different issues, so there is nothing to group yet.
  await expect(monday.locator('.ix-tt-card')).toHaveCount(2)
  await expect(groupDay).toHaveCount(0)
  await logEntry(win, MONDAY, '10m PROJ-611 First additional')
  await logEntry(win, MONDAY, '10m PROJ-611 Second additional')
  await logEntry(win, MONDAY, '10m PROJ-650 Other issue')
  await logEntry(win, MONDAY, '10m No issue')
  await expect(monday.locator('.ix-tt-card')).toHaveCount(6)
  await groupDay.click()
  await expect(monday.locator('.ix-tt-card')).toHaveCount(3)
  await expect(monday.getByRole('button', { name: 'Zobrazit členy' })).toHaveCount(2)
  await expect(groupDay).toHaveCount(0)
  const descriptions = await monday.locator('.ix-tt-card__title').evaluateAll(inputs =>
    inputs.map(input => (input as HTMLInputElement).value).sort())
  expect(descriptions).toEqual([
    'No issue',
    'Lock owner on the card; First additional; Second additional',
    'Rail spacing pass; Other issue'
  ].sort())
})

test('week navigation moves the range, empties the board, and Today returns', async () => {
  const { win } = await launchWithFixture(userDataDir(), buildProjectsFixture())
  await openTimeTracking(win)
  await expect(win.locator('.ix-tt-card')).toHaveCount(3)

  const currentRange = await win.locator('.ix-tt__range').textContent()

  await win.locator('.ix-iconbtn[title="Previous week"]').click()
  await expect(win.locator('.ix-tt__range')).not.toHaveText(currentRange!)
  await expect(win.locator('.ix-tt-card')).toHaveCount(0)
  await expect(win.locator('.ix-tt__total')).toHaveText('0m total')
  await expect(win.locator('.ix-tt__day--today')).toHaveCount(0)

  await win.locator('.ix-tt__topbar .ix-btn', { hasText: 'Today' }).click()
  await expect(win.locator('.ix-tt__range')).toHaveText(currentRange!)
  // Back on the current week the button has nothing left to do.
  await expect(win.locator('.ix-tt__topbar .ix-btn', { hasText: 'Today' })).toHaveCount(0)
  await expect(win.locator('.ix-tt-card')).toHaveCount(3)
  if (RUNS_ON_WEEKDAY) await expect(win.locator('.ix-tt__day--today')).toHaveCount(1)
})

test('manual entries, auto-card edits and deletions persist across a relaunch', async () => {
  const profileDir = userDataDir()
  const projectsDir = buildProjectsFixture()

  const first = await launchWithFixture(profileDir, projectsDir)
  await openTimeTracking(first.win)
  await expect(first.win.locator('.ix-tt-card')).toHaveCount(3)

  const wednesday = dayColumn(first.win, WEDNESDAY)
  await logEntry(first.win, WEDNESDAY, '1h PROJ-700 1:1 with Marek')
  await expect(wednesday.locator('.ix-tt-card')).toHaveCount(1)

  // 3h + 12m Monday, 10m Tuesday, 1h Wednesday = 4h 22m.
  const monday = dayColumn(first.win, MONDAY)
  const mondayFirstDur = cardAt(monday, 0).locator('.ix-tt-card__dur')
  await mondayFirstDur.fill('3h')
  await mondayFirstDur.press('Enter')
  await expect(first.win.locator('.ix-tt__total')).toHaveText('4h 22m total')

  const tuesdayCard = dayColumn(first.win, TUESDAY).locator('.ix-tt-card')
  await tuesdayCard.hover()
  await tuesdayCard.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(first.win.locator('.ix-tt__total')).toHaveText('4h 12m total')
  await first.app.close()

  // Same profile and projects dir: the manual card, the edited duration and the deletion survive.
  const second = await launchWithFixture(profileDir, projectsDir)
  await openTimeTracking(second.win)
  await expect(dayColumn(second.win, WEDNESDAY).locator('.ix-tt-card__title')).toHaveValue(
    '1:1 with Marek'
  )
  await expect(dayColumn(second.win, WEDNESDAY).locator('.ix-tt-card__key')).toHaveValue(
    'PROJ-700'
  )
  await expect(
    cardAt(dayColumn(second.win, MONDAY), 0).locator('.ix-tt-card__dur')
  ).toHaveValue('3h 0m')
  await expect(cardAt(dayColumn(second.win, MONDAY), 1).locator('.ix-tt-card__dur')).toHaveValue(
    '12m'
  )
  await expect(dayColumn(second.win, TUESDAY).locator('.ix-tt-card')).toHaveCount(0)
  await expect(second.win.locator('.ix-tt__total')).toHaveText('4h 12m total')
})

test('the work timer keeps running across a relaunch and logs an entry on stop', async () => {
  // One profile, two launches, no session fixture: the only card the board can end up with is the
  // one the timer wrote. The harness gives each launch its own empty projects dir by default.
  const profileDir = userDataDir()

  const first = await launch(profileDir)
  await openTimeTracking(first.win)

  // Nothing has been started, so the control offers exactly one action, and the shell carries no
  // chip at all.
  await expect(topbarTimer(first.win)).toHaveAccessibleName('Start')
  await expect(shellTimer(first.win)).toHaveCount(0)
  await topbarTimer(first.win).click()
  await expect(topbarTimer(first.win)).toHaveAccessibleName('Stop')
  await expect(topbarElapsed(first.win)).toBeVisible()

  // The clock started on the click, and naming the span is the next keystroke: the field is already
  // focused, so the label can be typed without reaching for it.
  await expect(topbarLabel(first.win)).toBeFocused()
  await first.win.keyboard.type('PROJ-700 Code review')
  await first.win.keyboard.press('Enter')
  await first.app.close()

  // The timer is durable state, not renderer state: it is still running after a full restart.
  const second = await launch(profileDir)
  await openTimeTracking(second.win)
  await expect(topbarTimer(second.win)).toHaveAccessibleName('Stop')

  // A start-then-stop under a second is treated as a misclick and discarded, and a relaunch takes
  // well under that, so the span has to be given time to cross the floor deliberately. Waiting on
  // the ticking figure to reach two seconds is the wait itself: it measures elapsed time from the
  // durable start, so past this point the stop below is guaranteed to reach the logging path.
  await expect(topbarElapsed(second.win)).toHaveText(
    /^(0:0[2-9]|0:[1-5]\d|[1-9]\d*:\d\d(:\d\d)?)$/
  )

  // The label is part of that durable state, not a draft the renderer was holding.
  await expect(topbarLabel(second.win)).toHaveValue('PROJ-700 Code review')

  // The shell chip is the whole point of a running timer being visible outside its own section, and
  // it stays out of the section that has the same timer in its header. Its line reads the issue key
  // the same way, so the key can be changed from there as well.
  await expect(shellTimer(second.win)).toHaveCount(0)
  await openRailSection(second.win, 'Dashboard', '.ix-dash')
  await expect(shellTimer(second.win).locator('.ix-timer__action')).toHaveText('Stop')
  const shellLabel = shellTimer(second.win).locator('.ix-timer__label')
  await expect(shellLabel).toHaveValue('PROJ-700 Code review')
  await shellLabel.fill('proj-701 Code review')
  await shellLabel.press('Enter')
  await openTimeTracking(second.win)
  await expect(topbarLabel(second.win)).toHaveValue('PROJ-701 Code review')
  await expect(shellTimer(second.win)).toHaveCount(0)

  await topbarTimer(second.win).click()
  await expect(topbarTimer(second.win)).toHaveAccessibleName('Start')
  await expect(shellTimer(second.win)).toHaveCount(0)

  // Stopping logged the span as an ordinary card on today's column, editable like any other, and
  // under the name the span was given while it ran rather than the neutral fallback. The board only
  // has weekday columns, so a weekend run has nowhere to show it.
  if (RUNS_ON_WEEKDAY) {
    const today = dayColumn(second.win, dayKey(new Date()))
    await expect(today.locator('.ix-tt-card')).toHaveCount(1)
    await expect(today.locator('.ix-tt-card__title')).toHaveValue('Code review')
    await expect(today.locator('.ix-tt-card__key')).toHaveValue('PROJ-701')
  }
})

test('the weekly summary rolls the board up two ways and copies the week for a timesheet', async () => {
  const { app, win } = await launchWithFixture(userDataDir(), buildProjectsFixture())
  await openTimeTracking(win)

  // Collapsed at first so the board keeps its full height, with the export reachable either way.
  const summary = win.locator('.ix-tt-summary')
  await expect(summary).toHaveCount(0)
  const toggle = win.getByRole('button', { name: 'Summary' })
  await expect(toggle).toHaveAttribute('title', 'Summary: 2 issues · 0 projects')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')

  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')

  // A short week sits at its own content height: the panel's cap bounds it rather than padding it
  // out to a fixed block of empty space above the board.
  expect(
    await summary.locator('.ix-tt-summary__body').evaluate((el) => el.getBoundingClientRect().height)
  ).toBeLessThan(240)

  // Per issue: the same figures the cards carry, heaviest first, with the unattributed Tuesday
  // session in its own named bucket rather than dropped.
  const byIssue = summary.locator('[data-rollup="By issue"]')
  await expect(byIssue.locator('.ix-tt-summary__label')).toHaveText([
    'PROJ-611',
    'PROJ-650',
    'No issue'
  ])
  await expect(byIssue.locator('.ix-tt-summary__total')).toHaveText(['1h 3m', '12m', '10m'])

  // No project is bound in this profile, so every card is unclaimed and the single bucket has to
  // equal the weekly grand total in the topbar. That agreement is the panel's own self-check.
  const byProject = summary.locator('[data-rollup="By project"]')
  await expect(byProject.locator('.ix-tt-summary__label')).toHaveText(['Other'])
  await expect(byProject.locator('.ix-tt-summary__total')).toHaveText(['1h 25m'])
  await expect(win.locator('.ix-tt__total')).toHaveText('1h 25m total')

  // Copying writes the real system clipboard, so whatever the developer had in it is put back
  // afterwards. Durations are decimal hours here: a timesheet column has to add up.
  const before = await app.evaluate(({ clipboard }) => clipboard.readText())
  await win.locator('.ix-tt').getByRole('button', { name: 'Copy CSV' }).click()
  await expect
    .poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
    .toBe(
      [
        'Date,Issue,Description,Duration',
        `${MONDAY},PROJ-611,Lock owner on the card,1.05`,
        `${MONDAY},PROJ-650,Rail spacing pass,0.20`,
        `${TUESDAY},,Board scaffolding,0.17`
      ].join('\n')
    )
  await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), before)
})

test('a rollup taller than the summary panel scrolls inside it instead of spilling over the board', async () => {
  // Fourteen buckets is an ordinary week for anyone splitting their time across a sprint, and it
  // is comfortably more than the capped panel can show at once.
  const ISSUES = 14
  const { win } = await launchWithFixture(userDataDir(), buildManyIssuesFixture(ISSUES))
  await openTimeTracking(win)
  await win.locator('.ix-tt-summary__toggle').click()

  const byIssue = win.locator('[data-rollup="By issue"]')
  await expect(byIssue.locator('.ix-tt-summary__row')).toHaveCount(ISSUES)

  const layout = await win.evaluate(() => {
    const group = document.querySelector('[data-rollup="By issue"]') as HTMLElement
    const body = document.querySelector('.ix-tt-summary__body') as HTMLElement
    const board = document.querySelector('.ix-tt__board') as HTMLElement
    group.scrollTop = 99_999
    return {
      overflows: group.scrollHeight > group.clientHeight,
      scrolledTo: group.scrollTop,
      groupBottom: group.getBoundingClientRect().bottom,
      bodyBottom: body.getBoundingClientRect().bottom,
      boardTop: board.getBoundingClientRect().top,
      lastRowBottom: [...group.querySelectorAll('.ix-tt-summary__row')]
        .at(-1)!
        .getBoundingClientRect().bottom
    }
  })

  // The column is a real scroller: shorter than its own content, and it moves when scrolled.
  expect(layout.overflows).toBe(true)
  expect(layout.scrolledTo).toBeGreaterThan(0)

  // It stays inside the panel, so no row is ever drawn where the weekday board will cover it, and
  // scrolling to the end really does bring the last bucket into the panel.
  expect(layout.groupBottom).toBeLessThanOrEqual(layout.bodyBottom + 1)
  expect(layout.groupBottom).toBeLessThanOrEqual(layout.boardTop + 1)
  expect(layout.lastRowBottom).toBeLessThanOrEqual(layout.groupBottom + 1)
})

test('a day of entries is logged and corrected without the mouse', async () => {
  const { win } = await launchWithFixture(userDataDir(), buildProjectsFixture())
  await openTimeTracking(win)
  await expect(win.locator('.ix-tt-card')).toHaveCount(3)

  // The line is ready as soon as the section opens. Down and Up pick the day, so the run starts
  // from Monday whatever weekday the suite runs on.
  await expect(entryLine(win)).toBeFocused()
  const day = win.getByLabel('Day', { exact: true })
  const sinceMonday = Math.min((new Date().getDay() + 6) % 7, 5)
  for (let i = 0; i < sinceMonday; i++) await win.keyboard.press('ArrowUp')
  await expect(day).toHaveValue(MONDAY)

  // One more goes on to last Friday, and the board with it: the usual gap on a Monday morning.
  await win.keyboard.press('ArrowUp')
  await expect(day).toHaveValue(weekdayThisWeek(-3))
  await expect(dayColumn(win, weekdayThisWeek(-3))).toBeVisible()
  await win.keyboard.press('ArrowDown')
  await expect(day).toHaveValue(MONDAY)
  await expect(dayColumn(win, MONDAY).locator('.ix-tt-card')).toHaveCount(2)
  await win.keyboard.press('ArrowDown')
  await win.keyboard.press('ArrowDown')
  await expect(day).toHaveValue(WEDNESDAY)

  // Two entries in a row: Enter saves and keeps the line, the focus and the day.
  const wednesday = dayColumn(win, WEDNESDAY)
  await win.keyboard.type('45m ABC-123 code review')
  await win.keyboard.press('Enter')
  await win.keyboard.type('30m team planning')
  await win.keyboard.press('Enter')
  await expect(wednesday.locator('.ix-tt-card')).toHaveCount(2)
  await expect(wednesday.locator('.ix-tt__day-total')).toHaveText('1h 15m')
  await expect(cardAt(wednesday, 0).locator('.ix-tt-card__key')).toHaveValue('ABC-123')
  await expect(entryLine(win)).toBeFocused()
  await expect(entryLine(win)).toHaveValue('')

  // Escape leaves the empty line for the day's first card. Enter there opens the description with
  // all of it selected, so typing replaces it, and Enter saves and returns to the card.
  await win.keyboard.press('Escape')
  await expect(cardAt(wednesday, 0)).toBeFocused()
  await win.keyboard.press('Enter')
  await win.keyboard.type('Review of the export')
  await win.keyboard.press('Enter')
  await expect(cardAt(wednesday, 0)).toBeFocused()
  await expect(cardAt(wednesday, 0).locator('.ix-tt-card__title')).toHaveValue('Review of the export')

  // Both cards selected and grouped by key press, and the group's name is the next thing typed.
  await win.keyboard.press('Space')
  await win.keyboard.press('ArrowDown')
  await win.keyboard.press('Space')
  await expect(wednesday.getByRole('checkbox', { checked: true })).toHaveCount(2)
  await win.keyboard.press('g')
  await expect(wednesday.locator('.ix-tt-card')).toHaveCount(1)
  await expect(wednesday.locator('.ix-tt-card__title')).toBeFocused()
  await win.keyboard.type('Reviews and planning')
  await win.keyboard.press('Enter')
  await expect(wednesday.locator('.ix-tt-card__title')).toHaveValue('Reviews and planning')

  // N comes back to the line from anywhere on the board.
  await win.keyboard.press('n')
  await expect(entryLine(win)).toBeFocused()
  await expect(entryLine(win)).toHaveValue('')

  // A card is deleted from the keyboard as well, and the next key still has somewhere to go.
  await cardAt(dayColumn(win, MONDAY), 0).focus()
  await win.keyboard.press('Meta+Backspace')
  await expect(dayColumn(win, MONDAY).locator('.ix-tt-card')).toHaveCount(1)
  await expect(cardAt(dayColumn(win, MONDAY), 0)).toBeFocused()
})

test('a deleted card comes back as it was, from its note and with Cmd+Z', async () => {
  const { app, win } = await launchWithFixture(userDataDir(), buildProjectsFixture())
  await pinSize(app, win, 940, 600)
  await openTimeTracking(win)
  const monday = dayColumn(win, MONDAY)
  await expect(monday.locator('.ix-tt-card')).toHaveCount(2)
  const card = cardAt(monday, 0)
  await card.locator('.ix-tt-card__title').fill('Lock owner, reviewed')
  await card.locator('.ix-tt-card__title').press('Enter')
  const boardBox = await win.locator('.ix-tt__board').boundingBox()

  await card.hover()
  await card.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(monday.locator('.ix-tt-card')).toHaveCount(1)
  const note = win.locator('.ix-tt-deleted__note')
  await expect(note).toHaveText('DeletedUndo')
  await expect(note).toBeInViewport({ ratio: 1 })
  // The note floats, so no card jumps while the owner reads it.
  expect(await win.locator('.ix-tt__board').boundingBox()).toEqual(boardBox)
  await note.getByRole('button', { name: 'Undo' }).click()
  await expect(monday.locator('.ix-tt-card')).toHaveCount(2)
  await expect(card.locator('.ix-tt-card__title')).toHaveValue('Lock owner, reviewed')
  await expect(card.locator('.ix-tt-card__key')).toHaveValue('PROJ-611')
  await expect(card.locator('.ix-tt-card__dur')).toHaveValue('1h 3m')
  await expect(note).toHaveCount(0)

  // Two deletes from the keyboard come back in turn, the last one first.
  await card.focus()
  await win.keyboard.press('Meta+Backspace')
  await expect(monday.locator('.ix-tt-card')).toHaveCount(1)
  await win.keyboard.press('Meta+Backspace')
  await expect(monday.locator('.ix-tt-card')).toHaveCount(0)
  await win.keyboard.press('Meta+z')
  await expect(monday.locator('.ix-tt-card__title')).toHaveValue('Rail spacing pass')
  await win.keyboard.press('Meta+z')
  await expect(monday.locator('.ix-tt-card')).toHaveCount(2)
  await expect(monday.locator('.ix-tt__day-total')).toHaveText('1h 15m')
  await expect(card).toBeFocused()
})

test('a card moves to another day, also over the weekend, and stays there', async () => {
  const profileDir = userDataDir()
  const projectsDir = buildProjectsFixture()
  const first = await launchWithFixture(profileDir, projectsDir)
  await openTimeTracking(first.win)
  const { win } = first
  const FRIDAY = weekdayThisWeek(4)
  const NEXT_MONDAY = weekdayThisWeek(7)

  // From the keyboard: past Friday comes Monday, and the board and the focus go along.
  await logEntry(win, FRIDAY, '30m PROJ-900 Release notes')
  await expect(dayColumn(win, FRIDAY).locator('.ix-tt-card')).toHaveCount(1)
  await cardAt(dayColumn(win, FRIDAY), 0).focus()
  await win.keyboard.press('Alt+ArrowRight')
  const moved = cardAt(dayColumn(win, NEXT_MONDAY), 0)
  await expect(moved.locator('.ix-tt-card__title')).toHaveValue('Release notes')
  await expect(moved).toBeFocused()
  await win.keyboard.press('Alt+ArrowLeft')
  await expect(cardAt(dayColumn(win, FRIDAY), 0)).toBeFocused()

  // From the actions of a measured card: it keeps its time and its key on the new day.
  const monday = dayColumn(win, MONDAY)
  const tuesday = dayColumn(win, TUESDAY)
  await cardAt(monday, 1).hover()
  await cardAt(monday, 1).getByRole('button', { name: 'More' }).click()
  await win.getByRole('menuitem', { name: /^Move to Tue/ }).click()
  await expect(monday.locator('.ix-tt-card')).toHaveCount(1)
  await expect(tuesday.locator('.ix-tt-card')).toHaveCount(2)
  await expect(tuesday.locator('.ix-tt__day-total')).toHaveText('22m')
  await first.app.close()

  const second = await launchWithFixture(profileDir, projectsDir)
  await openTimeTracking(second.win)
  const stored = dayColumn(second.win, TUESDAY).locator('.ix-tt-card')
  await expect(stored).toHaveCount(2)
  const titles = await stored.locator('.ix-tt-card__title').evaluateAll((inputs) =>
    inputs.map((input) => (input as HTMLInputElement).value).sort())
  expect(titles).toEqual(['Board scaffolding', 'Rail spacing pass'])
  await expect(dayColumn(second.win, MONDAY).locator('.ix-tt-card')).toHaveCount(1)
})

test('a group over two issues is reported under both, with a time typed as decimal hours', async () => {
  const { app, win } = await launchWithFixture(userDataDir(), buildProjectsFixture())
  await openTimeTracking(win)
  const monday = dayColumn(win, MONDAY)
  await cardAt(monday, 0).focus()
  await win.keyboard.press('Space')
  await win.keyboard.press('ArrowDown')
  await win.keyboard.press('Space')
  await win.keyboard.press('g')
  await expect(monday.locator('.ix-tt-card')).toHaveCount(1)
  const time = monday.locator('.ix-tt-card__dur')
  await time.fill('2,5h')
  await time.press('Enter')
  await expect(time).toHaveValue('2h 30m')

  // 63 and 12 measured minutes share the 150 typed ones: 126 and 24.
  const issues = win.locator('.ix-tt-issues').getByRole('listitem')
  await expect(issues).toHaveText(['PROJ-6112h 6m', 'PROJ-65024m', 'No issue10m'])
  const before = await app.evaluate(({ clipboard }) => clipboard.readText())
  await win.locator('.ix-tt').getByRole('button', { name: 'Copy CSV' }).click()
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe([
    'Date,Issue,Description,Duration',
    `${MONDAY},PROJ-611,Lock owner on the card,2.10`,
    `${MONDAY},PROJ-650,Rail spacing pass,0.40`,
    `${TUESDAY},,Board scaffolding,0.17`
  ].join('\n'))
  await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), before)
})

test('a double click or a held key acts once, on the thing it was aimed at', async () => {
  const { win } = await launchWithFixture(userDataDir(), buildManyIssuesFixture(4))
  await openTimeTracking(win)
  const monday = dayColumn(win, MONDAY)
  await expect(monday.locator('.ix-tt-card')).toHaveCount(4)

  // The next card moves under the pointer between the two clicks.
  const first = cardAt(monday, 0)
  await first.hover()
  await first.getByRole('button', { name: 'Delete', exact: true }).dblclick({ delay: 40 })
  await expect(monday.locator('.ix-tt-card')).toHaveCount(3)

  // Start takes the place of Stop in the same way.
  await win.locator('.ix-tt .ix-timer__action').click()
  await win.locator('.ix-tt').getByRole('button', { name: 'Stop' }).dblclick({ delay: 40 })
  await expect(win.locator('.ix-tt .ix-timer--idle')).toBeEnabled()
  await expect(win.locator('.ix-tt .ix-timer--running')).toHaveCount(0)

  // G moves the keyboard into the new group's name while it is still held down.
  await cardAt(monday, 0).focus()
  await win.keyboard.press('Space')
  await win.keyboard.press('ArrowDown')
  await win.keyboard.press('Space')
  await win.keyboard.down('g')
  const group = monday.locator('.ix-tt-card').filter({ has: win.getByRole('button', { name: 'Rozdělit' }) })
  const name = group.locator('.ix-tt-card__title')
  await expect(name).toBeFocused()
  const suggested = await name.inputValue()
  await win.keyboard.down('g')
  await win.keyboard.down('g')
  await win.keyboard.up('g')
  await expect(name).toHaveValue(suggested)
  await expect(monday.locator('.ix-tt-card')).toHaveCount(2)
})

test('the header keeps every control beside the widest sidebar', async () => {
  const { app, win } = await launchWithFixture(userDataDir(), buildManyIssuesFixture(4))
  await pinSize(app, win, 940, 600)
  await openTimeTracking(win)
  const handle = (await win.locator('.ix-sidebar').boundingBox())!
  await win.mouse.move(handle.x + handle.width, 300)
  await win.mouse.down()
  await win.mouse.move(900, 300, { steps: 8 })
  await win.mouse.up()
  expect((await win.locator('.ix-sidebar').boundingBox())!.width).toBeGreaterThan(handle.width + 200)

  // Another week adds the Today button, and a running timer the longest control of all.
  await win.getByRole('button', { name: 'Previous week' }).click()
  await win.locator('.ix-tt .ix-timer__action').click()
  await expect(win.locator('.ix-tt .ix-timer--running')).toBeVisible()
  const cut = await win.locator('.ix-tt').evaluate((module) => {
    const box = module.getBoundingClientRect()
    const controls = [...module.querySelectorAll<HTMLElement>('.ix-tt__topbar :is(button, input, select)')]
    const outside = controls.filter((control) => control.getBoundingClientRect().right > box.right)
    return outside.map((control) => control.getAttribute('aria-label') ?? control.textContent)
  })
  expect(cut).toEqual([])
  expect((await entryLine(win).boundingBox())!.width).toBeGreaterThan(120)
})

test('every day can be reached and read in the smallest window', async () => {
  const { app, win } = await launchWithFixture(userDataDir(), buildManyIssuesFixture(14))
  await pinSize(app, win, 940, 600)
  await openTimeTracking(win)
  await expect(dayColumn(win, MONDAY).locator('.ix-tt-card')).toHaveCount(14)
  await logEntry(win, weekdayThisWeek(4), '11h 45m PLATFORM-12345 A long Friday description that cannot fit')

  const friday = dayColumn(win, weekdayThisWeek(4))
  await expect(friday.locator('.ix-tt-card')).toHaveCount(1)
  const board = await win.locator('.ix-tt__board').evaluate((el) => ({
    sideways: el.scrollWidth - el.clientWidth,
    down: el.scrollHeight - el.clientHeight,
    days: [...el.querySelectorAll('.ix-tt__day')].map((day) => {
      const box = day.getBoundingClientRect()
      return box.left >= 0 && box.right <= innerWidth
    })
  }))
  expect(board.sideways).toBe(0)
  expect(board.down).toBeGreaterThan(0)
  expect(board.days).toEqual([true, true, true, true, true])

  // The figures are never cut: the issue and the time wrap to two lines before either is clipped.
  // A pixel of slack, because both widths are rounded to whole ones.
  const cut = await win.locator('.ix-tt-card__key, .ix-tt-card__dur').evaluateAll((fields) =>
    fields
      .filter((field) => field.scrollWidth > field.clientWidth + 1)
      .map((field) => `${(field as HTMLInputElement).value} ${field.scrollWidth}/${field.clientWidth}`))
  expect(cut).toEqual([])

  // Walking back up the longest day, no field or button ever takes the focus under the pinned header.
  const hidden = await win.locator('.ix-tt__board').evaluate((el) => {
    const stops = [...el.querySelectorAll<HTMLElement>('.ix-tt__day-body input, .ix-tt__day-body button')]
    const covered: string[] = []
    for (const stop of stops.reverse()) {
      stop.focus()
      const header = stop.closest('.ix-tt__day')!.querySelector('.ix-tt__day-head')!
      const gap = stop.getBoundingClientRect().top - header.getBoundingClientRect().bottom
      if (gap < 0) covered.push(`${stop.getAttribute('aria-label')} ${gap}`)
    }
    return covered
  })
  expect(hidden).toEqual([])

  // A description too long for its field opens at its beginning, where it says what it is.
  await cardAt(friday, 0).focus()
  await win.keyboard.press('Enter')
  const title = cardAt(friday, 0).locator('.ix-tt-card__title')
  await expect(title).toBeFocused()
  const view = await title.evaluate((el) => ({ from: el.scrollLeft, over: el.scrollWidth - el.clientWidth }))
  expect(view.over).toBeGreaterThan(0)
  expect(view.from).toBe(0)
  await win.keyboard.press('Escape')

  // The day names and totals stay on screen while the longest day is read to its end.
  await win.locator('.ix-tt__board').evaluate((el) => el.scrollTo(0, el.scrollHeight))
  await expect(cardAt(dayColumn(win, MONDAY), 13)).toBeInViewport()
  await expect(dayColumn(win, MONDAY).locator('.ix-tt__day-total')).toBeInViewport({ ratio: 1 })

  // A week of many issues scrolls inside its own list, so the sidebar below it stays usable.
  const issues = win.locator('.ix-tt-issues')
  await expect(issues.getByRole('listitem')).toHaveCount(15)
  expect(await issues.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  await win.locator('.ix-sidebar').getByRole('button', { name: 'Settings' }).click()
  await expect(win.locator('.ix-settings')).toBeVisible()
})
