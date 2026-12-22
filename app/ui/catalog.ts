import type { Match, Results, Spec } from '../domain'
import { control, esc, fitsRich, rich, view, webUrl, type Button, type View } from './base'
import { requested } from './facts'
import { FirstPhotos } from './gallery'
import { budget, watchTitle } from './tracks'
import { legacyRow, project, table } from './table'
import { cheaperCopies } from './price'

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
  const order = legacy || sort === 'fit' ? ` · ${sortLabel[sort]}` : ''
  const arrow = sort === 'asc' ? ' ↑' : sort === 'desc' ? ' ↓' : ''
  const header = (n: number) => `<b>${label}: ${cards.length}</b>${start > 0 || n < cards.length ? ` · № ${first}${n === 1 ? '' : '–' + (first + n - 1)}` : ''}${order}`
  const btn = control('r', token)
  const controls = (n: number) => {
    const rows: Button[][] = [Array.from({ length: Math.min(n, 5) }, (_, i) => btn(`№ ${first + i}`, `n:${first + i}`))]
    if (back || start + n < cards.length) rows.push([...(back ? [btn('‹ Назад', 'back')] : []), ...(start + n < cards.length ? [btn('Дальше ›', 'next')] : [])])
    if (menu) for (const mode of ['asc', 'desc', 'fit'] as const) rows.push([btn((mode === sort ? '✓ ' : '') + modes[mode], mode)])
    rows.push([btn(menu ? 'Скрыть порядок' : 'Порядок', 'menu'), btn('🔔 Следить', 'bell')])
    return rows
  }
  const suffix = legacy ? '' : counts(results)
  const hint = (n: number) => {
    const open = n > 5 ? 'Карточка: пришлите номер. ' : ''
    if (n > 1) return `${open}Сравнить: «${first} и ${first + 1}».`
    return offset > 0 ? 'Сравнить: два номера через «и».' : ''
  }
  // No binary search: a longer prefix can *introduce* a common title and shrink the page.
  // Bound the search with costs that no layout can remove (URL and minimum row structure).
  let tags = 0, bytes = Buffer.byteLength(suffix)
  const rows = []
  const photos = legacy ? undefined : new FirstPhotos()
  for (let i = start; i < cards.length; i++) {
    const c = cards[i]!, hasLink = webUrl(c.url)
    tags += (legacy ? 2 : 4) + Number(hasLink)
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
      const info = hint(best)
      const body = (items: string[]) => `${header(best)}\n\n${items.join('\n\n')}${info ? '\n\n' + info : ''}`
      const hints = cheaperCopies(rows, best, !!results.spec.rentalCategory)
      const visible = lines.slice(0, best)
      if (hints) {
        const html = body(visible.map((line, i) => {
          const note = hints.get(first + i)
          return note ? `${line}\n${esc(note)}` : line
        }))
        if (Buffer.byteLength(html) <= 4096) return { ...view(html, ...controls(best)), end:start + best }
      }
      return { ...view(body(visible), ...controls(best)), end: start + best }
    }
  } else {
    for (let n = rows.length; n; n--) {
      const info = hint(n)
      const visible = n === rows.length ? rows : rows.slice(0, n)
      const render = (hints?: Map<number, string>) => table(visible, fields, header(n), hints, arrow) + (info ? `<p>${info}</p>` : '')
      let body = render()
      const last = first + n - 1
      const gallery = photos!.through(last, n).html
      let html = body + gallery + suffix
      if (fitsRich(html)) {
        // Optional comparisons must never push a listing or its photo off the page.
        const hints = cheaperCopies(visible, n, !!results.spec.rentalCategory)
        if (hints) {
          const annotated = render(hints)
          const full = annotated + gallery + suffix
          if (fitsRich(full)) {
            body = annotated
            html = full
          }
        }
        const result = { ...view(html, ...controls(n)), end: start + n }
        if (!gallery) return result
        // Plan against the final document. Every intermediate edit keeps the
        // exact listing text, counters, callback token and first/last numbers.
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
  }
  return rich(html + '<p>Изменить условия или поставить на паузу: /track</p>')
}
