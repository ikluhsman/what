// History retention choices, shared by the settings screen and the API.
export const RETENTION_OPTIONS = [
  { hours: 6, label: '6 hours' },
  { hours: 12, label: '12 hours' },
  { hours: 24, label: '1 day' },
  { hours: 168, label: '7 days' },
  { hours: 720, label: '30 days' }
] as const

export const RETENTION_HOURS: number[] = RETENTION_OPTIONS.map(o => o.hours)
export const DEFAULT_RETENTION_HOURS = 168
