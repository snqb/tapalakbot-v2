import type { Match } from '../domain'
import { amount, esc, link, money, unit } from './base'
import { detailFacts, knownName, memorySize, mobileVolume, valueText, type Fact } from './facts'
import { canFoldKit, displayFacts } from './description'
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
  parts: string[]
  secondary: string[]
  brand?: string
  accessories?: string
  office?: ReturnType<typeof officeTitle>
  price: string
}
export const comparable = /^(?:модель|озу|процессор|ssd|hdd|память|накопитель|видеокарта|экран|дисплей|диагональ|батарея|аккумулятор|состояние аккумулятора|гарантия|пробег|порт[ы]?|скорость|диапазон|мощность|размер|комплектация|год|коробка передач|привод|топливо|площадь|этаж)$/iu

const mobileCategory = /^(?:планшет|смартфон|телефон)(?:, |$)/iu
const feedBrand = /^(?:Планшет|Смартфон|Телефон), (Apple|Samsung|Xiaomi|Huawei|Lenovo)(?:, |$)/u
const feedState = /^(?:Б\/у|Новое|Новый|Новая)$/iu
const feedAttribute = /^(?:память \d+\s*(?:гб|gb|тб|tb)|\d+" - \d+"|Wi[-‑]Fi|[345]G(?: \(LTE\))?|(?:Классический|Детский) цвет - \p{L}+)$/iu
const modelStorage = /^((?:Apple )?(?:iPad|iPhone)(?: (?:Air|Pro|Mini|Max|Plus|SE|\d{1,2}[a-z]?|поколения))+(?: sim)?) на (\d+\s*(?:гб|gb|тб|tb))(\s+wi[-‐‑]?fi)?$/iu
const accessory = /^(?:чехол|кабель|зарядка|стилус|коробка|адаптер|защитное стекло|блок питания|зарядное устройство|наушники)$/iu

function explicitSize(value: string) {
  // An available-space annotation stays attached to the complete seller
  // value. Only the leading total can match an independent feed attribute.
  return memorySize(/^(.+?) \(доступно [^()]+\)$/iu.exec(value)?.[1] ?? value)
}

// The requested column owns a complete source value, even if it came from
// the structured feed heading rather than the parameter map. Keep the
// original fullTitle for duplicate checks and the original card for details.
function fillMobileFields(c: Match, fields: string[], display: ReturnType<typeof displayFacts>, notes: string[]) {
  if (!fields.includes('память') && !fields.includes('состояние')) return
  const { params } = display
  const mobile = mobileCategory.test(c.title)
  const volume = mobileVolume(c.title, params)
  if (!mobile && !volume) return
  const [kind, ...atoms] = c.title.split(', ')
  const brand = feedBrand.exec(c.title)?.[1]
  const attributes = brand ? atoms.slice(1) : atoms
  const structured = mobile && attributes.length > 0 && attributes.every(s => feedAttribute.test(s) || feedState.test(s))
  const generic = display.title === c.title.trim()
  if (generic && structured) {
    display.title = brand ? `${kind} ${brand}` : kind
    display.attributes = attributes.join(' · ')
  }
  if (fields.includes('состояние') && !params.has('состояние')) {
    const source = sourceCondition(c)
    const states = new Set<string>(structured ? attributes.filter(s => feedState.test(s)) : [])
    if (source) states.add(source)
    const [value] = states
    if (states.size === 1 && value && feedState.test(value)) params.set('состояние', {label:'Состояние', value})
  }
  if (!fields.includes('память') || fields.includes('объем памяти')) return
  const sizes = new Set<string>()
  if (volume) sizes.add(memorySize(volume.value)!)
  if (structured) {
    for (const atom of attributes) {
      const size = memorySize(/^память (.+)$/iu.exec(atom)?.[1] ?? '')
      if (size) sizes.add(size)
    }
  }
  // A seller's model can say "iPad Air 3 на 64гб". Do not take numbers
  // from accessory lists, upgrade limits, or unlabelled RAM/storage pairs.
  const model = !generic && modelStorage.exec(display.title)
  const suffix = model && memorySize(model[2]!)
  if (suffix) sizes.add(suffix)
  const field = params.get('память')
  if (field) {
    const total = explicitSize(field.value)
    if (volume && memorySize(volume.value) !== total) notes.push(`${volume.label}: ${volume.value}`)
    const seller = display.sellerMemory
    if (seller && seller.value !== field.value && (!total || memorySize(seller.value) !== total)) {
      notes.push(`В описании: «${seller.label}: ${seller.value}»`)
    }
    if (!total) return
    sizes.add(total)
  }
  if (!field && volume && sizes.size > 1) notes.push(`${volume.label}: ${volume.value}`)
  if (sizes.size === 1) {
    const value = [...sizes][0]!
    if (!field || memorySize(field.value)) params.set('память', {label:'Память', value})
    if (model && suffix) display.title = model[1] + (model[3] ?? '')
    else if (!generic) {
      // A bare suffix is not evidence by itself. Remove it only when a
      // labelled source independently gives the very same capacity.
      const tail = /^(.+ поколения) (\d+\s*(?:гб|gb|тб|tb))$/iu.exec(display.title)
      if (tail && memorySize(tail[2]!) === value) display.title = tail[1]!
    }
  }
}

