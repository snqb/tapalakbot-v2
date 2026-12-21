import type { Match } from '../domain'
import { esc, link, money } from './base'
import { detailFacts, knownName, valueText, type Fact } from './facts'
import { displayFacts } from './description'
import { brief, officeTitle, repeats } from './brief'
import { guidance, missing, sellerDetail, sourceCondition, uncertain, unknown, weak } from './guidance'
import { projectTitle, titleLayout, type Projection } from './titles'

interface Row extends Projection {
  card: Match
  number: number
  slots: (Fact | undefined)[]
  notes: string[]
  summary?: string
  inlineState?: string
  office?: ReturnType<typeof officeTitle>
  price: string
}
export const comparable = /^(?:модель|озу|процессор|ssd|hdd|память|накопитель|видеокарта|экран|дисплей|диагональ|батарея|аккумулятор|состояние аккумулятора|гарантия|пробег|порт[ы]?|скорость|диапазон|мощность|размер|комплектация|год|коробка передач|привод|топливо|площадь|этаж)$/iu

export function project(c: Match, fields: string[], number: number, rental = false, display = displayFacts(c)): Row {
  const { title, params, detail, defect, attributes, fullTitle:heading } = display
  const notes = guidance(c)
  if (defect && !notes.some(note => repeats(note, defect))) notes.push(`«${defect}»`)
  const slots = fields.map(f => params.get(f))
  const office = officeTitle(title)
  const extra: string[] = []
  const kit = params.get('комплектация')
  if (kit && !fields.includes('комплектация') && !repeats(heading, kit.value)) extra.push(formatFact(kit))
  const remaining = 4 - slots.filter(Boolean).length
  for (const [name, fact] of params) {
    if (extra.length >= remaining) break
    if (fact === kit || fields.includes(name) || repeats(heading, fact.value)) continue
    if (!comparable.test(name)) continue
    extra.push(formatFact(fact))
  }
  if (detail && !notes.some(note => repeats(note, detail)) && !repeats(heading, detail) && !repeats(extra.join(' '), detail)) extra.push(`«${detail}»`)
  if (!attributes && !extra.length && !slots.some(Boolean)) {
    const quote = notes.some(s => s.startsWith('«')) ? undefined : sellerDetail(c)
    const summary = brief(title, detailFacts(c, params), rental, quote)
    if (summary) extra.push(summary)
  }
  const state = sourceCondition(c) ?? (c.decision.condition === 'used' ? 'Б/у' : c.decision.condition === 'new' ? 'Новое' : undefined)
  const showState = state && !notes.includes(state) && !repeats(heading, state) && !['unknown', 'damaged'].includes(c.decision.condition)
  const mobile = /^(?:планшет|смартфон|телефон)(?:, |$)/iu.test(c.title)
  const inlineState = mobile && showState && title.length <= 10 && (state === 'Б/у' || state === 'Новое') ? state : undefined
  if (showState && !inlineState) extra.push(state)
  if (mobile && !attributes && !fields.includes('память')) {
    const memory = params.get('память')
    if (memory && /^\d+\s*(?:гб|тб|gb|tb)$/iu.test(memory.value)) {
      const index = extra.indexOf(formatFact(memory))
      if (index >= 0) {
        extra.splice(index, 1)
        extra.unshift(memory.value.replace(/GB$/iu, 'ГБ').replace(/TB$/iu, 'ТБ'))
      }
    }
  }
  if (attributes) {
    // Only compact complete feed attributes, never fragments of seller prose.
    const parts = attributes.split(' · ').map(s => {
      if (mobile && !/\d\s*(?:гб|тб|gb|tb)/iu.test(title) && !params.has('память')) {
        const size = /^память (\d+\s*(?:гб|тб|gb|tb))$/iu.exec(s)
        if (size) return size[1]!
      }
      return mobile ? s.replace(/^(?:Классический|Детский) цвет - (?=\p{L}+$)/iu, '') : s
    })
    extra.unshift(...parts)
  }
  return { card:c, number, ...projectTitle(title, params, fields), slots, notes, summary:extra.join(' · '), inlineState, office, price:money(c) }
}
function formatFact({ label, value }: Fact) {
  if (label === 'Состояние аккумулятора') return `Сост. АКБ: ${valueText(value)}`
  if (label === 'Комплектация') return `Комплект: ${valueText(value)}`
  if (label === 'Процессор' && /^(?:Intel Core i[3579]-\d{3,5}[a-z]*|AMD Ryzen [3579] \d{4}[a-z]*)$/iu.test(value)) return value
  return `${label}: ${valueText(value)}`
}
export function legacyRow(row: Row, fields: string[]) {
  const facts = row.slots.flatMap((v, i) => v ? [`${v.label}: ${valueText(v.value)}`] : knownName(fields[i]!) ? [`${fields[i]}: нет данных`] : [])
  const notes = [...facts, row.inlineState, row.summary, ...row.notes].filter(Boolean)
  return `<b>${row.number}. ${esc(row.price)}</b> · ${link(row.title, row.card.url)}${notes.length ? '\n' + esc(notes.join(' · ')) : ''}`
}

