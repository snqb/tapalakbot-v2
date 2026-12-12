import type { Fact } from './facts'

// Compare whole words, not substrings: 8 GB isn't a duplicate of 128 GB.
function words(text: string) {
  return ' ' + text.toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}\d²]+/gu, ' ').trim() + ' '
}
export function repeats(title: string, text: string) {
  return words(title).includes(words(text))
}

const district = /^(?:район(?: .+)?|микрорайон|местоположение|локация|ориентир)$/iu
const property = /(?:офис|кабинет|помещени|квартир|аренд[ауые]|м²)/iu
const priority = /^(?:площадь|этаж|срок аренды|тип аренды|залог|депозит|коммунальные услуги|пробег|год|озу|накопитель|процессор|диагональ|объём памяти|память|размер|материал|ёмкость аккумулятора)(?: |$)/iu
const irrelevant = /^(?:город|состояние|категория|подкатегория|тип объявления|тип предложения|тип сделки|просмотры|пользователь|продавец|дата публикации)$/iu

/** Choose a source fact that adds to the linked title. City is particularly
 * useful for a nationwide property search, even when no district is supplied. */
export function brief(title: string, facts: Fact[], rental: boolean, quote?: string) {
  const city = facts.find(f => f.label === 'Город')?.value
  const area = facts.find(f => district.test(f.label) && f.value !== '—' && !repeats(title, f.value))
  const place = rental || property.test(title) || !!area
  const town = city && !repeats(title, city) ? city : undefined
  if (area) {
    if (area.label === 'Район Бишкека' && city && city !== 'Бишкек') return `${city} · ${area.label}: ${area.value}`
    const location = town ?? (area.label === 'Район Бишкека' && !city ? 'Бишкек' : undefined)
    return location && !repeats(area.value, location) ? `${location} · ${area.value}` : area.value
  }
  let other: string | undefined
  for (const { label, value } of facts) {
    if (irrelevant.test(label) || district.test(label) || value === '—' || label.length + value.length > 52 || repeats(title, value)) continue
    const text = `${label}: ${value}`
    if (priority.test(label)) return place && town ? `${town} · ${text}` : text
    other ??= text
  }
  const detail = quote ?? other
  if (place && town && detail && !repeats(detail, town)) return `${town} · ${detail}`
  return detail ?? town
}

// Lalafo's structured office headings put a list of suggested businesses
// before the area. Reorder only known atoms; never split arbitrary seller prose.
const office = /^Сдаю (Офис целиком|Офисный кабинет|Часть офиса): (.+)$/u
const use = /^(?:Колл-центр|Нотариус|Банковское отделение|IT-компания|Охранное агентство|Фотостудия|Авиакасса)$/u
const feature = /^(?:С ремонтом|Первая линия|С отдельным (?:входом|санузлом)|С юридическим адресом|С системой безопасности|С высокими потолками|С парковкой|В (?:бизнес центре|частном доме|жилом комплексе|административном здании|торговом центре)|С грузовым лифтом|пандусом)$/u
export function officeTitle(title: string) {
  const match = office.exec(title)
  if (!match) return
  const parts = match[2]!.split(', ')
  const size = parts.findIndex(v => /^\d+(?:[.,]\d+)? м²$/u.test(v))
  if (size < 0 || !parts.slice(0, size).every(v => use.test(v))) return
  const features = parts.slice(size + 1)
  if (!features.every(v => feature.test(v))) return
  const prominent = features.find(v => v === 'С отдельным входом') ?? features.find(v => v.startsWith('В ')) ?? features[0]
  const extras = [...parts.slice(0, size), ...features.filter(v => v !== prominent)]
  if (!extras.length) return
  return {
    label: `Сдаю ${match[1]!.toLowerCase()}, ${parts[size]}` + (prominent ? `, ${prominent.toLowerCase()}` : ''),
    extra: extras.join(', '),
  }
}
