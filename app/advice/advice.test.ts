import { describe, expect, test } from 'bun:test'
import type { Card, Session } from '../domain'
import { cardContext } from './grounding'
import { research, resolve, current, type Fetcher } from './research'
import { inspect, imageHash } from './vision'
import { migrateAdvice } from './migrate'

const request = { taskId: 'task-1', userWant: 'ноутбук', queries: ['ноутбук'], poolIds: [], knownIds: [], shown: [] }
const card: Card = { id: '1', title: 'x', desc: '', url: 'https://lalafo.kg/x', images: ['https://images.lalafo.kg/a.jpg'] }

describe('advice evidence boundaries', () => {
  test('claim revisions cannot leak amounts via a nested seller label or a currency record', () => {
    const params = [{name:'Цена',value:12345},{currency:'USD',value:499},{label:'URL',value:'https://example.org'},{name:'Память',value:128}]
    const projection = JSON.stringify(cardContext({...card,params,desc:'Цена: 98765'}))
    expect(projection).not.toMatch(/12345|499|98765|example\.org/)
    expect(projection).toContain('128')
    expect(params[0].value).toBe(12345)
  })
  test('research assigns owned stable excerpts and rejects marketplace evidence', async () => {
    const previous = process.env.EXA_API_KEY; process.env.EXA_API_KEY = 'test'
    try {
      const session: Session = { history: [], request }
      const fake: Fetcher = async () => Response.json({ results: [{ title: 'Guide', url: 'https://example.org/guide', text: 'Проверьте аккумулятор.' }, { title: 'seller', url: 'https://lalafo.kg/item', text: 'text' }] })
      const result = await research(session, { query: 'laptop' }, fake)
      expect(result.status).toBe('ok')
      expect(resolve(current(session).sources, ['r1e1'])?.[0]?.quote).toBe('Проверьте аккумулятор.')
      expect(resolve(current(session).sources, ['r2e1'])).toBeNull()
      expect(current({ history: [], request: { ...request, taskId: 'other' }, advice: session.advice }).sources).toEqual([])
    } finally { if (previous === undefined) delete process.env.EXA_API_KEY; else process.env.EXA_API_KEY = previous }
  })
  test('vision rejects incomplete and evaluative claims', async () => {
    const key = process.env.OPENROUTER_API_KEY, url = process.env.OPENROUTER_BASE_URL
    process.env.OPENROUTER_API_KEY = 'test'; process.env.OPENROUTER_BASE_URL = 'https://example.org/completions'
    try {
      const fake: Fetcher = async () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ observations: [{ kind: 'model', text: 'Работает исправно', confidence: 'clear', image_index: 0 }], limitations: [] }) } }] })
      expect((await inspect(card, '', fake)).status).toBe('unavailable')
      const truncated: Fetcher = async () => Response.json({ choices: [{ finish_reason: 'length', message: { content: '{\"observations\":[],\"limitations\":[]}' } }] })
      expect((await inspect(card, '', truncated)).status).toBe('unavailable')
    } finally { if (key === undefined) delete process.env.OPENROUTER_API_KEY; else process.env.OPENROUTER_API_KEY = key; if (url === undefined) delete process.env.OPENROUTER_BASE_URL; else process.env.OPENROUTER_BASE_URL = url }
  })
  test('migration preserves task-bound sources and validated photo hashes', () => {
    const migrated = migrateAdvice({ 'task-id': 'task-1', advice: { 'task-key': { 'task-id': 'task-1' }, sources: [{ id: 'r1', title: 'Guide', url: 'https://example.org', text: 'Evidence' }], strategy: { summary: 'Hypothesis' } }, 'photo-evidence': { '1': { status: 'ok', 'listing-id': '1', 'image-urls': card.images, observations: [{ kind: 'model', text: 'A123', confidence: 'clear', 'image-index': 0 }], limitations: [], 'condition-verified?': false } } })
    expect((migrated.sources as unknown[]).length).toBe(1)
    expect((migrated.photos as Record<string, { imageHash: string }>)['1']?.imageHash).toBe(imageHash(card.images))
    expect((migrated.strategy as { evidenceStatus: string }).evidenceStatus).toBe('hypothesis')
  })
})
