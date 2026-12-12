import type { Spec, Track } from '../domain'
import { amount, button, control, esc, rich, unit, type Button } from './base'
import { cityName } from './service'

function frequency(n: number) {
  if (n === 1440) return 'раз в день'
  if (n === 60) return 'раз в час'
  return n % 1440 === 0 ? `раз в ${n / 1440} дн.` : n % 60 === 0 ? `раз в ${n / 60} ч` : `раз в ${n} мин`
}
function budget(s: Spec) {
  const lo = amount(s.priceMin), hi = amount(s.priceMax)
  if (lo == null && hi == null) return 'без ограничений'
  const bounds = lo != null && hi != null ? `${lo}–${hi}` : hi != null ? `до ${hi}` : `от ${lo}`
  return `${bounds} ${unit(s.budgetCurrency ?? 'KGS') ?? 'валюта не указана'}`
}
export function trackingDraft(spec: Spec, minutes: number, pro: boolean, token: string, step: 'review' | 'budget' | 'interval' = 'review', error = false, offerPro = false) {
  const btn = control('a', token), nav = [btn('‹ Назад', 'back'), btn('Отмена', 'cancel')]
  if (step === 'budget') return rich(`<h3>Какие цены отслеживать?</h3><p>${error ? 'Не удалось прочитать цену. ' : ''}Напишите, например: «до 20 000 сом», «до 400 $» или «5 000–20 000». Если не указать валюту, останется текущая: ${esc(unit(spec.budgetCurrency ?? 'KGS') ?? 'не указана')}.</p>`, [btn('Без ограничений', 'any')], nav)
  const faster = offerPro && !pro ? [[btn('Каждые 15 минут · Pro', 'fast')]] : []
  if (step === 'interval') return rich(`<h3>Как часто проверять?</h3><p>${error ? 'Такой интервал не подходит. ' : ''}Сейчас: ${frequency(minutes)}. Для другого интервала пришлите число минут от ${pro ? '15' : '1 440'} до 43 200.</p>`,
    [...(pro ? [btn('15 минут', 'm15'), btn('Раз в час', 'm60')] : []), btn('Раз в день', 'm1440')], ...faster, nav)
  const interval = minutes === 15 ? 'каждые 15 минут' : frequency(minutes)
  return rich(`<h3>Новые объявления</h3>${spec.budgetOverride ? '<p>Исходный запрос:</p>' : ''}<blockquote>${esc(spec.userWant)}</blockquote>` +
    `<p>${esc(cityName(spec.cityId))} · ${esc(budget(spec))}<br/>Проверять <b>${interval}</b>.</p>` +
    '<p>Пришлю только новые совпадения. Уже показанные варианты пропущу.</p>',
    [{...btn('Включить уведомления', 'enable'), style:'success'}],
    [btn('Изменить бюджет', 'budget'), btn('Частота', 'interval')], ...faster, [btn('Отмена', 'cancel')])
}
const batch = 10
export function trackingList(tracks: Track[], token: string, start = 0, mode: 'free' | 'offer' | 'pro' = 'free') {
  if (!Number.isSafeInteger(start) || start < 0 || start % batch || (start && start >= tracks.length)) throw new RangeError('Invalid watch list offset')
  const btn = control('t', token), end = Math.min(tracks.length, start + batch), rows: Button[][] = []
  let html = `<h3>Мои уведомления${tracks.length ? `: ${tracks.length}` : ''}</h3>`
  if (!tracks.length) html += '<p>Пока нет отслеживаемых запросов. Найдите товар и нажмите «Следить» под подборкой.</p>'
  else for (const t of tracks.slice(start, end)) {
    const original = [...t.userWant].slice(0, 180).join(''), label = original.length < t.userWant.length ? original + '…' : original
    const applied = t.effectiveMinutes ?? t.minutes
    const state = !t.enabled ? 'на паузе' : t.effectiveEnabled === false ? 'пауза до Pro' : frequency(applied)
    const savedInterval = t.effectiveEnabled === false || !t.enabled || applied !== t.minutes ? ` · в настройках ${frequency(t.minutes)}` : ''
    html += `<p><b>№ ${t.id} · ${esc(label)}</b><br/>${esc(cityName(t.cityId))} · ${esc(budget(t))}<br/>${state}${savedInterval}</p>`
    const active = t.enabled && t.effectiveEnabled && t.scheduleRevision !== undefined
    const suffix = tracks.length > 1 ? ` № ${t.id}` : ''
    if (active && mode === 'offer' && t.minutes >= 1440) {
      rows.push([{ ...btn(`Каждые 15 минут · Pro${suffix}`, `fast:${t.id}`), style:'primary' }])
    }
    if (active && mode === 'pro') rows.push([btn(`Изменить частоту${suffix}`, `frequency:${t.id}`)])
    rows.push([btn((t.enabled ? 'Пауза' : 'Возобновить') + suffix, `${t.enabled ? 'pause' : 'resume'}:${t.id}`), btn('Удалить' + suffix, `stop:${t.id}`)])
  }
  if (start > 0 || end < tracks.length) rows.push([...(start ? [btn('‹ Назад', `page:${start - batch}`)] : []), ...(end < tracks.length ? [btn('Дальше ›', `page:${end}`)] : [])])
  return { ...rich(html, ...rows), end }
}

export function trackingFrequency(track: Track, token: string, start: number) {
  const btn = control('t', token)
  const choices = [[15,'Каждые 15 минут'], [60,'Раз в час'], [1440,'Раз в день']] as const
  const rows: Button[][] = []
  for (const [minutes,label] of choices) {
    if (minutes === track.minutes) continue
    const action = btn(label, `m${minutes}:${track.id}`)
    rows.push([minutes === 15 ? { ...action, style:'primary' } : action])
  }
  const request = track.userWant.length > 180
    ? `<blockquote expandable><p>${esc(track.userWant)}</p></blockquote>`
    : `<blockquote>${esc(track.userWant)}</blockquote>`
  return rich(`<h3>Частота проверки · № ${track.id}</h3>${request}` +
    `<p>${esc(cityName(track.cityId))} · ${esc(budget(track))}<br/>Сейчас: <b>${frequency(track.minutes)}</b>.</p>` +
    '<p>Выберите новую частоту. Уже показанные объявления повторно не пришлю.</p>',
    ...rows, [btn('‹ Оставить как есть', `page:${start}`)])
}
export function trackingStop(track: Track, token: string) {
  return rich(`<h3>Удалить уведомление № ${track.id}?</h3><blockquote>${esc(track.userWant)}</blockquote><p>Новые объявления по этому запросу больше не будут приходить. Чтобы сделать перерыв, вернитесь в список и нажмите «Пауза».</p>`, [control('t', token)('Удалить уведомление', `confirm:${track.id}`)], [button('‹ В список', 'nav:track')])
}
