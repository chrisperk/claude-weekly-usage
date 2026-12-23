import type { UsageRow } from '../types'

const LINE =
  /^Current (session|week(?: \([^)]*\))?):\s*(\d+(?:\.\d+)?)% used\b(.*?)(?:·\s*resets\s+(.+))?$/

export const parseUsage = (
  text: string,
): { rows: UsageRow[]; raw: string[]; isUsage: boolean } => {
  // Nothing from the breakdown below this heading is ever read or shown.
  const [top = ''] = text.split(/What['’]s contributing/)
  const lines = top
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')
  const current = lines.filter(line => line.startsWith('Current '))
  const rows: UsageRow[] = []
  const raw: string[] = []

  for (const line of current) {
    const found = LINE.exec(line)

    const [, kind = '', percent = '', rest = '', resets = ''] = found ?? []

    // Words after the percentage with no reset time would be lost in a row.
    if (found === null || (resets === '' && rest.trim() !== '')) {
      raw.push(line)
      continue
    }

    const label =
      kind === 'session' ? '5-hour' : kind.replace(/^week/, 'Weekly')
    rows.push({ label, percent, resets })
  }

  const isUsage = current.length > 0

  return { rows, raw: isUsage ? raw : lines.slice(0, 3), isUsage }
}
