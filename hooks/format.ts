import type { UsageRow } from '../types'

const DAYS = 'Sun Mon Tue Wed Thu Fri Sat'.split(' ')
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')
const RESET =
  /^([A-Z][a-z]{2}) (\d{1,2}) at (\d{1,2})(?::(\d{2}))?(am|pm)(?: \([^)]*\))?$/
const DAY_MS = 86_400_000

const twelve = (hour: number, minute: number | string): string =>
  `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`

/** A time of day, with the date in front when it is not today's. */
export const timeText = (ms: number, now: number): string => {
  const date = new Date(ms)
  const time = twelve(date.getHours(), date.getMinutes())

  return date.toDateString() === new Date(now).toDateString()
    ? time
    : `${MONTHS[date.getMonth()]} ${date.getDate()} ${time}`
}

/** "Dec 23 at 12:10am (America/Chicago)" as "Wed 12:10 AM", else unchanged. */
export const resetText = (resets: string, now: number): string => {
  const found = RESET.exec(resets)

  if (found === null) {
    return resets
  }

  const [, name = '', day = '', hour = '', minute = '00', half = ''] = found
  const month = MONTHS.indexOf(name)

  if (month === -1) {
    return resets
  }

  // The text carries no year: a date well behind us belongs to the next one.
  const year = new Date(now).getFullYear()
  const isNextYear = new Date(year, month, Number(day)).getTime() < now - 2 * DAY_MS
  const weekday = new Date(year + (isNextYear ? 1 : 0), month, Number(day))
  const clock = twelve((Number(hour) % 12) + (half === 'pm' ? 12 : 0), minute)

  return `${DAYS[weekday.getDay()]} ${clock}`
}

export const limitName = (label: string): string =>
  label === '5-hour'
    ? '5-hour limit'
    : label.replace(/^Weekly \((.*)\)$/, 'Weekly · $1')

export const whole = (percent: string | number): number =>
  Math.min(100, Math.max(0, Math.round(Number(percent) || 0)))

export const weeklyOf = (rows: UsageRow[]): UsageRow | undefined =>
  rows.find(row => row.label === 'Weekly (all models)')

const svg = (body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18" fill="none">${body}</svg>`

export const REFRESH_SVG = svg(
  '<path d="M14.5 9a5.5 5.5 0 1 1-1.7-4" stroke="#888888" stroke-width="1.8" stroke-linecap="round"/><path d="M13.6 1.8v3.6h-3.6" stroke="#888888" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
)
