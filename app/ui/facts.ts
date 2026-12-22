import type { Card } from '../domain'

export type Fact = { label: string; value: string }
type Entry = [unknown, unknown, unknown?]
const names: Record<string, string[]> = {
  'ОЗУ': ['RAM', 'Оперативная память', 'Объём оперативной памяти', 'Оператива', 'Оперативка', 'Оперативная память ОЗУ, RAM (ГБ)', 'ОЗУ (ГБ)'],
  'Процессор': ['CPU', 'Проц'], 'Видеокарта': ['GPU', 'Графический процессор'],
  'Накопитель': ['Объём накопителя', 'Ёмкость накопителя', 'Storage'], 'SSD': ['Объём SSD', 'Ёмкость SSD'],
  'Диагональ': ['Диагональ экрана', 'Диагональ (дюйм)'], 'Год': ['Год выпуска', 'Year'],
  'Пробег': ['Пробег (км.)', 'Пробег (км)', 'Mileage'], 'Объём двигателя': ['Литраж', 'Engine volume'],
  'Коробка передач': ['КПП', 'Коробка', 'Трансмиссия', 'Gearbox', 'Transmission'], 'Привод': ['Тип привода'],
  'Топливо': ['Тип топлива'], 'Кузов': ['Тип кузова'],
}
const key = (s: string) => s.trim().toLowerCase().replaceAll('ё', 'е').replace(/\p{Zs}+/gu, ' ')
const canonical = new Map(Object.entries(names).flatMap(([name, aliases]) => [name, ...aliases].map(s => [key(s), name] as const)))
const units: Record<string, string> = { 'оперативная память озу, ram (гб)': 'ГБ', 'озу (гб)': 'ГБ', 'пробег (км.)': 'км', 'пробег (км)': 'км', 'диагональ (дюйм)': '″' }
function fieldName(s: unknown) {
  if (typeof s !== 'string' || s.length > 64 || !/^\p{L}[\p{L}\p{M}\d &/%.,()‐‑–-]*$/u.test(s.trim())) return null
  const k = key(s)
  if (/(?:^|[^\p{L}\d])(?:цен[аы]|стоимость|валюта|ссылка|телефон|контакты?|адрес|price|currency|url|link|id|phone|contact|email|slug|code|metadata|value|label|unit|name)(?![\p{L}\d])/u.test(k) || /www\.|\d\s*(?:[гтм]б|gb|кг|км|сом)/iu.test(k)) return null
  return canonical.get(k) ?? k
}
export function requested(fields?: string[]) {
  return [...new Set((fields ?? []).map(fieldName).filter((v): v is string => v !== null))].slice(0, 4)
}
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
function entries(input: unknown): Entry[] {
  if (Array.isArray(input)) return input.flatMap((x): Entry[] => Array.isArray(x) && x.length === 2 && typeof x[0] === 'string' ? [[x[0], x[1]]] : entries(x))
  if (!object(input)) return []
  const label = input.label ?? input.name ?? input.title
  return typeof label === 'string' ? [[label, input.value ?? input.values, input.unit ?? input.units]] : Object.entries(input)
}
function safe(v: unknown): string | null {
  if (typeof v !== 'string' && typeof v !== 'number') return null
  const s = String(v).trim()
  return s && s.length <= 72 && !/[<>\p{Cc}\p{Cf}]|[a-z][\w+.-]*:\/\/|www\.|\S+@\S+|\+996[\s(-]*\d/iu.test(s) ? s : null
}
function qualified(value: string | null, rawUnit: unknown) {
  if (value == null || rawUnit == null) return value
  const u = safe(rawUnit)
  return !u ? null : value.toLowerCase().endsWith(u.toLowerCase()) ? value : `${value} ${u}`
}
function leaves(input: unknown): (string | null)[] {
  if (Array.isArray(input)) return input.length ? input.flatMap(leaves) : [null]
  if (object(input)) return leaves(input.value ?? input.values ?? input.name ?? input.title ?? input.label)
    .map(v => qualified(v, input.unit ?? input.units))
  return [safe(input)]
}
function collectParams(raw: unknown, facts: Map<string, Fact>) {
  const groups = new Map<string, { label: string; values: Set<string | null> }>()
  for (const [rawLabel, value, unit] of entries(raw)) {
    const name = fieldName(rawLabel)
    if (!name || facts.has(name) || typeof rawLabel !== 'string') continue
    const group = groups.get(name) ?? { label: canonical.get(key(rawLabel)) ?? rawLabel.trim(), values: new Set<string | null>() }
    groups.set(name, group)
    const labelKey = key(rawLabel), inherited = Object.hasOwn(units, labelKey) ? units[labelKey] : undefined
    for (const v of leaves(value)) {
      const full = qualified(v, unit)
      group.values.add(full && inherited && /\d/.test(full) && /^(?:(?:от|до|свыше|менее|более|и выше)|[\d\s.,+–—-])+$/iu.test(full)
        ? full + (inherited === '″' ? '' : ' ') + inherited : full)
    }
  }
  for (const [name, { label, values }] of groups) {
    if (values.has(null)) continue
    const value = [...values].join(', ')
    if (value.length <= 72) facts.set(name, { label, value })
  }
}
/** Supplement only missing complete fields; a bad leaf invalidates the whole value list. */
export function parameters(card: Card): Map<string, Fact> {
  const facts = new Map<string, Fact>()
  collectParams(card.params, facts)
  if (card.comparisonParams) collectParams(card.comparisonParams, facts)
  return facts
}
export const knownName = (s: string) => Object.hasOwn(names, s) ? s : null
export const valueText = (s?: string) => s == null ? '—' : s === '—' || s.includes('·') ? `«${s}»` : s

// Only complete capacities are interchangeable. Free space, limits and
// compound measurements must retain their original wording.
export function memorySize(text: string) {
  const match = /^([1-9]\d{0,3})\s*(гб|gb|тб|tb)$/iu.exec(text)
  if (match) return `${match[1]} ${/^(гб|gb)$/iu.test(match[2]!) ? 'ГБ' : 'ТБ'}`
}

// Lalafo's product category can be present in parameters even when the
// title is entirely seller-written. Never equate RAM or a unitless number
// with device storage, or use a computer's "Объём памяти" as its drive.
export function mobileDevice(title: string, params: Map<string, Fact>) {
  return params.has('тип планшета') || /^(?:планшет|телефон|смартфон|(?:Apple )?iPad|(?:Apple )?iPhone)(?:[ ,]|$)/iu.test(title)
}
export function mobileVolume(title: string, params: Map<string, Fact>) {
  const volume = params.get('объем памяти')
  if (volume && memorySize(volume.value) && mobileDevice(title, params)) return volume
}

export function detailFacts(c: Card, params: Map<string, Fact>): Fact[] {
  const facts = [...params.values()]
  const fields = [['Город', c.city], ['Год', c.year], ['Пробег', c.mileage], ['Двигатель', c.engine], ['Коробка передач', c.gearbox]] as const
  for (const [label, v] of fields) if (v != null && !facts.some(f => f.label === label) && safe(v)) facts.push({ label, value: String(v) })
  return facts
}
