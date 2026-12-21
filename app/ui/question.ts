import type { Match } from '../domain'
import type { Fact } from './facts'

// Only fixed phrases go to the clipboard. A field name, listing, recommendation
// or original search may contain private information or instructions.
const questions = new Map([
  ['ОЗУ', 'Сколько оперативной памяти установлено сейчас?'],
  ['Процессор', 'Какая точная модель процессора?'],
  ['Накопитель', 'Какой накопитель установлен и какой у него объём?'],
  ['SSD', 'Есть ли SSD и какого он объёма?'],
  ['Видеокарта', 'Какая видеокарта установлена?'],
  ['Диагональ', 'Какая диагональ экрана?'],
  ['модель', 'Можете прислать фото маркировки с точной моделью?'],
  ['память', 'Можете показать на фото общий объём памяти в настройках устройства?'],
  ['состояние аккумулятора', 'Какое сейчас состояние аккумулятора? Можете показать на фото?'],
  ['комплектация', 'Что входит в комплект?'],
  ['размер', 'Подскажите точный размер?'],
  ['размер рамы', 'Какой размер рамы?'],
  ['Пробег', 'Можете прислать фото текущего пробега на приборной панели?'],
  ['Год', 'Какой год выпуска по документам?'],
  ['Коробка передач', 'Какая коробка передач установлена?'],
  ['Привод', 'Какой у машины привод?'],
  ['Объём двигателя', 'Какой объём двигателя?'],
  ['площадь', 'Какая общая площадь?'],
  ['залог', 'Нужен ли залог и сколько он составляет?'],
])

function conditionQuestion(card: Match, defect?: string) {
  if (defect && /^(?:(?:прода[её]тся |в комплекте )?без заряд(?:ки|ного устройства)|блок питания отсутствует)[.!]?$/iu.test(defect)) {
    return 'Какую зарядку взять с собой, чтобы проверить устройство на месте?'
  }
  if (card.decision.condition === 'damaged') {
    if (defect && /^(?:есть |небольшая )?трещина(?: на [\p{L} -]+)?[.!]?$/iu.test(defect)) {
      return 'Можете прислать крупное фото трещины? Она влияет на работу?'
    }
    return 'Что именно повреждено и как это влияет на работу?'
  }
  if (card.decision.condition === 'unknown') return 'В каком состоянии? Есть ли дефекты?'
}

export function sellerQuestion(card: Match, fields: string[], facts: Fact[], defect?: string) {
  const { risk } = card.decision
  if (risk === 'rental_period_missing' || card.budgetTextEvidence) {
    return 'Здравствуйте! Сколько стоит аренда всего помещения, за какой срок и какие расходы оплачиваются отдельно?'
  }
  const parts: string[] = []
  if (risk === 'suspicious') parts.push('Можно всё осмотреть на месте до оплаты, без предоплаты?')
  if (card.price == null || !card.currency?.trim()) parts.push('Подскажите актуальную цену и валюту?')
  const condition = conditionQuestion(card, defect)
  if (condition && parts.length < 2) parts.push(condition)
  const known = (label: string) => facts.some(f => f.label.toLowerCase() === label.toLowerCase() && f.value !== '—')
  for (const field of fields) {
    if (parts.length === 2) break
    if (known(field) || (field === 'Накопитель' && (known('SSD') || known('HDD')))) continue
    if (field === 'комплектация' && /(?:с (?:чехлом|коробкой|зарядкой)|в комплекте|комплектация)/iu.test(card.desc)) continue
    if (field === 'память' && /(?:^|, )память \d+\s*(?:гб|gb|тб|tb)(?:, |$)/iu.test(card.title)) continue
    const question = questions.get(field)
    if (question) parts.push(question)
  }
  if (parts.length) return `Здравствуйте! ${parts.join(' ')}`
}
