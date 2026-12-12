import type { Fact } from './facts'

const types: [string, RegExp][] = [
  ['Год', /^\d{4} г\.$/u], ['Объём двигателя', /^\d+(?:[.,]\d+)? л$/u],
  ['Коробка передач', /^(?:Автомат|Механика|Вариатор|Робот)$/iu],
  ['Топливо', /^(?:Бензин|Газ|Дизель|Гибрид|Электро|Газ-бензин \(ГБО\))$/iu],
  ['Кузов', /^(?:Седан|Универсал|Хэтчбек|Внедорожник|Кроссовер|Купе|Минивэн|Пикап|Лифтбек|Кабриолет|Фургон)$/iu],
]
export type Projection = { title: string; fields: string[]; model?: string; literals?: string[] }
export function projectTitle(title: string, facts: Map<string, Fact>, fields: string[]): Projection {
  const ordinary = { title, fields: title.split(', ') }
  const match = /^([\p{L}\p{M}\d]+(?:[ -][\p{L}\p{M}\d]+)*): (.+)$/u.exec(title)
  const model = facts.get('модель')?.value.toLowerCase()
  if (!match || !model || !match[1]!.toLowerCase().endsWith(' ' + model)) return ordinary
  const prefix = match[1]!.slice(0, -model.length - 1), brand = facts.get('марка')?.value
  if (brand ? prefix.toLowerCase() !== brand.toLowerCase() : !/^[\p{L}\p{M}\d-]+$/u.test(prefix)) return ordinary
  const literals: string[] = []
  let previous = -1
  for (const atom of match[2]!.split(', ')) {
    const index = types.findIndex(([, pattern]) => pattern.test(atom))
    if (index <= previous) return ordinary
    previous = index
    const field = types[index]![0], value = facts.get(field)?.value.toLowerCase(), s = atom.toLowerCase()
    if (!fields.includes(field) || !value || (value !== s && !(index === 0 && s === `${value} г.`))) literals.push(atom)
  }
  return { ...ordinary, model: match[1], literals }
}
const quantity = /^(?:\p{L}+ )?\d+(?:[.,]\d+)? ?[\p{L}%"]+$/u
const compact = (s: string) => quantity.test(s) || /^\p{Lu}[\p{L}\d/-]*(?: \d[\p{L}\d-]*)?$/u.test(s)
export function titleLayout(rows: Projection[]) {
  const first = rows[0]!, many = rows.length > 1
  if (first.model && many && rows.every(r => r.model === first.model) && rows.some(r => r.literals?.length)) {
    let common = first.literals!.filter(s => rows.every(r => r.literals!.includes(s)))
    if (common.length && rows.some(r => r.literals!.length === common.length)) common = common.slice(1)
    return { caption: first.model + (common.length ? ` · У всех: ${common.join(', ')}` : ''), shared: common.length > 0,
      labels: rows.map(r => r.literals!.filter(s => !common.includes(s)).join(', ') || r.model!) }
  }
  if (!first.model && many && rows.some(r => r.title !== first.title)) {
    let i = 0
    while (i < first.fields.length && compact(first.fields[i]!) && rows.every(r => r.fields[i] === first.fields[i])) i++
    if (i && rows.every(r => r.fields[i] && compact(r.fields[i]!)) && (quantity.test(first.fields[i - 1]!) || rows.every(r => quantity.test(r.fields[i]!))) && (i > 1 || /\p{L}.*\d/u.test(first.fields[0]!))) {
      const prefix = first.fields.slice(0, i).join(', ')
      return { caption: prefix, shared: false, labels: rows.map(r => r.title.slice(prefix.length + 2)) }
    }
  }
  return { caption: '', shared: false, labels: rows.map(r => r.model ? r.model + (r.literals!.length ? `: ${r.literals!.join(', ')}` : '') : r.title) }
}
