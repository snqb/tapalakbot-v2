import type { Spec, Track } from '../domain'
import { parseBudget } from '../market/budget'
import { amount, control, esc, rich, unit, type Button } from './base'
import { cityName } from './service'

export type TrackMode = 'free' | 'offer' | 'pro'
export type DraftSettings = { spec:Spec; minutes:number; directOnly:boolean; step:'review'|'budget'|'interval' }
function frequency(n: number) {
  if (n === 1440) return 'раз в день'
  if (n === 60) return 'раз в час'
  if (n === 15) return 'каждые 15 минут'
  return n % 1440 === 0 ? `раз в ${n / 1440} дн.` : n % 60 === 0 ? `раз в ${n / 60} ч` : `раз в ${n} мин`
}
export function budget(s: Spec) {
  const lo = amount(s.priceMin), hi = amount(s.priceMax)
  if (lo == null && hi == null) return 'без ограничений'
  const bounds = lo != null && hi != null ? `${lo}–${hi}` : hi != null ? `до ${hi}` : `от ${lo}`
  return `${bounds} ${unit(s.budgetCurrency ?? 'KGS') ?? 'валюта не указана'}`
}
export function watchTitle(spec: Spec) {
  if (!spec.budgetOverride && spec.priceMin == null && spec.priceMax == null) return spec.userWant
  const parsed = parseBudget(spec.userWant)
  if (!spec.budgetOverride && (parsed.mixed || parsed.priceMin !== (spec.priceMin ?? undefined) ||
      parsed.priceMax !== (spec.priceMax ?? undefined) || (parsed.currency && parsed.currency !== spec.budgetCurrency))) return spec.userWant
  return parsed.query || spec.queries.join(' / ')
}
function request(spec:Spec) {
  const title = watchTitle(spec)
  const text = esc(title)
  return title.length > 180 ? `<blockquote expandable><p>${text}</p></blockquote>` : `<blockquote>${text}</blockquote>`
}
function filters(spec:Spec, directOnly?:boolean) {
  return `${esc(cityName(spec.cityId))} · ${esc(budget(spec))}<br/>Объявления: <b>${directOnly ? 'только без оговорок' : 'в том числе с оговорками'}</b>`
}
function fitAction(directOnly?:boolean) {
  return directOnly ? 'Добавить варианты с оговорками' : 'Оставить только без оговорок'
}
function budgetPrompt(spec:Spec, error:boolean) {
  const currency = unit(spec.budgetCurrency ?? 'KGS') ?? 'не указана'
  return `<p>Сейчас: <b>${esc(budget(spec))}</b>.</p><p>${error ? 'Не удалось прочитать бюджет. ' : ''}Напишите сумму или диапазон: «до 400 $» или «5 000–20 000». Валюта по умолчанию: ${esc(currency)}.</p>`
}
export function trackingDraft(data:DraftSettings, pro:boolean, token:string, offerPro=false, error=false) {
  const {spec, minutes, step, directOnly} = data
  const btn = control('a',token), nav = [btn('‹ Назад','back'),btn('Отмена','cancel')]
  if (step === 'budget') return rich('<h3>Какие цены отслеживать?</h3>' + budgetPrompt(spec,error), [btn('Без ограничений','any')], nav)
  const faster = offerPro && !pro ? [[btn('Каждые 15 минут · Pro','fast')]] : []
  if (step === 'interval') return rich(`<h3>Как часто проверять?</h3><p>${error ? 'Такой интервал не подходит. ' : ''}Сейчас: ${frequency(minutes)}. Для другого интервала пришлите число минут от ${pro ? '15' : '1 440'} до 43 200.</p>`,
    [...(pro ? [btn('15 минут','m15'),btn('Раз в час','m60')] : []),btn('Раз в день','m1440')], ...faster, nav)
  return rich(`<h3>Новые объявления</h3>${request(spec)}` +
    `<p>${filters(spec,directOnly)}<br/>Проверка: <b>${frequency(minutes)}</b></p><p>Уже показанные объявления пропущу.</p>`,
    [{...btn('Включить уведомления','enable'),style:'success'}], [btn(fitAction(directOnly),'fit')],
    [btn('Изменить бюджет','budget'),btn('Частота','interval')], ...faster, [btn('Отмена','cancel')])
}

