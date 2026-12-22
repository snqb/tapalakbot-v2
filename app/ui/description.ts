import type { Card } from '../domain'
import { repeats } from './brief'
import { memorySize, mobileDevice, parameters, requested, type Fact } from './facts'
import { titleOf } from './base'

// Presentation only. Never feed inferred fields back into selection, prices or seller data.
const unsafe = /[<>@\p{Cc}\p{Cf}]|(?:https?:|www\.|t\.me\/)|(?:\+?996|0\d{3})[\s()-]*\d(?:[\s()-]*\d){5}|\d{7,}|[$€₽]|(?:сом(?:ов)?|kgs|usd|доллар\p{L}*|цена|стоимость)(?!\p{L})/iu
const uncertain = /(?:^|[^\p{L}])(?:до|от|без|нет|не|но|только|либо|или|если|кроме|макс\p{L}*|вместо|поддерж\p{L}*|совместим\p{L}*|можно|опци\p{L}*|подходит|для|выбор|апгрейд|доплат\p{L}*|отдельно|куплю|ищу|обмен|аналог|up to|optional|except|not|without|supports?)(?!\p{L})|[?…]|\.\.\./iu
const issue = /(?:трещин|царапин|поврежд|дефект|неисправ|разбит|сломан|не работает|не включается|без заряд|только от сети|не держит|битый|нужен ремонт|отсутствует)/iu
const relevant = /(?:батаре|аккумулятор|гаранти|комплект|пробег|моточас|гигабит|двухдиапазон|wi[-‐‑]?fi|\d\s*(?:гб|тб|ггц|мгц|гц|вт|м²|км|мбит|гбит|ма[·⋅]?ч|gb|tb|ghz|hz|mbps|gbps|mah|дюйм|″))/iu
const supported = /^(?:модель|марка|бренд|процессор|cpu|проц|видеокарта|gpu|оперативная память|озу|ram|оперативка|ssd|hdd|накопитель|память|экран|дисплей|диагональ|разрешение|частота|скорость|порты|диапазон|wi-?fi|связь|камеры?|аккумулятор|батарея|комплектация|в комплекте|гарантия|цвет|размер|материал|мощность|объ[её]м|вес|пробег|год(?: выпуска)?|двигатель|коробка передач|привод|топливо|кузов|этаж|площадь|район|залог)$/iu
const modelCode = /(?:[a-z][\w-]*\d|\d[\w-]*[a-z]|[a-z]{2,}\s+\d)/iu
const capacity = '(\\d{1,4}(?:[.,]\\d+)?\\s*(?:[гт]б|[gt]b)(?:\\s+ddr[345])?)'
const memory = '(озу|ram|оперативка|оперативная память|ssd|hdd|накопитель)'
const sizeFirst = new RegExp(`^${capacity}\\s+${memory}$`, 'iu')
const typeFirst = new RegExp(`^${memory}\\s+${capacity}$`, 'iu')
const cpu = /^(?:(?:intel\s+)?(?:core\s+)?i[3579][ -]?\d{3,5}[a-z]{0,3}|(?:amd\s+)?ryzen\s+[3579]\s+\d{4}[a-z]{0,3}|apple m\d(?: pro| max| ultra)?)$/iu
const gpu = /^(?:(?:nvidia\s+)?(?:geforce\s+)?(?:rtx|gtx)\s*\d{3,4}(?:\s*ti)?|(?:amd\s+)?(?:radeon\s+)?rx\s*\d{3,4}(?:\s*xt)?)$/iu

// A bundle can come from structured parameters or a whole list of bullets,
// neither of which has necessarily passed the single-line qualifier checks.
export function canFoldKit(value: string) {
  return !uncertain.test(value) && !issue.test(value) &&
    !/(?:потерян|утерян|разряд|нерабоч|сломал|повреж|отсутств|неполный|broken|missing|damaged)/iu.test(value)
}

