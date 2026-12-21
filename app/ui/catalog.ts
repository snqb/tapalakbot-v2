import type { Match, Results, Spec } from '../domain'
import { control, esc, fitsRich, link, rich, view, webUrl, type Button, type View } from './base'
import { requested } from './facts'
import { FirstPhotos } from './gallery'
import { budget, watchTitle } from './tracks'
import { legacyRow, project, table } from './table'

export type Sort = 'asc' | 'desc' | 'fit'
const modes: Record<Sort, string> = { asc: 'Сначала дешевле', desc: 'Сначала дороже', fit: 'По соответствию' }
const sortLabel: Record<Sort, string> = { asc: 'Цена ↑', desc: 'Цена ↓', fit: 'По соответствию' }
function counts({ collection: c, selection: s }: Results) {
  const facts = [`Собрано: ${c.raw}`]
  if (s.screenedCount) facts.push(`сопоставлено с запросом: ${s.screenedCount}`)
  facts.push(`подробно проверено: ${s.inputCount}`)
  if (s.photoCount) facts.push(`из них с анализом фото: ${s.photoCount}`)
  facts.push(`подходят под запрос: ${s.acceptedCount}`, `отклонено: ${s.rejectedCount}`)
  if (s.uncertainCount) facts.push(`требуют проверки: ${s.uncertainCount}`)
  if (c.fxUnavailableSkipped) facts.push(`без курса не проверено: ${c.fxUnavailableSkipped}`)
  if (c.truncated) facts.push('сбор ограничен')
  if (c.failedQueries) facts.push('часть запросов к площадке не выполнена')
  return `<details><summary>Как отбирали</summary><p>${facts.join(' · ')}.</p></details>`
}
export function emptyResult(results: Results, token: string) {
  return view(`<h3>Пока нет подходящих объявлений</h3><p>Из проверенных вариантов ни один не подошёл. Можно изменить запрос или следить за новыми объявлениями.</p>${counts(results)}`, [control('r', token)('🔔 Следить за запросом', 'bell')])
}
export type CatalogPage = View & {
  end: number
  tableHtml?: string
  gallery?: (step:number, cached:number) => { html:string; photos:number; complete:boolean }
}
/** cards is the entire sorted fit group; returned end is a local, exclusive cursor. */
export function page(cards: Match[], start: number, offset: number, token: string, results: Results, sort: Sort, menu: boolean, back: boolean, legacy = false): CatalogPage {
  if (!Number.isSafeInteger(start) || start < 0 || start >= cards.length || !Number.isSafeInteger(offset) || offset < 0) throw new RangeError('Invalid group cursor')
  const fields = requested(results.spec.compareBy), first = start + offset + 1, label = cards[start]!.decision.fit === 'direct' ? 'Подходят под запрос' : 'С оговорками'
  const header = (n: number) => `<b>${label}: ${cards.length}</b>${start > 0 || n < cards.length ? ` · № ${first}${n === 1 ? '' : '–' + (first + n - 1)}` : ''} · ${sortLabel[sort]}`
  const btn = control('r', token)
  const controls = (n: number) => {
    const rows: Button[][] = [Array.from({ length: Math.min(n, 5) }, (_, i) => btn(`№ ${first + i}`, `n:${first + i}`))]
    if (back || start + n < cards.length) rows.push([...(back ? [btn('‹ Назад', 'back')] : []), ...(start + n < cards.length ? [btn('Дальше ›', 'next')] : [])])
    if (menu) for (const mode of ['asc', 'desc', 'fit'] as const) rows.push([btn((mode === sort ? '✓ ' : '') + modes[mode], mode)])
    rows.push([btn(menu ? 'Скрыть порядок' : 'Порядок', 'menu'), btn('🔔 Следить', 'bell')])
    return rows
  }
  const suffix = legacy ? '' : counts(results)
  const hint = (n: number) => n > 5 ? 'Чтобы открыть карточку, пришлите её номер.' : ''
  // No binary search: a longer prefix can *introduce* a common title and shrink the page.
  // Bound the search with costs that no layout can remove (URL and minimum row structure).
  let tags = 0, bytes = Buffer.byteLength(suffix)
  const rows = []
  const photos = legacy ? undefined : new FirstPhotos()
  for (let i = start; i < cards.length; i++) {
    const c = cards[i]!, hasLink = webUrl(c.url)
    tags += 4 + Number(hasLink)
    bytes += hasLink ? Buffer.byteLength(esc(c.url)) : 0
    if (legacy ? bytes > 4096 : tags > 499 || bytes > 32767) break
    if (photos && !photos.add(c, i + offset + 1)) break
    rows.push(project(c, fields, i + offset + 1, !!results.spec.rentalCategory))
  }
  if (legacy) {
    const lines: string[] = []
    let best = 0, length = 0
    for (const row of rows) {
      const line = legacyRow(row, fields), n = lines.length + 1, info = hint(n)
      const lead = header(n) + '\n\n', foot = info ? '\n\n' + info : ''
      length += Buffer.byteLength(line) + (lines.length ? 2 : 0)
      // The final row may remove the header range; do not stop on an oversized nonfinal header alone.
      if (length > 4096) break
      lines.push(line)
      if (length + Buffer.byteLength(lead + foot) <= 4096) best = n
    }
    if (best) {
      const info = hint(best), html = `${header(best)}\n\n${lines.slice(0, best).join('\n\n')}${info ? '\n\n' + info : ''}`
      return { ...view(html, ...controls(best)), end: start + best }
    }
  } else {
    for (let n = rows.length; n; n--) {
      const info = hint(n)
      const body = table(n === rows.length ? rows : rows.slice(0, n), fields, header(n)) + (info ? `<p>${info}</p>` : '')
      const last = first + n - 1
      const gallery = photos!.through(last, n).html
      const html = body + gallery + suffix
      if (fitsRich(html)) {
        const result = { ...view(html, ...controls(n)), end: start + n }
        if (!gallery) return result
        // Plan against the final document. Every intermediate edit keeps the
        // exact table, counters, callback token and first/last row numbers.
        return { ...result, tableHtml:body + suffix, gallery(step, cached) {
          const chunk = photos!.through(last, n, step, cached)
          return { ...chunk, html:body + chunk.html + suffix }
        } }
      }
      // Even a single unembeddable image must not strand this listing or the next page.
      if (n === 1 && gallery && fitsRich(body + suffix)) {
        const explained = body + '<p>Фото не поместилось. Откройте карточку по номеру.</p>' + suffix
        return { ...view(fitsRich(explained) ? explained : body + suffix, ...controls(n)), end: start + n }
      }
    }
  }
  throw new RangeError('First listing cannot be delivered intact')
}
export function notification(cards: Match[], spec: Spec & { id?: number }) {
  if (!cards.length || cards.length > 5) throw new RangeError('Invalid notification batch')
  const fields = requested(spec.compareBy)
  const name = spec.id == null ? '' : ` · подписка № ${spec.id}`
  const filter = spec.budgetOverride || spec.priceMin != null || spec.priceMax != null ? `<p>Бюджет: <b>${esc(budget(spec))}</b></p>` : ''
  let html = `<h3>Новые объявления${name}</h3><p>${esc(watchTitle(spec))}</p>${filter}`, number = 0
  for (const fit of ['direct', 'possible'] as const) {
    const selected = cards.filter(c => c.decision.fit === fit)
    if (!selected.length) continue
    const rows = selected.map(c => project(c, fields, ++number, !!spec.rentalCategory))
    html += table(rows, fields, `<b>${fit === 'direct' ? 'Подходят под запрос' : 'С оговорками'}: ${rows.length}</b>`)
    const links = rows.filter(r => webUrl(r.card.url)).map(r => link(`№ ${r.number}`, r.card.url))
    if (links.length) html += `<p>Открыть на Lalafo: ${links.join(' · ')}</p>`
  }
  return rich(html + '<p>Изменить условия или поставить на паузу: /track</p>')
}
