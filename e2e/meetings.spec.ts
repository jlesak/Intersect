import type { Locator, Page } from '@playwright/test'
import { addDays, dayKeyOf, weekStartOf } from '../src/common/week'
import { expect, launch, openRailSection, stubOpenExternal, test, userDataDir } from './harness'

const weekday = ![0, 6].includes(new Date().getDay())
const env = { INTERSECT_E2E_MEETINGS: '1' }

/** Earlier days of the week have suggestions of their own, so every locator here names its day. */
const today = (win: Page): Locator => win.locator('.ix-tt__day--today')
const suggestion = (win: Page, id: 'plan' | 'review' | 'sync'): Locator =>
  win.locator(`[data-proposal-id="synthetic-${id}-${dayKeyOf(Date.now())}"]`)

test('one shared calendar fetch shows Dashboard meetings and durable time proposals', async () => {
  test.skip(!weekday, 'The Time Tracking board has Monday–Friday columns')
  const { app, win, errors } = await launch(userDataDir(), { env })
  const opened = await stubOpenExternal(app)
  await expect(win.locator('.ix-dash-meetings__row')).toHaveCount(3)
  await expect(win.locator('.ix-dash-meetings__row').first()).toContainText('Synthetic planning meeting')
  await expect(win.locator('.ix-dash-meetings__row').first()).toContainText('09:00')
  await expect(win.locator('.ix-dash-meetings__row button', { hasText: 'Join' })).toHaveCount(1)
  await win.locator('.ix-dash-meetings__row button', { hasText: 'Join' }).click()
  await expect.poll(opened).toEqual(['https://teams.microsoft.com/l/meetup-join/synthetic'])
  await win.locator('.ix-dash-meetings button', { hasText: 'Refresh' }).click()
  await expect(win.locator('.ix-dash-meetings__row')).toHaveCount(3)

  await openRailSection(win, 'Time Tracking', '.ix-tt')
  await expect(today(win).locator('.ix-tt-proposal')).toHaveCount(3)
  await expect(win.locator('.ix-tt__total')).toHaveText('0m total')
  await suggestion(win, 'plan').getByRole('button', { name: 'Accept' }).click()
  await expect(suggestion(win, 'plan')).toHaveCount(0)
  await expect(today(win).locator('.ix-tt-card')).toHaveCount(1)
  await suggestion(win, 'review').getByRole('button', { name: 'Decline' }).click()
  await expect(suggestion(win, 'review')).toHaveCount(0)
  // With one suggestion left, accepting all of them is the same as accepting it.
  await expect(today(win).getByRole('button', { name: 'Accept all' })).toHaveCount(0)
  await today(win).getByRole('button', { name: 'Accept' }).click()
  await expect(today(win).locator('.ix-tt-proposal')).toHaveCount(0)
  await expect(today(win).locator('.ix-tt-card')).toHaveCount(2)
  await expect(win.locator('.ix-tt__total')).toHaveText('45m total')

  await openRailSection(win, 'Dashboard', '.ix-dash')
  await win.locator('.ix-dash-meetings button', { hasText: 'Refresh' }).click()
  await openRailSection(win, 'Time Tracking', '.ix-tt')
  await expect(today(win).locator('.ix-tt-proposal')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('Accept all logs every suggestion that is left, at once', async () => {
  test.skip(!weekday, 'The Time Tracking board has Monday–Friday columns')
  const { win, errors } = await launch(userDataDir(), { env })
  await expect(win.locator('.ix-dash-meetings__row')).toHaveCount(3)
  await openRailSection(win, 'Time Tracking', '.ix-tt')
  await expect(today(win).locator('.ix-tt-proposal')).toHaveCount(3)
  // A declined meeting stays declined: accepting the rest must not log it.
  const review = suggestion(win, 'review')
  // The second click of a double click lands on the next suggestion and must leave it alone.
  await review.getByRole('button', { name: 'Decline' }).dblclick({ delay: 40 })
  await expect(today(win).locator('.ix-tt-proposal')).toHaveCount(2)
  await today(win).getByRole('button', { name: 'Accept all' }).click()
  await expect(today(win).locator('.ix-tt-proposal')).toHaveCount(0)
  await expect(today(win).locator('.ix-tt-card')).toHaveCount(2)
  await expect(win.locator('.ix-tt__total')).toHaveText('45m total')
  expect(errors).toEqual([])
})

test('Settings rule edits route an untouched meeting proposal', async () => {
  test.skip(!weekday, 'The Time Tracking board has Monday–Friday columns')
  const { win, errors } = await launch(userDataDir(), { env })
  await expect(win.locator('.ix-dash-meetings__row')).toHaveCount(3)
  await openRailSection(win, 'Settings', '.ix-settings')
  await win.locator('.ix-settings__nav-btn', { hasText: 'Time Tracking' }).click()
  await win.getByRole('button', { name: 'Add rule' }).click()
  await win.getByLabel('Pattern 1').fill('review')
  await win.getByLabel('Issue key 1').fill('APP-12')
  await win.getByRole('button', { name: 'Save routing' }).click()
  await openRailSection(win, 'Time Tracking', '.ix-tt')
  await expect(suggestion(win, 'review')).toContainText('APP-12')
  expect(errors).toEqual([])
})

test('the meetings of last Friday wait on the board, and an answer there is final', async () => {
  test.skip(!weekday, 'On a weekend, last Friday is in the shown week')
  const profile = userDataDir()
  const lastFriday = addDays(weekStartOf(Date.now()), -3)
  const friday = (win: Page): Locator => win.locator(`.ix-tt__day[data-day="${lastFriday}"]`)
  const openLastWeek = async (win: Page): Promise<void> => {
    await openRailSection(win, 'Time Tracking', '.ix-tt')
    await win.getByRole('button', { name: 'Previous week' }).click()
  }

  const first = await launch(profile, { env })
  await openLastWeek(first.win)
  await expect(friday(first.win).locator('.ix-tt-proposal')).toHaveCount(3)
  // Nothing is logged before the owner says so.
  await expect(first.win.locator('.ix-tt-card')).toHaveCount(0)
  const plan = first.win.locator(`[data-proposal-id="synthetic-plan-${lastFriday}"]`)
  await plan.getByRole('button', { name: 'Decline' }).click()
  await expect(friday(first.win).locator('.ix-tt-proposal')).toHaveCount(2)
  await friday(first.win).getByRole('button', { name: 'Accept all' }).click()
  await expect(friday(first.win).locator('.ix-tt-proposal')).toHaveCount(0)
  await expect(friday(first.win).locator('.ix-tt-card')).toHaveCount(2)
  await expect(first.win.locator('.ix-tt__total')).toHaveText('1h 0m total')
  expect(first.errors).toEqual([])
  await first.app.close()

  const second = await launch(profile, { env })
  await openLastWeek(second.win)
  await expect(friday(second.win).locator('.ix-tt-card')).toHaveCount(2)
  await expect(friday(second.win).locator('.ix-tt-proposal')).toHaveCount(0)
  expect(second.errors).toEqual([])
})