function pair(text: string): [string, string] | undefined {
  const tagged = /^([\p{L} -]{2,32}?)\s*(?:[:：=]|\s[–—-])\s*(.+)$/u.exec(text)
  if (tagged && supported.test(tagged[1]!)) return [tagged[1]!, tagged[2]!]
  const a = typeFirst.exec(text), b = sizeFirst.exec(text)
  if (a) return [a[1]!, a[2]!]
  if (b) return [b[2]!, b[1]!]
  if (cpu.test(text)) return ['Процессор', text]
  if (gpu.test(text)) return ['Видеокарта', text]
  if (/^\d{1,2}(?:[.,]\d+)?\s*(?:″|"|дюйм\p{L}*)(?:\s+.+)?$/iu.test(text)) return ['Экран', text]
}

// Some sellers put the whole configuration on one line. Only consume an
// unambiguous suffix of complete atoms, never arbitrary numbers in a sentence.
const atom = /\s+(?=(?:i[3579][ -]?\d{3,5}|(?:amd\s+)?ryzen\s+[3579]\s+\d|(?:ssd|hdd|ram|озу)\s+\d|\d{1,4}\s*(?:[гт]б|[gt]b)\s+(?:озу|ram)))/iu
function components(line: string) {
  const source = line.replace(/\.$/u, '')
  const parts: string[] = []
  let start = 0
  for (const token of source.matchAll(/\([^()]*\)|(?:[,;|·]|\s\/)(?:\s+|(?=\p{L}))/gu)) {
    if (token[0].startsWith('(')) continue
    parts.push(source.slice(start, token.index))
    start = token.index + token[0].length
  }
  parts.push(source.slice(start))
  return parts.flatMap(part => {
    if (pair(part)) return [part]
    const pieces = part.split(atom)
    if (pieces.length < 2) return [part]
    const head = pieces[0]!, prefix = /(?:intel\s+)?core$/iu.exec(head)
    if (prefix && cpu.test(`${prefix[0]} ${pieces[1]}`)) {
      pieces[1] = `${prefix[0]} ${pieces[1]}`
      pieces[0] = head.slice(0, prefix.index).trim()
      if (!pieces[0]) pieces.shift()
    }
    return pieces.slice(1).every(pair) ? pieces : [part]
  })
}

function identity(line: string) {
  const text = line.replace(/^(?:продаю|продам|продаётся|продается|сатылат|модель)\s+/iu, '')
  if (text.length > 80 || !modelCode.test(text) || !/^[\p{L}\d][\p{L}\d +.()/"″‐‑,-]+$/u.test(text)) return
  if (/[(),]/u.test(text) && !/^[^,()]*\([^()]+\)[^,()]*$/u.test(text)) return
  if (/^(?:wi-?fi|гарантия|пробег|экран|дисплей|память|версия|скидка|доставка|батарея|телефон для связи)(?!\p{L})/iu.test(text)) return
  if (/^(?:заряд\p{L}*|чехол|кабель|в комплекте|адаптер|ремонт|запчасти|под|как|на)\s/iu.test(text)) return
  return text
}

const bullet = /^\s*[-*•–—]\s+/u
const kitHeader = /^(?:в комплекте|комплектация)(?: по фото)?\s*[:：]$/iu
const kitLine = /^(?:в комплекте|комплектация)( по фото)?(?:\s*[:：–—-]\s*|\s+)(.+)$/iu
const continuation = /^(?:но|если|однако|кроме|за исключением|только|при условии|за доплату|отдельно)(?!\p{L})/iu

// Never interpret a bundled accessory's specs as specs of the main item.
// Consume the whole list even when it is too long or unsafe to quote.
function kitList(lines: string[], start: number) {
  let end = start
  let text = ''
  while (end + 1 < lines.length) {
    const line = lines[end + 1]!
    if (!line.trim() && !text) { end++; continue }
    if (!bullet.test(line)) break
    if (text.length <= 220) text += (text ? '; ' : '') + line.replace(bullet, '').trim()
    end++
  }
  const next = lines[end + 1]?.trim() ?? ''
  if (continuation.test(next) || text.length > 220 || unsafe.test(text)) return { end }
  return { end, text }
}

function detailPriority(text: string) {
  if (/^(?:с (?:поддержкой|коробкой|зарядкой|чехлом)|есть (?:блок питания|зарядка|чехол|коробка))/iu.test(text)) return 3
  if (/\d|(?:час|минут|цикл)/iu.test(text)) return 2
  return 1
}

function sellerFacts(card: Card, mobile: boolean) {
  const facts = new Map<string, Fact>(), conflicts = new Set<string>()
  let lead: string | undefined, detail: string | undefined, defect: string | undefined
  let memoryConflict: string | undefined
  let priority = 0
  function consider(text: string) {
    const score = detailPriority(text)
    if (score > priority && !repeats(card.title, text)) {
      detail = text
      priority = score
    }
  }
  const lines = card.desc.trim().split(/\r?\n|(?<=[.!?])\s+(?=[\p{Lu}])/u)
  function add([name, value]: [string, string]) {
    const [key] = requested([name])
    if (!key || conflicts.has(key) || value.length > (key === 'комплектация' ? 220 : 72) || !/[\p{L}\d]/u.test(value)) return
    const prior = facts.get(key)
    if (prior && prior.value.toLowerCase() !== value.toLowerCase()) {
      if (mobile && key === 'память') {
        const size = memorySize(value)
        if (size && size === memorySize(prior.value)) return
        memoryConflict = `В описании указано: «${prior.label}: ${prior.value}» и «${name}: ${value}»`
      }
      facts.delete(key)
      conflicts.add(key)
    } else facts.set(key, {label: key === key.toLowerCase() ? name : key, value})
  }
  let optional = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.replace(/^[\s\p{So}\p{Sk}\uFE0F•·–—*-]+/u, '').trim()
    // A section heading can qualify several bullets, not just the next one.
    if (!line || /^(?:характеристики|установлено|в комплекте|комплектация)\s*[:：]$/iu.test(line)) optional = false
    if (/^(?:варианты|на выбор|за доплату|дополнительно|совместим\p{L}*|поддерж\p{L}*|можно установить)\s*[:：]?$/iu.test(line)) optional = true
    if (optional) continue
    if (kitHeader.test(line)) {
      const kit = kitList(lines, i)
      if (kit.text) add(['Комплектация', /по фото/iu.test(line) ? `по фото: ${kit.text}` : kit.text])
      i = kit.end
      continue
    }
    if (!line || unsafe.test(line)) continue
    const next = lines[i + 1]?.trim()
    if (next && continuation.test(next)) continue
    if (/^(?:аккумулятор|батарея)\s*[:：]$/iu.test(line) && next && /^состояние:\s*(?:100|\d{1,2})\s*%$/iu.test(next)) {
      add(['Состояние аккумулятора', next.slice(next.indexOf(':') + 1).trim()])
      i++
      continue
    }
    if (/[,:;–—-]$/u.test(line)) continue
    const kit = kitLine.exec(line)
    if (kit && line.length <= 160 && !uncertain.test(line)) {
      add(['Комплектация', kit[1] ? `по фото: ${kit[2]}` : kit[2]!])
      continue
    }
    if (/^есть (?:блок питания|зарядка|чехол|коробка)/iu.test(line) && line.length <= 100 && !uncertain.test(line)) {
      consider(line)
      continue
    }
    if (issue.test(line)) {
      if (line.length <= 100 && !repeats(card.title, line)) {
        if (/(?:без (?:царапин|дефектов|повреждений)|защит\p{L}* от царапин)/iu.test(line)) consider(line)
        else defect ??= line
      }
      continue
    }
    // Keep the seller's qualification intact. A supported feature or an
    // accessory is part of the wording, not an installed specification.
    if (!i && line.length <= 80) {
      const withExtra = /^(.+?)\s+с\s+(поддержкой|коробкой|зарядкой|чехлом)(?!\p{L})/iu.exec(line)
      const name = withExtra && identity(withExtra[1]!)
      if (withExtra && name && !uncertain.test(name) && !uncertain.test(line.slice(withExtra[0].length))) {
        lead = name
        consider(line.slice(withExtra[1]!.length).trim())
        continue
      }
    }
    if (uncertain.test(line) || line.length > 200) continue
    // A whole, labelled total only. Keep any available-space qualification
    // with it; an unlabelled number or a separate option is not a total.
    const storage = mobile && /^(?:объ[её]м памяти|память)(?:\s*[:：]\s*|\s+)(\d+\s*(?:[гт]б|[gt]b))(?:, (доступно (?:~|около )?\d+(?:[.,]\d+)?\s*(?:[гт]б|[gt]b)))?\.?$/iu.exec(line)
    if (storage && memorySize(storage[1]!)) {
      add(['Память', storage[1] + (storage[2] ? ` (${storage[2]})` : '')])
      continue
    }
    const parts = components(line)
    const pairs = parts.map(pair)
    if (!i && !pairs[0]) {
      if (pairs.slice(1).every(Boolean) || parts.slice(1).every(s => relevant.test(s))) lead = identity(parts[0]!)
    }
    // A comma can introduce a qualification. Split only complete lists of known fields.
    if (pairs.every(Boolean) || (lead && !i && pairs.slice(1).every(Boolean))) {
      for (const hit of pairs) if (hit) add(hit)
    } else {
      const whole = pair(line)
      if (whole) add(whole)
      else if ((i || !lead) && line.length <= 80 && relevant.test(line)) consider(line)
    }
  }
  if (conflicts.has('модель')) lead = undefined
  if (priority === 1 && facts.has('комплектация')) detail = undefined
  return { facts, lead, detail, defect, memoryConflict }
}

const category = /^(?:планшет|ноутбук|ультрабук|телевизор|монитор|телефон|смартфон|роутер|маршрутизатор|компьютер|системный блок|принтер|стиральная машина|холодильник|фотоаппарат|видеокарта|наушники|велосипед)$/iu

function displayName(card: Card, params: Map<string, Fact>, lead?: string) {
  const title = card.title.trim(), name = params.get('модель')?.value ?? lead
  const original = { title:titleOf(card), attributes:'' }
  if (!name || repeats(title, name) || unsafe.test(name) || uncertain.test(name)) return original
  const short = title.replace(/^(?:продам|продаю|продаётся|продается)\s+/iu, '')
  const [kind, ...attributes] = short.split(', ')
  // Keep distinguishing source attributes next to the link, including
  // conflicting values, even when the feed uses a category for the title.
  if (category.test(kind!) && modelCode.test(name)) {
    const remaining = attributes.filter(s => {
      if (repeats(name, s)) return false
      const capacity = /^память (\d+)\s*([гт]б|[gt]b)$/iu.exec(s)
      if (!capacity) return true
      return !new RegExp(`(?:^|\\s)на\\s+${capacity[1]}\\s*${capacity[2]}(?!\\p{L})`, 'iu').test(name)
    })
    return { title:name, attributes:remaining.join(' · ') }
  }
  if (!short || /^(?:объявление|продам|продаю|продается|продаётся)$/iu.test(short) || repeats(name, short)) return {title:name, attributes:''}
  if (short.length <= 32 && /^[\p{L} -]+$/u.test(short) && !issue.test(short) && !uncertain.test(short)) return {title:`${short} · ${name}`, attributes:''}
  return original
}

export function displayFacts(card: Card) {
  const params = parameters(card)
  const { facts, lead, detail, defect, memoryConflict } = sellerFacts(card, mobileDevice(card.title, params))
  if (params.has('модель') && facts.has('модель') && !repeats(params.get('модель')!.value, facts.get('модель')!.value)) {
    return { params, title:titleOf(card), fullTitle:titleOf(card), attributes:'', detail, defect, memoryConflict }
  }
  for (const [key, fact] of facts) {
    if (!params.has(key)) params.set(key, fact)
  }
  const {title, attributes} = displayName(card, params, lead)
  const fullTitle = attributes ? `${title} · ${attributes}` : title
  return { params, title, fullTitle, attributes, detail, defect, memoryConflict, sellerMemory:facts.get('память') }
}
