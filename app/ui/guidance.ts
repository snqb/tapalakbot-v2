import type { Match } from '../domain'
import type { Fact } from './facts'

export const unknown = 'Состояние не указано'
export const uncertain = 'Неясно, подойдёт ли'
const damage = 'Есть повреждение или неисправность'
const conditions: Record<string, string> = { used: 'Б/у', new: 'Новое', refurbished: 'Восстановлено', damaged: damage, unknown }
const risks: Record<string, string> = { suspicious: 'Проверить до оплаты', price_conflict: 'Цена или валюта расходится с описанием', incompatible: 'Не соответствует запросу', rental_unconfirmed: 'Условия аренды не подтверждены', rental_period_missing: 'Уточните, за какой период указана цена' }
const compactWarnings: Record<string, string> = {
  'Состояние в источнике не указано.': unknown,
  'В объявлении указано повреждение или неисправность.': damage,
  'В источнике есть конкретный сигнал риска; проверьте объявление до покупки.': risks.suspicious!,
  'Период аренды в объявлении не указан; уточните, за какой срок указана цена.': risks.rental_period_missing!,
  'Важные характеристики или вариант не подтверждены.': 'Важные характеристики не подтверждены',
  'Материальная деталь запроса отсутствует в описании.': 'В описании нет важной детали',
}
const mapped = (map: Record<string, string>, s: string) => Object.hasOwn(map, s) ? map[s] : undefined
export function sourceCondition(c: Match) {
  const s = c.condition?.trim()
  return s ? mapped(conditions, s.toLowerCase()) ?? s : undefined
}
const qualifier = /(?:^|[^\p{L}])(?:но|однако|не|нет|без|только|сломан\p{L}*|разбит\p{L}*|поврежд\p{L}*|неисправ\p{L}*|царапин\p{L}*|трещин\p{L}*|дефект\p{L}*|but|only|except|broken|damaged|not|without)(?!\p{L})/iu
const dependent = /^(?:но|не|нет|без|кроме|однако|только|если|при|котор\p{L}*|but|not|except|only)(?!\p{L})/iu
function statement(s: string, titleParts: Set<string>) {
  const t = s.replace(/^[-*•–—]\s+/, '').replace(/\s+/g, ' ').trim()
  if (!t || t.length > 72 || !/\p{L}/u.test(t) || /https?:|www\.|<[^>]*>|[:：,;…]$|\.\.\.$/iu.test(t) || /^[^:：]{1,60}[:：]/u.test(t) || titleParts.has(t.toLowerCase().replace(/[.!?]+$/, ''))) return undefined
  if ((t.match(/\(/g)?.length ?? 0) !== (t.match(/\)/g)?.length ?? 0)) return undefined
  return `«${t}»`
}
function sellerQuote(c: Match, titleParts: Set<string>, caveatsOnly: boolean) {
  const blocks = c.desc.trim().split(/\r?\n[ \t]*\r?\n|\r?\n(?=[ \t]*[-*•–—][ \t]+)/u)
  const lead = blocks[0] ?? ''
  const pick = (s: string) => (!caveatsOnly || qualifier.test(s)) ? statement(s, titleParts) : undefined
  const whole = pick(c.desc) ?? pick(lead)
  if (whole) return whole
  if (!lead.includes('\n')) {
    const sentences = lead.split(/(?<=[.!?])\s+(?=\p{L})/u)
    let i = sentences.length - 1
    while (i > 0 && dependent.test(sentences[i]!)) i--
    const last = pick(sentences.slice(i).join(' '))
    if (last) return last
  } else {
    const [s, next] = lead.split(/\r?\n/u)
    const quantities = c.title.match(/\d+(?:[.,]\d+)?\s*\p{L}+/gu) ?? []
    if (s && next && !dependent.test(next) && /\d/.test(s) && (quantities.some(q => s.toLowerCase().replaceAll(' ', '').includes(q.toLowerCase().replaceAll(' ', ''))) || /^[^:：]{1,40}[:：]/u.test(next))) {
      const quote = pick(s)
      if (quote) return quote
    }
  }
  for (const block of blocks.slice(1)) if (qualifier.test(block) || /^[-*•–—]\s+/.test(block)) {
    const quote = pick(block)
    if (quote) return quote
  }
  return undefined
}
export function guidance(c: Match, facts: Iterable<Fact>, comparing: boolean): string[] {
  const d = c.decision, state = sourceCondition(c), parts = new Set(c.title.toLowerCase().split(',').map(s => s.trim()))
  parts.add(c.title.toLowerCase())
  const caveat = sellerQuote(c, parts, true)
  const brief = !comparing && !caveat ? [...facts].find(f => f.label.length + f.value.length <= 53 && !parts.has(`${f.label} ${f.value}`.toLowerCase()) && !parts.has(`${f.label}: ${f.value}`.toLowerCase())) : undefined
  const notes = [state && !Object.values(conditions).includes(state) ? state : undefined,
    d.condition === 'damaged' || state === damage ? damage : undefined,
    d.condition === 'unknown' || state === unknown ? unknown : undefined,
    c.budgetTextEvidence ? `В описании: «${c.budgetTextEvidence}»` : undefined,
    mapped(risks, d.risk),
    d.fit === 'possible' || d.risk === 'missing' || ['weak', 'missing'].includes(d.evidence) ? uncertain : undefined,
    ...d.warnings.map(s => mapped(compactWarnings, s) ?? s),
    caveat ?? (brief ? `${brief.label}: ${brief.value}` : !comparing ? sellerQuote(c, parts, false) : undefined),
  ].filter((s): s is string => !!s)
  const fallback = state ?? mapped(conditions, d.condition)
  if (!notes.length && !comparing && fallback && !c.title.toLowerCase().includes(fallback.toLowerCase())) notes.push(fallback)
  return [...new Set(notes)]
}
