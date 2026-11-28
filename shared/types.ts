export interface SessionUser {
  id: number
  username: string
  isAdmin: boolean
  v: number
}

export interface SegmentInput {
  text: string
  speaker?: number | null
  /** Name of a recognised registered person; when set, `speaker` is null. */
  speakerName?: string | null
  at: number
}

export interface ConversationSummary {
  id: number
  startedAt: number
  lastAt: number
  segmentCount: number
  preview: string
}

export interface Segment {
  id: number
  text: string
  speaker: number | null
  speakerName: string | null
  at: number
}
