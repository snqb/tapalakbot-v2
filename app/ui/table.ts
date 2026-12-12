import type { Match } from '../domain'
import { amount, esc, link, money, titleOf, unit } from './base'
import { detailFacts, knownName, parameters, valueText, type Fact } from './facts'
import { brief, officeTitle, repeats } from './brief'
import { guidance, missing, sellerDetail, sourceCondition, uncertain, unknown, weak } from './guidance'
import { projectTitle, titleLayout, type Projection } from './titles'

interface Row extends Projection {
  card: Match
  number: number
  slots: (Fact | undefined)[]
  notes: string[]
  summary?: string
  office?: ReturnType<typeof officeTitle>
  rental: boolean
  digits: string | null
  currency: string | null
  price: string
}
export function project(c: Match, fields: string[], number: number, rental = false): Row {
  const params = parameters(c), title = titleOf(c), notes = guidance(c)
  const slots = fields.map(f => params.get(f))
  const compare = slots.some(Boolean) || fields.some(knownName)
  const office = officeTitle(title)
  let summary: string | undefined
  if (!compare) {
    const quote = notes.some(s => s.startsWith('«')) ? undefined : sellerDetail(c)
    summary = brief(title, detailFacts(c, params), rental, quote)
    const state = sourceCondition(c)
    if (!summary && state && !notes.includes(state) && !repeats(title, state)) summary = state
  }
  return { card: c, number, ...projectTitle(title, params, fields), slots, notes, summary, office, rental,
    digits: amount(c.price), currency: unit(c.currency), price: money(c) }
}
export function legacyRow(row: Row, fields: string[]) {
  const notes = !fields.length && row.summary ? [row.summary, ...row.notes] : [...row.notes]
  row.slots.forEach((v, i) => {
    if (v) notes.push(`${v.label}: ${v.value}`)
    else if (i === 0 && knownName(fields[i]!)) notes.push(`${fields[i]}: нет данных в параметрах`)
  })
  return `<b>${row.number}.</b> ${link(row.title, row.card.url)} — <b>${esc(row.price)}</b>${notes.length ? '\n' + esc(notes.join(' · ')) : ''}`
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
export function table(rows: Row[], fields: string[], header: string) {
  const first = rows[0]!, titles = titleLayout(rows), all = rows.length > 1
  const currency = first.currency && rows.every(r => r.currency === first.currency && r.digits != null) ? first.currency : null
  const { hidden, mark, footer } = qualifications(rows)
  const shared: string[] = [], varying: { i: number; label: string }[] = []
  let holes = false
  fields.forEach((field, i) => {
    const slot = first.slots[i]
    const label = rows.find(r => r.slots[i])?.slots[i]?.label ?? (!i ? knownName(field) : null)
    if (!label) return
    if (all && slot && rows.every(r => r.slots[i]?.label === slot.label && r.slots[i]?.value === slot.value)) shared.push(`${slot.label} ${valueText(slot.value)}`)
    else {
      varying.push({ i, label })
      if (rows.some(r => !r.slots[i])) holes = true
    }
  })
  const summaries = !varying.length && !shared.length && rows.some(row => row.summary)
  const sameCity = summaries && all && first.summary && rows.every(r => r.summary === first.summary && r.summary === r.card.city)
  if (sameCity) shared.push(`Город: ${first.summary}`)
  const heading = varying.length ? varying.map(f => f.label).join(' · ')
    : summaries && !sameCity ? (first.rental || rows.every(r => r.office) ? 'Место и условия' : 'Детали') : null
  const caption = [titles.caption, shared.length && (titles.shared ? '' : rows.length === 2 ? 'У обоих: ' : 'У всех: ') + shared.join(' · ')].filter(Boolean).join(' · ')
  const legend = [mark && '* Состояние не указано', holes && '— нет данных'].filter(Boolean).join(' · ')
  // With one heavily qualified result, reserve the second column for its price.
  if (rows.length === 1 && varying.length && first.notes.join(' · ').length > 48) {
    const facts = varying.map(({ i, label }) => `${esc(label)}: ${esc(valueText(first.slots[i]?.value))}`).join(' · ')
    return `<p>${header}${legend ? ' · ' + esc(legend) : ''}</p><table striped><tr><th align="left">Вариант</th><th align="right">${esc(currency ?? 'Цена')}</th></tr><tr><td><b>${first.number}.</b> ${link(first.title, first.card.url)}</td><td align="right">${esc(currency ? first.digits! : first.price)}</td></tr><tr><td colspan="2"><b>№ ${first.number}:</b> ${facts}<br/>${esc(first.notes.join(' · '))}</td></tr></table>`
  }
  let html = `<p>${header}${legend ? ' · ' + esc(legend) : ''}</p><table striped>${caption ? `<caption>${esc(caption)}</caption>` : ''}<tr><th align="left">Вариант</th>${heading ? `<th align="left">${esc(heading)}</th>` : ''}<th align="right">${esc(currency ?? 'Цена')}</th></tr>`
  const extras: string[] = []
  for (let j = 0; j < rows.length; j++) {
    const r = rows[j]!
    const lead = r.notes.filter(s => !hidden.has(s)).join(' · ')
    const values = varying.length
      ? varying.map(({ i }) => valueText(r.slots[i]?.value)).join(' · ')
      : heading ? r.summary ?? '' : ''
    // A paragraph squeezed beside 2–4 ordered values can reduce the price to one digit per line.
    // Keep a long qualification adjacent and explicitly numbered, across the whole native table.
    const fullWidth = varying.length > 0 && lead.length > 48
    const note = esc(fullWidth ? values : [values, lead].filter(Boolean).join('; '))
    const star = mark && r.notes.includes(unknown) ? '*' : ''
    const label = r.office?.label ?? titles.labels[j]!.replace(/^:\s+(?=\d)/u, '')
    if (r.office) extras.push(`<b>№ ${r.number}</b> ${esc(r.office.extra)}`)
    html += `<tr><td valign="top"><b>${r.number}.</b>${star} ${link(label, r.card.url)}`
    html += heading ? `</td><td valign="top">${note || '—'}` : note ? `<br/>${note}` : ''
    html += `</td><td align="right" valign="top">${esc(currency ? r.digits! : r.price)}</td></tr>`
    if (fullWidth) html += `<tr><td colspan="3"><b>№ ${r.number}:</b> ${esc(lead)}</td></tr>`
  }
  html += '</table>'
  if (footer.length) html += `<p>${footer.join('<br/>')}</p>`
  if (extras.length) html += `<details><summary>Назначение и удобства по номерам</summary><p>${extras.join('<br/>')}</p></details>`
  return html
}
