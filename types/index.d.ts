export type UsageRow = { label: string; percent: string; resets: string }

/** The weekly figure the closed control shows, kept in `$.store` for all sessions. */
export type WeeklyMark = { percent: string; dataAt: number | null }

export type UsageReading = {
  /** When the numbers were fetched, in ms; null when that is not known. */
  dataAt: number | null
  /** True when the numbers were already old when the check ran. */
  isStale: boolean
  rows: UsageRow[]
  /** Lines shown as written when the wording did not match. */
  raw: string[]
}

export type UsageView = {
  isBusy: boolean
  reading: UsageReading | null
  error: { at: number; message: string; raw?: string[] } | null
}

declare module 'claude-code' {
  interface PluginState {
    'weekly-usage': { view: UsageView; isOpen: boolean }
  }
}