function status(t:Track) {
  const applied = t.effectiveMinutes ?? t.minutes
  const state = !t.enabled ? 'на паузе' : t.effectiveEnabled === false ? 'пауза до Pro' : frequency(applied)
  return state + (!t.enabled || t.effectiveEnabled === false || applied !== t.minutes ? ` · в настройках ${frequency(t.minutes)}` : '')
}
const checkedDate = new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Bishkek',day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})
export function trackingDetail(t:Track, token:string, mode:TrackMode, back?:number) {
  const btn = control('t',token), action = (label:string, op:string) => btn(label,`${op}:${t.id}`)
  const active = t.enabled && t.effectiveEnabled && t.scheduleRevision !== undefined
  const rows: Button[][] = [[action('Изменить бюджет','budget'),...(active && mode === 'pro' ? [action('Частота','frequency')] : [])],
    [action(fitAction(t.directOnly),'fit')], [action(t.enabled ? 'Пауза' : 'Возобновить',t.enabled ? 'pause' : 'resume'),action('Удалить','stop')]]
  if (active && mode === 'offer' && t.minutes >= 1440) rows.push([action('Каждые 15 минут · Pro','fast')])
  if (back !== undefined) rows.push([btn('‹ Все уведомления',`page:${back}`)])
  const checked = t.lastCheckedAt === undefined ? '' : `<p>Последняя проверка: ${checkedDate.format(t.lastCheckedAt)} (Бишкек).</p>`
  return rich(`<h3>Уведомление № ${t.id}</h3>${request(t)}` +
    `<p>${filters(t,t.directOnly)}<br/>Проверка: <b>${status(t)}</b></p>${checked}`, ...rows)
}
export function trackingEnabled(t:Track) {
  return rich(`<h3>Уведомления включены · № ${t.id}</h3>${request(t)}` +
    `<p>${filters(t,t.directOnly)}<br/>Проверка: <b>${status(t)}</b></p><p>Настройки — в /track.</p>`)
}
const batch = 5
export function trackingList(tracks:Track[], token:string, start=0, mode:TrackMode='free') {
  if (!Number.isSafeInteger(start) || start < 0 || start % batch || (start && start >= tracks.length)) throw new RangeError('Invalid watch list offset')
  if (tracks.length === 1) return {...trackingDetail(tracks[0],token,mode),end:1}
  const btn = control('t', token), end = Math.min(tracks.length,start+batch), rows:Button[][] = []
  let html = `<h3>Мои уведомления${tracks.length ? `: ${tracks.length}` : ''}</h3>`
  if (!tracks.length) html += '<p>Пока нет отслеживаемых запросов. Найдите товар и нажмите «Следить» под подборкой.</p>'
  for (let i=start; i<end; i++) {
    const t=tracks[i], label=watchTitle(t).replace(/^(.{80}).+$/su,'$1…')
    html += `<p><b>№ ${t.id} · ${esc(label)}</b><br/>${esc(cityName(t.cityId))} · ${esc(budget(t))}<br/>${status(t)}</p>`
    if ((i-start)%2 === 0) rows.push([])
    rows.at(-1)!.push(btn(`Открыть № ${t.id}`,`open:${t.id}`))
  }
  if (start || end<tracks.length) rows.push([...(start ? [btn('‹ Назад',`page:${start-batch}`)] : []), ...(end<tracks.length ? [btn('Дальше ›',`page:${end}`)] : [])])
  return {...rich(html,...rows),end}
}

export function trackingBudget(track:Track, token:string, error=false) {
  const btn = control('t',token)
  return rich(`<h3>Бюджет · № ${track.id}</h3>${request(track)}${budgetPrompt(track,error)}`,
    [btn('Без ограничений',`any:${track.id}`)], [btn('‹ Оставить как есть',`open:${track.id}`)])
}
export function trackingFrequency(track: Track, token: string) {
  const btn = control('t', token)
  const choices = [[15,'Каждые 15 минут'], [60,'Раз в час'], [1440,'Раз в день']] as const
  const rows: Button[][] = []
  for (const [minutes,label] of choices) {
    if (minutes === track.minutes) continue
    const action = btn(label, `m${minutes}:${track.id}`)
    rows.push([minutes === 15 ? { ...action, style:'primary' } : action])
  }
  return rich(`<h3>Частота проверки · № ${track.id}</h3>${request(track)}` +
    `<p>${esc(cityName(track.cityId))} · ${esc(budget(track))}<br/>Сейчас: <b>${frequency(track.minutes)}</b>.</p>` +
    '<p>Выберите новую частоту. Уже показанные объявления повторно не пришлю.</p>',
    ...rows, [btn('‹ Оставить как есть', `open:${track.id}`)])
}
export function trackingStop(track: Track, token: string) {
  const btn = control('t',token)
  return rich(`<h3>Удалить уведомление № ${track.id}?</h3>${request(track)}<p>Новые объявления по этому запросу больше не придут.</p>`,
    [btn('Удалить уведомление', `confirm:${track.id}`)], [btn('‹ Оставить как есть', `open:${track.id}`)])
}
