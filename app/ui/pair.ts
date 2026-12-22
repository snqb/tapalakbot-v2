import type { Spec, Visible } from '../domain'
import { amount, esc, link, rich } from './base'
import { fixedUnit } from './price'
import { displayFacts } from './description'
import { memorySize, mobileVolume, requested, valueText, type Fact } from './facts'
import { comparable, project } from './table'

// The billing period and area may be different even for identical rental prices.
function priceGap(a: Visible, b: Visible, rental: boolean) {
  const currency = fixedUnit(a)
  if (rental || !currency || currency !== fixedUnit(b)) return 0
  return b.price! - a.price!
}

// Only a complete, labelled title field or an explicit mobile device capacity.
// Never use free space, a RAM/SSD pair, a card slot or an upgrade limit.
function pairDisplay(card: Visible) {
  const display = displayFacts(card)
  const { params, title } = display
  const sizes = new Set<string>()
  const notes: string[] = []
  const field = params.get('память')
  const volume = mobileVolume(card.title, params)
  for (const fact of new Set([field, display.sellerMemory, volume])) {
    if (!fact) continue
    const available = /^(.+?) \(доступно [^()]+\)$/iu.exec(fact.value)
    const size = memorySize(available?.[1] ?? fact.value)
    if (!size || available) notes.push(`${fact.label}: ${fact.value}`)
    if (size) sizes.add(size)
    else if (fact === field) params.delete('память')
  }
  for (const atom of card.title.split(', ')) {
    const name = /^память\s+(.+)$/iu.exec(atom)
    const size = name && memorySize(name[1]!)
    if (size) sizes.add(size)
  }
  if (/^(планшет|смартфон|телефон)(?:,|$)/iu.test(card.title) && title !== card.title) {
    const mobile = /^[a-z\d][a-z\d .‐‑-]*\s(?:поколения )?на\s+(\d+\s*(?:гб|gb|тб|tb))(?:\s+wi[-‐‑]?fi)?$/iu.exec(title)
    const size = mobile && memorySize(mobile[1]!)
    if (size) sizes.add(size)
  }
  if (sizes.size > 1) {
    params.delete('память')
    notes.push(`Память: расхождение (${[...sizes].join(' и ')})`)
  } else if (sizes.size) {
    for (const value of sizes) params.set('память', { label:'Память', value })
    display.attributes = display.attributes.split(' · ').filter(s => !/^память \d+\s*(?:гб|gb|тб|tb)$/iu.test(s)).join(' · ')
  }
  return { display, notes, volume }
}

// Anchor both differences to the more expensive listing, even in reverse order.
function tradeoff(a: Row, b: Row, gap: number, index: number) {
  if (!gap || index < 0) return ''
  const left = a.slots[index], right = b.slots[index]
  if (!left || !right) return ''
  const x = memorySize(left.value)?.split(' '), y = memorySize(right.value)?.split(' ')
  if (!x || !y || x[1] !== y[1]) return ''
  const delta = (Number(y[0]) - Number(x[0])) * Math.sign(gap)
  if (!delta) return ''
  const higher = gap > 0 ? b : a
  return `<b>№ ${higher.number}: +${amount(Math.abs(gap))} ${esc(fixedUnit(higher.card)!)} · ${delta > 0 ? '+' : '−'}${amount(Math.abs(delta))} ${x[1]}</b><br/>`
}

type Row = ReturnType<typeof project>

function specText(fact: Fact, different = false) {
  const label = fact.label === 'Состояние аккумулятора' ? 'Сост. АКБ'
    : fact.label === 'Комплектация' ? 'Комплект' : fact.label
  const value = esc(valueText(fact.value))
  const text = different ? `<b>${value}</b>` : value
  return fact.label === 'Память' && memorySize(fact.value) ? text : `${esc(label)}: ${text}`
}

function listing(row: Row, gap: number, facts: string[]) {
  const premium = gap > 0 ? ` (+${amount(gap)})` : ''
  const state = row.inlineState ? ` · ${esc(row.inlineState)}` : ''
  const heading = `<b>${row.number}. ${esc(row.price)}</b>${premium} · ${link(row.title, row.card.url)}${state}`
  if (row.card.decision.fit === 'possible') facts.unshift('<b>С оговорками</b>')
  if (row.summary) facts.push(esc(row.summary))
  for (const note of row.notes) facts.push(esc(note))
  return facts.length ? `${heading}<br/>${facts.join(' · ')}` : heading
}

export function comparePair(a: Visible, b: Visible, spec: Spec) {
  const rental = !!spec.rentalCategory
  const left = pairDisplay(a), right = pairDisplay(b)
  // Use one reconciled slot for two complete mobile volume fields. Do not
  // calculate a difference using a raw value that conflicts with the seller.
  const fields = requested(spec.compareBy)
  const volume = fields.indexOf('объем памяти')
  if (volume >= 0 && left.volume && right.volume) {
    if (fields.includes('память')) fields.splice(volume, 1)
    else fields[volume] = 'память'
  }
  // Keep requested fields first. Prefer direct comparisons, then show gaps
  // that would otherwise be buried in one listing's summary.
  const add = (key: string) => {
    if (fields.length < 8 && comparable.test(key) && key !== 'модель' && !fields.includes(key)) fields.push(key)
  }
  if (left.display.params.has('память') || right.display.params.has('память')) add('память')
  for (const key of left.display.params.keys()) if (right.display.params.has(key)) add(key)
  for (const side of [left, right]) for (const key of side.display.params.keys()) add(key)
  const first = project(a, fields, a.number, rental, left.display)
  const second = project(b, fields, b.number, rental, right.display)
  first.notes.push(...left.notes)
  second.notes.push(...right.notes)
  const firstFacts: string[] = [], secondFacts: string[] = [], shared: string[] = []
  for (let i = 0; i < fields.length; i++) {
    const x = first.slots[i], y = second.slots[i]
    if (x && y && x.value === y.value && x.label === y.label) {
      shared.push(specText(x))
    } else {
      if (x) firstFacts.push(specText(x, !!y))
      if (y) secondFacts.push(specText(y, !!x))
    }
  }
  if (first.summary && first.summary === second.summary) {
    shared.push(esc(first.summary))
    first.summary = second.summary = undefined
  }
  const gap = priceGap(a, b, rental)
  const delta = left.display.memoryConflict || right.display.memoryConflict ? '' :
    tradeoff(first, second, gap, fields.indexOf('память'))
  const common = shared.length ? `<br/><b>Оба:</b> ${shared.join(' · ')}` : ''
  return rich(`<p>${delta}${listing(first, delta ? 0 : -gap, firstFacts)}<br/>${listing(second, delta ? 0 : gap, secondFacts)}${common}</p>`)
}
