import { REFERRAL_CAP } from '../commerce/schema'
import { button, esc, view, webUrl } from './base'

export const example = 'Ноутбук для учёбы в Бишкеке до 25 000 сом, 16 ГБ оперативной памяти'

export function start(name?: string, quickSearch = true, referred = false) {
  return view(`<h2>Что ищем${name?.trim() ? ', ' + esc(name.trim()) : ''}?</h2>` +
    (referred ? `<p>Вы по приглашению. Когда найдётся хотя бы одно объявление, вы и друг получите <b>по 3 поиска</b>. Бонус действует для первых ${REFERRAL_CAP} друзей с подборкой.</p>` : '') +
    '<p>Напишите товар, город и бюджет. Я сравню объявления на Lalafo и отмечу, что уточнить у продавца.</p>' +
    `<blockquote>${example}</blockquote>` +
    (quickSearch ? '<p>Кнопка запустит этот запрос. Он займёт 1 поиск из лимита.</p>' : ''),
    ...(quickSearch ? [[{ ...button('Найти такие ноутбуки', 'nav:example'), style:'primary' as const }]] : []),
    [button('Как искать', 'nav:help'), button('Избранное', 'nav:saved')],
    [button('Тарифы и лимиты', 'nav:pro'), button('Пригласить', 'nav:invite')])
}
export function help() {
  return view('<h2>Как искать на Lalafo</h2><p>Напишите запрос своими словами. Потом можно уточнить: «только в Оше» или «дешевле 15 000 сом».</p><p><b>В подборке</b> нажмите на номер, чтобы открыть фото, перейти к продавцу или сохранить объявление. «Порядок» меняет сортировку, а «Следить» открывает настройки уведомлений.</p><p>/saved — сохранённые объявления<br/>/track — отслеживаемые запросы<br/>/prices — цены объявлений<br/>/city — город поиска<br/>/reset — начать поиск заново</p><p>/pro — тарифы · /invite — пригласить друга<br/>/terms — условия · /paysupport — вопросы об оплате</p>', [button('Сохранённые', 'nav:saved'), button('Мои уведомления', 'nav:track')])
}
const available = (stars?: number | null): stars is number => typeof stars === 'number' && Number.isSafeInteger(stars) && stars > 0
const allowances = '<table striped><tr><th align="left">Тариф</th><th>Бесплатно</th><th>Pro</th></tr>' +
  '<tr><td>Поисков в день</td><td>3</td><td><b>30</b></td></tr>' +
  '<tr><td>Подписок</td><td>1</td><td><b>10</b></td></tr>' +
  '<tr><td>Проверка</td><td>Раз в день</td><td>От 15 мин</td></tr></table>'
export function pro(stars?: number | null, activeUntil?: string, remaining?: number, invites = 0) {
  const status = activeUntil ? `<p>Pro до <b>${esc(activeUntil)}</b>.</p>` : ''
  const balance = remaining === undefined ? '' : remaining === 0
    ? '<p><b>Лимит исчерпан.</b> Новый лимит — в полночь по Бишкеку.</p>'
    : `<p>Осталось поисков: <b>${remaining}</b>. Лимит обновится в полночь по Бишкеку.</p>`
  const offer = available(stars) ? `<b>${stars} Stars за 30 дней.</b> Без автопродления.` : 'Покупка Pro сейчас недоступна.'
  const action = activeUntil ? 'Продлить' : 'Условия Pro'
  return view(`<h2>Tapalak Pro</h2>${status}${balance}${allowances}<p>${offer}</p>`,
    ...(available(stars) ? [[{ ...button(`${action} · ${stars} Stars`, 'nav:terms'), style:'primary' as const }]] : []),
    [button(invites < REFERRAL_CAP ? 'Пригласить друга · +3 поиска' : 'Мои приглашения', 'nav:invite')])
}
export function terms(stars?: number | null, watch: boolean | 'saved' = false) {
  const price = available(stars)
    ? `<b>${stars} Telegram Stars за 30 дней.</b> Один платёж, без автопродления.`
    : 'Продажа Pro сейчас отключена. Счёт выставить нельзя.'
  const context = !watch || !available(stars) ? '' : watch === 'saved'
    ? '<p>Частота останется прежней. В течение 30 минут после открытия условий можно перейти из квитанции к выбору новой частоты. Позже — через /track.</p>'
    : '<p>В течение 30 минут после открытия условий можно вернуться к запросу из квитанции. Уведомления включите сами.</p>'
  return view(`<h2>Условия Pro</h2><p>${price}</p>${context}` +
    '<p>30 поисков в день и до 10 подписок. Новые объявления можно проверять каждые 15 минут. Срок начнётся после оплаты или добавится к действующему Pro.</p>' +
    '<p>Пустая подборка считается поиском. Сбой или отмена не расходуют лимит. Когда Pro закончится, для новых подписок снова действует лимит: одна проверка в день по одному запросу.</p>' +
    '<p>Вы платите за поиск, а не за товар. Результат не гарантирован. Наличие и цену уточняйте у продавца на Lalafo.</p>' +
    '<p>Оплата и возврат: /paysupport.</p>',
    ...(available(stars) ? [[{ ...button(`Принимаю · счёт на ${stars} Stars`, 'pay:accept'), style:'success' as const }]] : []),
    [button('К тарифам', 'nav:pro'), button('Поддержка', 'nav:paysupport')])
}
export function returning() {
  return view('<h3>Вы уже пользуетесь TapalakBot</h3><p>Ваш поиск сохранён. Новая ссылка не меняет ранее принятое приглашение. Продолжите поиск или напишите, что найти.</p>',
    [button('Избранное', 'nav:saved'), button('Уведомления', 'nav:track')])
}
export function paySupport(contact?: string) {
  const who = contact?.trim()
  const target = who && (/^@[A-Za-z0-9_]{5,32}$/.test(who) ? `https://t.me/${who.slice(1)}` : webUrl(who) ? who : null)
  return view('<h2>Вопрос об оплате</h2><p>Найдите квитанцию за Pro в истории Telegram Stars. Для проверки оплаты или запроса возврата понадобятся дата, сумма и номер операции. Не отправляйте данные карты и коды из сообщений.</p>' + (target ? `<p><a href="${esc(target)}">Написать в поддержку</a></p>` : '<p>Откройте платёж в истории Stars, чтобы посмотреть его данные.</p>'))
}
export const cities: Record<number, string> = { 103184: 'Бишкек', 103185: 'Ош', 103202: 'Каракол', 103199: 'Джалал-Абад', 103203: 'Нарын', 103207: 'Талас', 103206: 'Баткен' }
export function cityName(id?: number | null) { return id == null ? 'Весь Кыргызстан' : cities[id] ?? `Город Lalafo № ${id}` }
export function city(selected?: number | null) {
  const ids = [103184, 103185, 103202, 103199, 103203, 103207, 103206]
  const controls = ids.map(id => button((selected === id ? '✓ ' : '') + cityName(id), `city:${id}`))
  return view(`<h3>Где искать?</h3><p>Сейчас: ${esc(cityName(selected))}.</p>`, [button((selected == null ? '✓ ' : '') + cityName(null), 'city:all')], controls.slice(0, 2), controls.slice(2, 4), controls.slice(4))
}
