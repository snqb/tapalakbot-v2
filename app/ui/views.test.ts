import { expect, test } from 'bun:test'
import { deflateSync } from 'node:zlib'
import type { Match, Track } from '../domain'
import { compareFallback, compareWidget, detail, favorites, invite, pro, terms, trackingDraft, trackingList, trackingStop } from './index'

const listing = (n: number, patch: Partial<Match> = {}): Match => ({ id: String(n), title: 'Лампа № ' + n, desc: '', url: `https://lalafo.kg/fixture/ad-${n}`, images: [], price: n, currency: 'KGS', decision: { fit: 'direct', condition: 'used', risk: 'none', evidence: 'strong', warnings: [] }, ...patch })

test('detail uses independent valid slides, standalone action, grounded advice and opaque save intent', () => {
  const urls = ['https://img.invalid/a.jpg?q=1&r=2', 'javascript:alert(1)', 'https://img.invalid/b.jpg']
  const card = listing(2, { title: 'Лампа <&>', images: [urls[0]!, ...urls], recommendation: { grounded: true, why: 'Стекло целое.', check: 'Проверьте патрон.', citations: ['[Памятка](https://guide.invalid/check) — Совет.'] } })
  const v = detail(card, 18, 'detail-key')
  expect(v.html).toContain('Лампа &lt;&amp;&gt;'); expect(v.html.match(/<img /g)).toHaveLength(2); expect(v.html).toContain('q=1&amp;r=2'); expect(v.html).toContain('<tg-slideshow>'); expect(v.html).not.toContain('javascript:')
  expect(v.html).toContain(`<p><a href="${card.url}">Открыть объявление на Lalafo</a></p>`);expect(v.html).toContain('<a href="https://guide.invalid/check">Памятка</a>')
  expect(JSON.stringify(v.keyboard)).toContain('d:detail-key:save'); expect(JSON.stringify(detail(card,18,'other',true).keyboard)).toContain('d:other:remove')
})

test('saved page navigation preserves absolute positions; one-off and disabled checkout have no premature invoice', () => {
  const cards = Array.from({ length: 13 }, (_, i) => listing(i))
  const v = favorites(cards, 'k', 10)
  expect(v.end).toBe(13); expect(JSON.stringify(v.keyboard)).toContain('f:k:n:11');expect(JSON.stringify(v.keyboard)).not.toContain('f:k:n:1"');expect(JSON.stringify(v.keyboard)).toContain('f:k:back')
  expect(JSON.stringify(pro(99).keyboard)).not.toContain('pay:accept'); expect(JSON.stringify(terms(99).keyboard)).toContain('pay:accept')
  expect(JSON.stringify(terms(null).keyboard)).not.toContain('pay:accept'); expect(terms(99).html).toContain('30 дней')
  expect(JSON.stringify(invite('https://malicious.invalid/anything'))).not.toContain('malicious.invalid');expect(JSON.stringify(invite('https://t.me/TapalakBot?start=ref_c4').keyboard)).toContain('copy_text')
})

test('watch draft does not present enable on data-entry steps; effective downgrade and stop confirmation are explicit', () => {
  const track: Track = { id: 21, userWant: 'Лампа & бра', queries: ['лампа'], minutes: 15, enabled: true, effectiveMinutes: 1440, effectiveEnabled: false }
  const draft = (step:'budget'|'interval'|'review', pro:boolean) => trackingDraft({spec:track,minutes:pro ? 15 : 1440,directOnly:true,step},pro,'t')
  expect(draft('interval',true).html).toContain('минут'); expect(JSON.stringify(draft('interval',false).keyboard)).not.toContain('m15"')
  expect(JSON.stringify(draft('budget',true).keyboard)).not.toContain('enable'); expect(JSON.stringify(draft('review',true).keyboard)).toContain('a:t:enable')
  expect(trackingList([track], 'list').html).toContain('пауза до Pro'); expect(JSON.stringify(trackingList([track], 'list').keyboard)).toContain('t:list:pause:21');expect(JSON.stringify(trackingStop(track, 'confirm').keyboard)).toContain('t:confirm:confirm:21')
  expect(trackingList([{ ...track, effectiveEnabled: true }], 'list').html).toContain('раз в день · в настройках каждые 15 минут')
})

