import { z } from 'zod'
import { imageHash, safeImage, unsafe } from './vision'
import { validUrl } from './research'

const obj = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
const source = z.object({ id: z.string().regex(/^r[1-9]\d*$/), title: z.string().trim().min(1).max(300), url: z.string().refine(validUrl), text: z.string().trim().min(1).max(8000) })
const oldPhoto = z.object({ status: z.literal('ok'), 'listing-id': z.string().min(1), 'image-urls': z.array(z.string().refine(safeImage)).min(1).max(2), observations: z.array(z.object({ kind: z.enum(['brand', 'model', 'visible-feature', 'visible-damage']), text: z.string().trim().min(1).max(600).refine(s => !unsafe.test(s)), confidence: z.enum(['clear', 'uncertain']), 'image-index': z.number().int().min(0).max(1) })).max(20), limitations: z.array(z.string().max(500)).max(13), 'condition-verified?': z.literal(false) })
export function migrateAdvice(old: Record<string, unknown>): Record<string, unknown> {
  const taskId = typeof old['task-id'] === 'string' ? old['task-id'] : typeof old.taskId === 'string' ? old.taskId : ''
  const advice = obj(old.advice), taskKey = obj(advice['task-key'])
  const belongs = !taskKey['task-id'] || taskKey['task-id'] === taskId
  const sources = belongs && Array.isArray(advice.sources) ? advice.sources.flatMap(value => { const result = source.safeParse(value); return result.success ? [result.data] : [] }) : []
  const photos: Record<string, unknown> = {}
  for (const [id, value] of Object.entries(obj(old['photo-evidence']))) {
    const result = oldPhoto.safeParse(value)
    if (!result.success || result.data['listing-id'] !== id || result.data.observations.some(o => o['image-index'] >= result.data['image-urls'].length)) continue
    const p = result.data
    photos[id] = { status: 'ok', listingId: id, imageHash: imageHash(p['image-urls']), observations: p.observations.map(o => ({ kind: o.kind, text: o.text, confidence: o.confidence, image_index: o['image-index'] })), limitations: p.limitations, conditionVerified: false }
  }
  const strategy = belongs && advice.strategy && typeof advice.strategy === 'object' ? { ...obj(advice.strategy), evidenceStatus: 'hypothesis' } : undefined
  return { taskId, sources, photos, ...(strategy ? { strategy } : {}) }
}