export function project(c: Match, fields: string[], number: number, rental = false, prepared?: ReturnType<typeof displayFacts>): Row {
  const notes = guidance(c)
  const display = prepared ?? displayFacts(c)
  if (display.memoryConflict) notes.push(display.memoryConflict)
  // Moving an existing title attribute into a cell must not displace
  // another fact (e.g. the exact screen size or battery reading).
  const remaining = 4 - fields.filter(f => display.params.has(f)).length
  // Pair comparisons have already reconciled their own evidence and notes.
  if (!prepared) fillMobileFields(c, fields, display, notes)
  const { title, params, detail, defect, attributes, fullTitle:heading } = display
  if (defect && !notes.some(note => repeats(note, defect))) notes.push(`«${defect}»`)
  const slots = fields.map(f => params.get(f))
  const office = officeTitle(title)
  const extra: string[] = []
  const kit = params.get('комплектация')
  const bundle = kit && !fields.includes('комплектация') && !repeats(heading, kit.value) ? formatFact(kit) : undefined
  const accessories = kit && bundle === `Комплект: ${kit.value}` && kit.value.length <= 40 && kit.value.split(', ').every(s => accessory.test(s))
    ? kit.value : undefined
  const secondary = bundle && kit && kit.value.length > 40 && canFoldKit(kit.value) ? [bundle] : []
  if (bundle) extra.push(bundle)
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
  const state = sourceCondition(c) ?? (fields.includes('состояние') ? undefined :
    c.decision.condition === 'used' ? 'Б/у' : c.decision.condition === 'new' ? 'Новое' : undefined)
  const shownState = fields.includes('состояние') ? params.get('состояние')?.value : undefined
  const showState = state && state !== shownState && !notes.includes(state) && !repeats(heading, state) && !['unknown', 'damaged'].includes(c.decision.condition)
  const mobile = mobileCategory.test(c.title)
  const inlineState = mobile && showState && title.length <= 10 && (state === 'Б/у' || state === 'Новое') ? state : undefined
  if (showState && !inlineState) extra.push(state)
  const memory = mobile ? params.get('память') : undefined
  const size = memory && (fields.includes('память') ? explicitSize(memory.value) : memorySize(memory.value))
  const memoryIndex = memory ? extra.indexOf(formatFact(memory)) : -1
  const titleHasSize = /\d\s*(?:гб|тб|gb|tb)/iu.test(title)
  if (!attributes && size && memoryIndex >= 0) {
    extra.splice(memoryIndex, 1)
    extra.unshift(size)
  }
  if (attributes) {
    // Only compact complete feed attributes, never fragments of seller prose.
    const parts = attributes.split(' · ').map(s => {
      if (s === shownState && feedState.test(s)) return ''
      const feed = mobile && /^память (.+)$/iu.exec(s)
      const capacity = feed && memorySize(feed[1]!)
      if (capacity && capacity === size) {
        if (fields.includes('память')) return ''
        if (memory && memoryIndex >= 0 && extra[memoryIndex] === formatFact(memory)) extra.splice(memoryIndex, 1)
      }
      if (capacity && !titleHasSize && (!memory || capacity === size)) return capacity
      if (/^\d+" - \d+"$/u.test(s)) secondary.push(s)
      const color = mobile && /^(?:Классический|Детский) цвет - (\p{L}+)$/iu.exec(s)
      if (!color) return s
      // Colour can be the only difference between equal-priced variants.
      return color[1]!
    })
    extra.unshift(...parts.filter(Boolean))
  }
  const feed = feedBrand.exec(c.title)?.[1], source = params.get('бренд')?.value
  const brand = feed && source && feed !== source ? undefined : feed ?? source
  return { card:c, number, ...projectTitle(title, params, fields), slots, notes, brand, accessories, summary:extra.join(' · '), inlineState,
    parts:inlineState ? [inlineState, ...extra] : extra, secondary, office, price:money(c) }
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

// Keep the first column narrow without inferring currency from a conversion or
// another listing. The header belongs to the delivered page, not the pool.
function priceColumn(rows: Row[]) {
  const currency = unit(rows[0]!.card.currency)
  return currency && rows.every(({card}) => amount(card.price) != null && unit(card.currency) === currency)
    ? currency : null
}

const shortLabels = new Map([
  ['Процессор', 'CPU'], ['Коробка передач', 'КПП'], ['Накопитель', 'Накоп.'],
  ['Состояние', 'Сост.'], ['Состояние аккумулятора', 'Сост. АКБ'], ['Комплектация', 'Комплект'],
])

function compactFact(part: string) {
  if (/^Процессор: Apple M\d(?: Pro| Max| Ultra)?$/iu.test(part)) return part.slice('Процессор: '.length)
  const range = /^(?:Диагональ: )?(\d{1,2})" - (\d{1,2})"$/u.exec(part)
  if (range) return `${range[1]}–${range[2]}″`
  const screen = /^Экран: (\d{1,2}(?:[.,]\d+)?) дюйм(?:а|ов)?( (?:Liquid )?Retina)?$/iu.exec(part)
  if (screen) return `${screen[1]}″${screen[2] ?? ''}`
  return part
}

function rowFacts(row: Row, common: Set<string>, many: boolean, shortKits: boolean) {
  const parts = row.parts.filter(s => !common.has(s))
  const compact = many && parts.join(' · ').length > 40
  const brief: string[] = [], more: string[] = []
  const kitSuffix = shortKits && row.accessories
  for (const part of parts) {
    if (kitSuffix && part === `Комплект: ${kitSuffix}`) continue
    // Never clip a kit, move a warning or hide a conflicting capacity.
    if (compact && row.secondary.includes(part)) more.push(part)
    else brief.push(compactFact(part))
  }
  const kit = brief.findIndex(s => s.startsWith('Комплект: '))
  if (kit >= 0) brief.push(...brief.splice(kit, 1))
  if (row.office) more.push(row.office.extra)
  const text = brief.join(' · ')
  return { brief:kitSuffix ? `${text ? text + ' ' : ''}+\u00a0${kitSuffix}` : text, more:more.join(' · ') }
}

export function table(rows: Row[], fields: string[], header: string, hints?: Map<number, string>, arrow = '') {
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
  const currency = priceColumn(rows)
  const common = new Set<string>()
  if (all) {
    // A generic feed title may remain intact on some rows. Count only
    // explicit atoms, not brand guesses inferred from a model name.
    const brand = first.brand
    if (brand && rows.some(r => r.parts.includes(brand) && feedBrand.test(r.card.title)) && rows.every(r => r.brand === brand)) common.add(brand)
    for (const attribute of ['Б/у', 'Новое', 'Wi-Fi']) {
      if (rows.some(r => r.parts.includes(attribute)) &&
          rows.every(r => r.parts.includes(attribute) || r.fields.includes(attribute))) common.add(attribute)
    }
    shared.push(...common)
    const city = first.card.city
    if (city && rows.every(r => r.card.city === city && r.summary === city)) {
      shared.push(`Город: ${city}`)
      common.add(city)
    }
  }
  const prefix = titles.shared || !all ? '' : rows.length === 2 ? 'У обоих: ' : 'У всех: '
  const caption = [titles.caption, shared.length && prefix + shared.join(' · ')].filter(Boolean).join(' · ')
  const shortKits = rows.filter(r => r.accessories).length >= 2
  const legend = [shortKits && '+ в комплекте', mark && '* Состояние не указано', holes && '— нет данных'].filter(Boolean).join(' · ')
  const heading = varying.map(f => shortLabels.get(f.label) ?? f.label).join(' · ')
  const priceLabel = esc((currency ?? 'Цена') + arrow)
  // Telegram has no responsive CSS. For wide comparisons use two columns
  // instead of squeezing the price or pushing the final field off screen.
  const stacked = !!heading && (!currency || varying.length > 2 || /\S{11}/u.test(heading) || rows.some(r =>
    /\S{11}/u.test(r.title) || r.notes.some(note => !hidden.has(note) && /\S{11}/u.test(note)) ||
    varying.some(({ i }) => /\S{11}/u.test(r.slots[i]?.value ?? ''))))
  // Thin spaces leave room for the whole “128 ГБ · Б/у” on narrow screens.
  const separator = stacked && varying.some(({i}) => fields[i] === 'состояние') ? '\u2009·\u2009' : ' · '
  let html = `<p>${header}</p><table striped>${caption ? `<caption>${esc(caption)}</caption>` : ''}`
  html += stacked ? `<tr><th align="left">Вариант · ${priceLabel}</th>`
    : `<tr><th align="right">${priceLabel}</th><th align="left">Вариант</th>`
  html += (heading ? `<th align="left">${esc(heading)}</th>` : '') + '</tr>'
  const extras: string[] = []
  for (let j = 0; j < rows.length; j++) {
    const r = rows[j]!
    const notes = r.notes.filter(s => !hidden.has(s))
    const { brief, more } = rowFacts(r, common, all, shortKits)
    const star = mark && r.notes.includes(unknown) ? '*' : ''
    const label = r.office?.label ?? titles.labels[j]!.replace(/^:\s+(?=\d)/u, '')
    if (more) extras.push(`<b>№ ${r.number}</b> ${esc(more)}`)
    const price = currency ? amount(r.card.price)! : r.price
    const align = currency || (unit(r.card.currency) && amount(r.card.price) != null) ? ' align="right"' : ''
    const number = `${r.number}.${star}`
    html += stacked ? `<tr><td valign="top">${number} <b>${esc(price)}</b><br/>`
      : `<tr><td${align} valign="top"><b>${esc(price)}</b></td><td valign="top">${number} `
    html += link(label, r.card.url)
    if (brief) html += `<br/>${esc(brief)}`
    if (notes.length) html += `<br/>${esc(notes.join(' · '))}`
    const hint = hints?.get(r.number)
    if (hint) html += `<br/>${esc(hint)}`
    html += '</td>'
    if (heading) {
      const cells = varying.map(({ i }) => valueText(r.slots[i]?.value))
      html += `<td valign="top">${esc(cells.join(separator))}</td>`
    }
    html += '</tr>'
  }
  html += '</table>'
  if (legend) footer.unshift(legend)
  if (footer.length) html += `<p>${footer.join('<br/>')}</p>`
  if (extras.length) html += `<details><summary>Детали по номерам</summary><p>${extras.join('<br/>')}</p></details>`
  return html
}