test('only the enabled private sales path offers a faster watch; free alerts remain available', () => {
  const spec = {userWant:'Товар',queries:['товар']}
  const draft = (pro:boolean,sales:boolean) => JSON.stringify(trackingDraft({spec,minutes:1440,directOnly:true,step:'review'},pro,'t',sales).keyboard)
  expect(draft(false,false)).not.toContain(':fast')
  expect(draft(true,true)).not.toContain(':fast')
  expect(draft(false,true)).toContain(':fast')
  expect(draft(false,true)).toContain(':enable')
  expect(terms(undefined,true).html).not.toContain('из квитанции')
})

test('widget rejects script breakout and cannot exceed either Telegram size limit', () => {
  const attack = '</script><img src=x onerror=alert(1)>', cards = Array.from({ length: 30 }, (_, i) => listing(i, { title: i ? `Лампа ${i}` : attack, params: { 'Цвет': `серый ${i}`, 'Мощность': `${20 + i} Вт` } }))
  const widget = compareWidget(cards)!
  expect(widget.html).not.toContain(attack); expect(widget.html).not.toContain(cards[0]!.url);expect(widget.html.match(/<script>/g)).toHaveLength(1)
  expect(Buffer.byteLength(widget.html)).toBeLessThanOrEqual(32768); expect(deflateSync(widget.html, { level: 9 }).length).toBeLessThanOrEqual(4096)
  expect(widget.caption).toContain('первые 12 из 30'); expect(compareWidget(cards.slice(0,1))).toBeNull()
  const tooWide = [listing(1, { title: 'Я'.repeat(200) }), listing(2)]
  expect(compareWidget(tooWide)).toBeNull();expect(compareFallback(tooWide).html).toContain(tooWide[0]!.title)
})

test('paused watches beyond the active plan cap remain addressable by their own IDs', () => {
  const tracks: Track[] = Array.from({ length: 23 }, (_, i) => ({ id: i + 51, userWant: `Запрос ${i}`, queries: [], minutes: 60, enabled: false }))
  const middle = trackingList(tracks, 'mid', 10)
  expect(middle.html).toContain('№ 61 · Запрос 10'); expect(middle.html).not.toContain('№ 60 ·')
  const keys = JSON.stringify(middle.keyboard)
  expect(keys).toContain('t:mid:open:61'); expect(keys).not.toContain('resume:'); expect(keys).toContain('t:mid:page:15'); expect(keys).toContain('t:mid:page:5')
  const last = trackingList(tracks, 'end', 20)
  expect(last.end).toBe(23); expect(JSON.stringify(last.keyboard)).not.toContain('page:30')
})

test('high entropy data reduces only the tail of a widget, disclosing the exact surviving prefix', () => {
  let seed = 51
  const noise = (length: number) => Array.from({ length }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return String.fromCharCode(65 + (seed >>> 16) % 26)
  }).join('')
  const cards = Array.from({ length: 12 }, (_, i) => listing(i, { title: noise(80), params: Object.fromEntries(['Корпус','Рама','Ножка','Клемма','Панель','Кант'].map(name => [name, noise(68)])) }))
  const widget = compareWidget(cards)!
  const count = Number(widget.caption.match(/первые (\d+) из 12/)?.[1])
  expect(count).toBeGreaterThanOrEqual(2); expect(count).toBeLessThan(cards.length)
  expect(widget.html).toContain(cards[count - 1]!.title); expect(widget.html).not.toContain(cards[count]!.title)
  expect(deflateSync(widget.html, { level: 9 }).length).toBeLessThanOrEqual(4096)
})

test('comparison retains saved numbers on a later page and identifies prices even without widget support', () => {
  const cards = [listing(1, { currency: 'USD', price: 40 }), listing(2, { price: undefined }), listing(3, { params: { 'Цвет': 'белый' } })]
  const widget = compareWidget(cards, 10)!
  expect(widget.caption).toContain('№ 11 Лампа № 1 — 40 USD'); expect(widget.caption).toContain('№ 12 Лампа № 2 — Цена не указана')
  const fallback = compareFallback(cards, 10).html
  expect(fallback).toContain('№ 13.'); expect(fallback).toContain(cards[2]!.url); expect(fallback).toContain('белый'); expect(fallback).toContain('40 USD')
})