// These are page-level explanations, not reasons to repeat the same caveat
// in each cell. Damage, price evidence and seller qualifications stay inline.
function qualifications(rows: Row[]) {
  const hidden = new Set<string>()
  const footer: string[] = []
  const unknowns = rows.filter(r => r.notes.includes(unknown)).length
  const mark = unknowns > 1 && unknowns !== rows.length
  if (unknowns > 1) {
    hidden.add(unknown)
    if (!mark) footer.push('У всех: состояние не указано')
  }
  if (rows.every(r => r.card.decision.fit === 'possible')) hidden.add(uncertain)
  for (const note of [missing, weak]) {
    const affected = rows.filter(r => r.notes.includes(note))
    if (!affected.length) continue
    hidden.add(note)
    footer.push(affected.length === rows.length ? note : `${note}: № ${affected.map(r => r.number).join(', ')}`)
  }
  return { hidden, mark, footer }
}
export function table(rows: Row[], fields: string[], header: string, hints?: Map<number, string>) {
  const first = rows[0]!, titles = titleLayout(rows), all = rows.length > 1
  const { hidden, mark, footer } = qualifications(rows)
  const shared: string[] = [], varying: { i: number; label: string }[] = []
  let holes = false
  fields.forEach((_, i) => {
    const slot = first.slots[i]
    const label = rows.find(r => r.slots[i])?.slots[i]?.label
    if (!label) return
    if (all && slot && rows.every(r => r.slots[i]?.label === slot.label && r.slots[i]?.value === slot.value)) shared.push(`${slot.label} ${valueText(slot.value)}`)
    else {
      varying.push({ i, label })
      if (rows.some(r => !r.slots[i])) holes = true
    }
  })
  const commonSummary = all && first.summary && rows.every(r => r.summary === first.summary)
    && (rows.every(r => r.summary === r.card.city) || ['Б/у', 'Новое'].includes(first.summary))
  if (commonSummary) shared.push(first.summary === first.card.city ? `Город: ${first.summary}` : first.summary!)
  const prefix = titles.shared || !all ? '' : rows.length === 2 ? 'У обоих: ' : 'У всех: '
  const caption = [titles.caption, shared.length && prefix + shared.join(' · ')].filter(Boolean).join(' · ')
  const legend = mark ? '* Состояние не указано' : ''
  let html = `<p>${header}${legend ? ' · ' + esc(legend) : ''}</p>`
  if (caption) html += `<p>${esc(caption)}</p>`
  const comparison: string[] = []
  const extras: string[] = []
  for (let j = 0; j < rows.length; j++) {
    const r = rows[j]!
    const lead = r.notes.filter(s => !hidden.has(s)).join(' · ')
    const values = varying.flatMap(({ i }) => r.slots[i] ? [formatFact(r.slots[i]!)] : [])
    if (all && varying.length) {
      const cells = varying.map(({ i }) => valueText(r.slots[i]?.value)).join(' · ')
      comparison.push(`<tr><th>${r.number}</th><td>${esc(cells)}</td></tr>`)
    }
    if (!commonSummary && r.summary) values.push(r.summary)
    const star = mark && r.notes.includes(unknown) ? '*' : ''
    const label = r.office?.label ?? titles.labels[j]!.replace(/^:\s+(?=\d)/u, '')
    if (r.office) extras.push(`<b>№ ${r.number}</b> ${esc(r.office.extra)}`)
    // Both the amount and the seller link must work without scrolling a native table.
    html += `<p><b>${r.number}.</b>${star} <b>${esc(r.price)}</b> · ${link(label, r.card.url)}`
    if (r.inlineState) html += ` · ${esc(r.inlineState)}`
    if (values.length) html += `<br/>${esc(values.join(' · '))}`
    if (lead) html += `<br/>${esc(lead)}`
    const hint = hints?.get(r.number)
    if (hint) html += `<br/>${esc(hint)}`
    html += '</p>'
  }
  if (comparison.length) {
    const heading = esc(varying.map(f => f.label).join(' · '))
    html += `<details><summary>Сравнить по номерам</summary><table striped><tr><th>№</th><th>${heading}</th></tr>${comparison.join('')}</table>${holes ? '<p>— нет данных</p>' : ''}</details>`
  }
  if (footer.length) html += `<p>${footer.join('<br/>')}</p>`
  if (extras.length) html += `<details><summary>Назначение и удобства по номерам</summary><p>${extras.join('<br/>')}</p></details>`
  return html
}
