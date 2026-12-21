import { safeImage } from '../advice/vision'
import type { Card } from '../domain'
import { esc, link } from './base'
import { canShare } from './share'

// Rich table cells only take inline text. Keep each photo and its row number
// in one captioned media block, outside the table. Never download an image here.
export class FirstPhotos {
  private originals = new Map<string, number>()
  private entries: { number: number; html: string; photo?: number; caption?: string }[] = []

  add(card: Card, number: number) {
    const src = card.images[0]
    if (!src || !src.startsWith('https://') || /[\s\\\p{Cc}]/u.test(src) || !safeImage(src)) return true
    const original = this.originals.get(src)
    if (!original && this.originals.size >= 50) return false
    const label = `Объявление № ${number}`
    const caption = canShare(card.url) ? link(label, card.url) : label
    if (original) {
      this.entries.push({number, html:`<p>${caption} · то же фото, что у № ${original}.</p>`})
    } else {
      const photo = this.originals.size
      this.originals.set(src, number)
      this.entries.push({ number, photo, caption, html:this.figure(esc(src), caption) })
    }
    return true
  }

  private figure(src: string, caption: string) {
    return `<figure><img src="${src}"/><figcaption>${caption}</figcaption></figure>`
  }

  through(last: number, rowCount: number, step = Infinity, cached = 0) {
    let count = this.entries.length
    while (count && this.entries[count - 1]!.number > last) count--
    const batch = 8, shown = Math.min(count, step * batch)
    let photos = 0
    let html = `<details><summary>Фото объявлений · ${shown === rowCount ? shown : `${shown} из ${rowCount}`}</summary>`
    // A large gallery should not require scrolling past forty full-size photos
    // to see № 41. Smaller galleries open directly, with no second disclosure.
    for (let start = 0; start < shown; start += batch) {
      const end = Math.min(start + batch, shown)
      if (count > batch) {
        const first = this.entries[start]!.number, last = this.entries[end - 1]!.number
        html += `<details><summary>№ ${first}${first === last ? '' : '–' + last}</summary>`
      }
      for (let i = start; i < end; i++) {
        const entry = this.entries[i]!
        if (entry.photo !== undefined) photos++
        html += entry.photo !== undefined && entry.photo < cached
          ? this.figure(`tg://photo?id=p${entry.photo}`, entry.caption!)
          : entry.html
      }
      if (count > batch) html += '</details>'
    }
    return { html:count ? html + '</details>' : '', photos, complete:shown === count }
  }
}
