import type { Match } from '../domain'
import { button, chunks, control, esc, fitsRich, link, money, rich, titleOf, webUrl, type Button } from './base'
import { detailFacts, parameters, requested } from './facts'
import { guidance, sourceCondition } from './guidance'
import { canShare } from './share'

function seller(c: Match) { return webUrl(c.url) ? `<p>${link('Открыть объявление на Lalafo', c.url)}</p>` : '' }
function annotations(c: Match) {
  const note = c.recommendation
  if (!note?.grounded) return ''
  const citations = note.citations?.map(s => {
    const fields = /^\[([^\]]+)\]\((https?:\/\/\S+)\) — ([\s\S]+)$/.exec(s)
    return `<li>${fields && webUrl(fields[2]!) ? link(fields[1]!, fields[2]!) + ' — ' + esc(fields[3]!) : esc(s)}</li>`
  }).join('')
  return `<h4>Почему этот вариант</h4><p>${esc(note.why)}</p>${note.check ? `<p><b>Что проверить:</b> ${esc(note.check)}</p>` : ''}${citations ? `<details><summary>Источники</summary><ul>${citations}</ul></details>` : ''}`
}
export function detail(card: Match, number: number, token: string, saved = false, compareBy: string[] = []) {
  const params = parameters(card), allFacts = detailFacts(card, params), preferred = requested(compareBy).flatMap(f => params.has(f) ? [params.get(f)!] : [])
  const facts = [...new Set([...preferred, ...allFacts])]
  const notes = guidance(card, [], true), condition = sourceCondition(card)
  if (condition && !notes.includes(condition) && !['damaged', 'unknown'].includes(card.decision.condition)) notes.unshift(condition)
  const head = `<h3>№ ${number} · ${esc(titleOf(card))}</h3><p><b>${esc(money(card))}</b>${saved ? ' · Сохранено' : ''}</p>`
  const essential = (notes.length ? `<p>${esc(notes.join(' · '))}</p>` : '') + seller(card) + annotations(card)
  let extra = ''
  if (card.desc.trim()) {
    const block = `<details><summary>Описание продавца</summary><p>${esc(card.desc.trim()).replace(/\r?\n/g, '<br/>')}</p></details>`
    if (fitsRich(head + essential + block)) extra = block
  }
  const rows: string[] = []
  for (const { label, value } of facts) {
    const line = `<li>${esc(label)}: ${esc(value)}</li>`
    if (!fitsRich(head + essential + `<ul>${rows.join('')}${line}</ul>` + extra)) break
    rows.push(line)
  }
  const factsHtml = rows.length ? `<ul>${rows.join('')}</ul>` : ''
  let gallery = ''
  const images: string[] = []
  for (const url of new Set(card.images)) {
    if (!webUrl(url)) continue
    images.push(`<img src="${esc(url)}"/>`)
    const block = images.length === 1 ? images[0]! : `<tg-slideshow>${images.join('')}</tg-slideshow>`
    if (!fitsRich(head + block + factsHtml + essential + extra)) break
    gallery = block
    if (images.length === 8) break
  }
  const btn = control('d',token)
  const toggle = btn(saved ? 'Убрать из сохранённых' : 'Сохранить объявление', saved ? 'remove' : 'save')
  const nav = [button('К сохранённым','nav:saved')]
  if (canShare(card.url)) nav.push(btn('Поделиться','share'))
  return rich(head + gallery + essential + factsHtml + extra, [saved ? toggle : {...toggle,style:'primary'}], nav)
}
/** Preserve snapshot numbering. A comparison always uses this visible page. */
export function favorites(cards: Match[], token: string, start = 0) {
  if (!Number.isSafeInteger(start) || start < 0 || (cards.length ? start >= cards.length : start !== 0)) throw new RangeError('Invalid saved list offset')
  const btn = control('f', token)
  if (!cards.length) return { ...rich('<h3>Сохранённые объявления</h3><p>Здесь пока пусто. Нажмите номер под подборкой и выберите «Сохранить объявление».</p>'), end: 0 }
  const title = `<h3>Сохранённые: ${cards.length}</h3>`, tail = '<p>Нажмите номер, чтобы открыть карточку.</p>'
  let html = title, end = start
  const nums: Button[] = []
  for (; end < Math.min(start + 10, cards.length); end++) {
    const c = cards[end]!, n = end + 1, line = `<p><b>${n}.</b> ${link(titleOf(c), c.url)}<br/>${esc(money(c))}${c.city ? ' · ' + esc(c.city) : ''}</p>`
    if (!fitsRich(html + line + tail)) break
    html += line
    nums.push(btn(`№ ${n}`, `n:${n}`))
  }
  if (end === start) throw new RangeError('Saved listing exceeds Telegram limit')
  const controls = chunks(nums, 5)
  if (end - start >= 2) controls.unshift([btn('Сравнить варианты', 'compare')])
  if (start || end < cards.length) controls.push([...(start ? [btn('‹ Назад', 'back')] : []), ...(end < cards.length ? [btn('Дальше ›', 'next')] : [])])
  return { ...rich(html + tail, ...controls), end }
}
export function compareFallback(cards: Match[], start = 0) {
  if (cards.length < 2) return rich('<h3>Сравнение</h3><p>Сохраните хотя бы два объявления, затем откройте /saved.</p>')
  const back = [button('К сохранённым', 'nav:saved')], facts = cards.map(c => detailFacts(c))
  const names = [...new Set(facts.flatMap(fs => fs.map(f => f.label)))]
  let html = '<h3>Сравнение сохранённых</h3>'
  // The property disclosures stay two columns wide even with ten saved listings.
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i]!, notes = guidance(card, [], true)
    html += `<p><b>№ ${start + i + 1}.</b> ${link(titleOf(card), card.url)}<br/><b>${esc(money(card))}</b>${notes.length ? ' · ' + esc(notes.join(' · ')) : ''}</p>`
  }
  for (const name of names) {
    const values = facts.map(fs => fs.find(f => f.label === name)?.value ?? 'Не указано')
    const section = values.every(v => v === values[0])
      ? `<p><b>${esc(name)}:</b> ${esc(values[0]!)} у всех</p>`
      : `<details><summary>${esc(name)}</summary><table striped>${values.map((value,i) => `<tr><th align="left">№ ${start + i + 1}</th><td>${esc(value)}</td></tr>`).join('')}</table></details>`
    if (!fitsRich(html + section)) break
    html += section
  }
  return rich(html, back)
}
