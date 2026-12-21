import { deflateSync } from 'node:zlib'
import type { Match } from '../domain'
import { money } from './base'
import { displayFacts } from './description'
import { detailFacts } from './facts'
import { guidance, sourceCondition, unknown } from './guidance'

// Telegram's widget profile has buttons but no selects, no scrolling and no network.
// Its CSS palette follows the bubble; fallbacks are for a standalone HTML preview.
const shell = `<!doctype html><html lang="ru"><head><style>
*{box-sizing:border-box}body{margin:0;padding:12px 14px;color:var(--tg-theme-text-color,#152634);background:var(--tg-theme-bg-color,#fff);font:1em/1.3 system-ui,sans-serif}
h3{font-size:1.25em;margin:0}p{margin:0}.top{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin:0 0 12px}.meta,.key{font-size:.83em;color:var(--tg-theme-subtitle-text-color,#51616d)}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px}.pair>*{min-width:0;overflow-wrap:anywhere}.names{margin:8px 0 10px}.name{font-weight:650}.price{font-weight:700;font-size:1.07em;font-variant-numeric:tabular-nums}
.rule{border-top:1px solid var(--tg-theme-section-separator-color,#d3dce1);padding:8px 0}.key{margin:0 0 3px}.foot{margin:8px 0 0}
button{font:inherit;font-size:.92em;font-weight:600;color:var(--tg-theme-link-color,#086383);background:var(--tg-theme-secondary-bg-color,#eaf2f6);border:0;border-radius:8px;min-height:44px;padding:7px 9px;cursor:pointer}
button:active{background:var(--tg-theme-button-color,#247391);color:var(--tg-theme-button-text-color,#fff)}[hidden]{display:none}button[disabled]{color:var(--tg-theme-hint-color,#62747f)}
@media(max-width:270px){body{padding:8px}.pair{gap:7px}.top{display:block}.name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}}
</style></head><body><div class="top"><h3>Сравнение</h3><small class="meta" id="count"></small></div>
<div class="pair"><button id="left" aria-label="Заменить левый вариант"></button><button id="right" aria-label="Заменить правый вариант"></button></div>
<div class="pair names"><b id="a" class="name"></b><b id="b" class="name"></b></div>
<div class="rule"><p class="key">Цена в объявлении</p><div class="pair price"><span id="p"></span><span id="q"></span></div></div>
<div class="rule"><p class="key" id="field"></p><div class="pair"><span id="x"></span><span id="y"></span></div></div>
<p class="foot"><button id="more"></button></p>`

// Every write of listing data is a textContent assignment, never a markup sink.
const logic = `
const by=id=>document.getElementById(id), put=(id,value)=>{by(id).textContent=value};
let left=0,right=1,field=0,keys=[];
function draw(){const a=items[left],b=items[right];
  keys=[...new Set([...a[2],...b[2]].map(pair=>pair[0]))];field=field%keys.length;
  const k=keys[field];
  put('count','Сохранено: '+items.length);
  put('left','Сменить № '+(base+left)+'  ›');put('right','Сменить № '+(base+right)+'  ›');
  put('a',a[0]);put('b',b[0]);put('p',a[1]);put('q',b[1]);
  const absent=k.startsWith('Оговорка')?'—':'Не указано';
  put('field',k);put('x',a[2].find(f=>f[0]===k)?.[1]??absent);put('y',b[2].find(f=>f[0]===k)?.[1]??absent);
  put('more','Другой параметр  ·  '+(field+1)+' / '+keys.length+'  ›');by('more').hidden=keys.length<2;
}
function choose(side){if(items.length===2){[left,right]=[right,left]}else if(side===0){do{left=(left+1)%items.length}while(left===right)}else{do{right=(right+1)%items.length}while(right===left)}field=0;draw()}
by('left').onclick=()=>choose(0);by('right').onclick=()=>choose(1);by('more').onclick=()=>{field++;draw()};draw();if(window.TelegramWidget)window.TelegramWidget.ready();
`
const stateLabels: Record<string, string> = { new: 'Новое', used: 'Б/у', damaged: 'Есть повреждение или неисправность', refurbished: 'Восстановлено', unknown: 'Не указано' }
type WidgetRow = [string, string, [string, string][]]
function widgetRow(c: Match): WidgetRow | null {
  const { fullTitle:title, params } = displayFacts(c), price = money(c)
  // Don't let a huge single value get clipped by the native 600px height ceiling.
  // The rich representation can show it intact; never replace it with a made-up short value.
  if (title.length > 96 || price.length > 64) return null
  const notes = guidance(c).filter(n => n !== unknown)
  if (notes.some(n => n.length > 120)) return null
  const facts: [string, string][] = notes.map((s, i) => [notes.length === 1 ? 'Оговорка' : `Оговорка ${i + 1}`, s])
  for (const f of detailFacts(c, params).slice(0, 6)) {
    if (f.value.length > 120) return null
    facts.push([f.label, f.value])
  }
  const state = sourceCondition(c) ?? (Object.hasOwn(stateLabels, c.decision.condition) ? stateLabels[c.decision.condition] : null)
  if (!facts.some(([label]) => label === 'Состояние')) facts.push(['Состояние', state ?? 'Не указано'])
  return [title, price, facts]
}
export function compareWidget(cards: Match[], start = 0): { html: string; caption: string } | null {
  if (cards.length < 2) return null
  const serialized: string[] = []
  const names: string[] = []
  for (const c of cards.slice(0, 12)) {
    const row = widgetRow(c)
    if (!row) break
    names.push(row[0])
    serialized.push(JSON.stringify(row).replace(/[<>&\u2028\u2029]/g, ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`))
  }
  while (serialized.length >= 2) {
    const html = shell + '<script>const items=[' + serialized.join(',') + '],base=' + (start + 1) + ';' + logic + '</script></body></html>'
    // zlib builds differ slightly. Leave headroom under the official 4096 byte limit.
    if (Buffer.byteLength(html) <= 32768 && deflateSync(html, { level: 9 }).byteLength <= 3980) {
      const pair = cards.slice(0, 2).map((c, i) => `№ ${start + i + 1} ${names[i]} — ${money(c)}`).join('\n')
      const change = serialized.length === 2 ? 'поменять варианты местами' : 'выбрать другую пару'
      return { html, caption: `Сравнение сохранённых${serialized.length < cards.length ? `: первые ${serialized.length} из ${cards.length}` : ''}.\n${pair}\nНажмите «Сменить», чтобы ${change}. Полные карточки и ссылки: /saved.` }
    }
    serialized.pop()
  }
  return null
}
