export interface Owner {
  id: string
  userId: number
  chatId: number
  threadId?: number
}

export function owner(userId: number, chatId: number, threadId?: number): Owner {
  const key = threadId ? `${userId}:${chatId}:${threadId}` : userId === chatId ? `${userId}` : `${userId}:${chatId}`
  return { id: `tg-${key}`, userId, chatId, threadId }
}

export interface Spec {
  userWant: string
  queries: string[]
  priceMin?: number | null
  priceMax?: number | null
  budgetCurrency?: string
  cityId?: number | null
  rentalCategory?: string | null
  compareBy?: string[]
  excludedIds?: string[]
  feedback?: string[]
  allowRentalLeads?: boolean
  budgetOverride?: boolean
}

export type Fit = 'direct' | 'possible'
export type Decision = {
  fit: Fit
  condition: string
  evidence: string
  risk: string
  warnings: string[]
  rank?: number
}
export interface Card {
  id: string
  title: string
  desc: string
  url: string
  images: string[]
  price?: number | null
  currency?: string | null
  priceKgs?: number | null
  priceType?: string | null
  isNegotiable?: boolean
  city?: string | null
  condition?: string | null
  year?: string | number | null
  mileage?: string | number | null
  engine?: string | null
  gearbox?: string | null
  engine_volume?: unknown
  transmission?: unknown
  fuel?: unknown
  fuel_type?: unknown
  body_type?: unknown
  drive?: unknown
  color?: unknown
  colour?: unknown
  brand?: unknown
  model?: unknown
  params?: unknown
  comparisonParams?: unknown
  budgetComparison?: Record<string, unknown>
  budgetTextEvidence?: string
  visualEvidence?: Record<string, unknown>
  recommendation?: { why: string; check: string; citations?: string[]; grounded: true }
}
export type Match = Card & { decision: Decision }
export type Visible = Match & { number: number }
export function kgs(card: Card) {
  return card.priceKgs ?? (['KGS', 'СОМ'].includes(card.currency?.toUpperCase() ?? '') ? card.price ?? null : null)
}
export type Progress = (text: string) => void
export interface Selection {
  // A wide search can compare more offers than it examines in detail.
  screenedCount?: number
  photoCount?: number
  inputCount: number
  acceptedCount: number
  uncertainCount: number
  rejectedCount: number
  costUsd?: number
  durationMs?: number
}
export interface Collection {
  raw: number
  failedQueries: number
  truncated: boolean
  fxUnavailableSkipped: number
  pages?: number
  queries?: number
}
export interface Results {
  spec: Spec
  cards: Match[]
  candidates: Card[]
  selection: Selection
  collection: Collection
}
export type Search = (spec: Spec, progress?: Progress, signal?: AbortSignal) => Promise<Results>
export interface RequestState extends Spec {
  taskId: string
  trackingId?: number
  trackingEnabled?: boolean
  poolIds: string[]
  knownIds: string[]
  shown: { id: string; number: number; title: string }[]
}
export interface Session {
  history: { role: 'user' | 'assistant'; content: string }[]
  request?: RequestState
  advice?: Record<string, unknown>
  cityId?: number | null
}
export interface Track extends Spec {
  id: number
  enabled: boolean
  minutes: number
  directOnly?: boolean
  lastCheckedAt?: number
  revision?: number
  effectiveEnabled?: boolean
  effectiveMinutes?: number
  // Only native v3 schedules support revision-bound interval controls.
  scheduleRevision?: number
}
export type TrackCommand = Partial<Spec> & {
  action: 'list' | 'create' | 'update' | 'pause' | 'resume' | 'stop'
  id?: number
  minutes?: number
  directOnly?: boolean
  seedIds?: string[]
}
export type Manage = (cmd: TrackCommand) => { tracks: Track[]; track?: Track; error?: string }
export type TopicHint = (caption: string, signal?: AbortSignal) => void
export interface TurnContext {
  signal?: AbortSignal
  onTopic?: TopicHint
  text: string
  session: Session
  progress: Progress
  search: Search
  manage: Manage
  cached?: Results
  visible: Visible[]
}
export interface Reply {
  text?: string
  sources?: { title: string; url: string; quote: string }[]
  results?: Results
  unavailable?: boolean
}
