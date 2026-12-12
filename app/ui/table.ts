import type { Match } from '../domain'
import { amount, esc, link, money, titleOf, unit } from './base'
import { detailFacts, knownName, parameters, valueText, type Fact } from './facts'
import { guidance, uncertain, unknown } from './guidance'
import { projectTitle, titleLayout, type Projection } from './titles'

interface Row extends Projection {
  card: Match
  number: number
  slots: (Fact | undefined)[]
  notes: string[]
  digits: string | null
  currency: string | null
  price: string
}
export function project(c: Match, fields: string[], number: number): Row {
  const params = parameters(c)
  return { card: c, number, ...projectTitle(titleOf(c), params, fields), slots: fields.map(f => params.get(f)),
    notes: guidance(c, detailFacts(c, params).filter(f => f.label !== 'Город'), fields.length > 0),
    digits: amount(c.price), currency: unit(c.currency), price: money(c) }
}
export function legacyRow(row: Row, fields: string[]) {
  const notes = [...row.notes]
  row.slots.forEach((v, i) => {
    if (v) notes.push(`${v.label}: ${v.value}`)
    else if (i === 0 && knownName(fields[i]!)) notes.push(`${fields[i]}: нет данных в параметрах`)
  })
  return `<b>${row.number}.</b> ${link(row.title, row.card.url)} — <b>${esc(row.price)}</b>${notes.length ? '\n' + esc(notes.join(' · ')) : ''}`
}
export function table(rows: Row[], fields: string[], header: string) {
  const first = rows[0]!, titles = titleLayout(rows), all = rows.length > 1
  const currency = first.currency && rows.every(r => r.currency === first.currency && r.digits != null) ? first.currency : null
  const unknowns = rows.filter(r => r.notes.includes(unknown)).length
  const key = fields.length && unknowns > 1 ? (unknowns === rows.length ? 'all' : 'marked') : null
  const commonFit = all && rows.every(r => r.card.decision.fit === 'possible' && r.notes.includes(uncertain))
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
  const heading = varying.length ? varying.map(f => f.label).join(' · ') : shared.length ? null : 'Кратко'
  const annotated = titles.caption || shared.length > 0
  if (key === 'all' && annotated) shared.unshift('состояние не указано')
  const caption = [titles.caption, shared.length && (titles.shared ? '' : rows.length === 2 ? 'У обоих: ' : 'У всех: ') + shared.join(' · ')].filter(Boolean).join(' · ')
  const legend = [commonFit && 'Могут не подойти', key === 'marked' && '* Состояние не указано', key === 'all' && !annotated && 'У всех: состояние не указано', holes && '— нет данных'].filter(Boolean).join(' · ')
  // With one heavily qualified result, reserve the second column for its price.
  if (rows.length === 1 && varying.length && first.notes.join(' · ').length > 48) {
    const facts = varying.map(({ i, label }) => `${esc(label)}: ${esc(valueText(first.slots[i]?.value))}`).join(' · ')
    return `<p>${header}${legend ? ' · ' + esc(legend) : ''}</p><table striped><tr><th align="left">Вариант</th><th align="right">${esc(currency ?? 'Цена')}</th></tr><tr><td><b>${first.number}.</b> ${link(first.title, first.card.url)}</td><td align="right">${esc(currency ? first.digits! : first.price)}</td></tr><tr><td colspan="2"><b>№ ${first.number}:</b> ${facts}<br/>${esc(first.notes.join(' · '))}</td></tr></table>`
  }
  let html = `<p>${header}${legend ? ' · ' + esc(legend) : ''}</p><table striped>${caption ? `<caption>${esc(caption)}</caption>` : ''}<tr><th align="left">Вариант</th>${heading ? `<th align="left">${esc(heading)}</th>` : ''}<th align="right">${esc(currency ?? 'Цена')}</th></tr>`
  for (let j = 0; j < rows.length; j++) {
    const r = rows[j]!
    const lead = r.notes.filter(s => !(s === unknown && key || s === uncertain && commonFit)).join(' · ')
    const values = varying.length ? varying.some(({ i }) => r.slots[i]) ? varying.map(({ i }) => valueText(r.slots[i]?.value)).join(' · ') : '—' : ''
    // A paragraph squeezed beside 2–4 ordered values can reduce the price to one digit per line.
    // Keep a long qualification adjacent and explicitly numbered, across the whole native table.
    const fullWidth = varying.length > 0 && lead.length > 48
    const note = esc(fullWidth ? values : [lead, values].filter(Boolean).join('; '))
    const mark = key === 'marked' && r.notes.includes(unknown) ? '*' : ''
    html += `<tr><td valign="top"><b>${r.number}.</b>${mark} ${link(titles.labels[j]!, r.card.url)}`
    html += heading ? `</td><td valign="top">${note || '—'}` : note ? `<br/>${note}` : ''
    html += `</td><td align="right" valign="top">${esc(currency ? r.digits! : r.price)}</td></tr>`
    if (fullWidth) html += `<tr><td colspan="3"><b>№ ${r.number}:</b> ${esc(lead)}</td></tr>`
  }
  return html + '</table>'
}
