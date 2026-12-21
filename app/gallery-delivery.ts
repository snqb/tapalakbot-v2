import type { RichBlock } from 'grammy/types'
import type { Chat } from './telegram'
import type { CatalogPage } from './ui/catalog'

// Each confirmed edit returns Telegram's photo IDs in document order. Use them
// only for the exact prefix just delivered, never across pages or sort orders.
function photoFiles(blocks: RichBlock[], files: string[]) {
  for (const block of blocks) {
    if (block.type === 'details') photoFiles(block.blocks, files)
    if (block.type === 'photo') {
      const id = block.photo.at(-1)?.file_id
      if (!id) throw new Error('Missing photo receipt')
      files.push(id)
    }
  }
}

// A photo edit never advances a cursor. Stop between chunks so an old page
// cannot overwrite a later edit, even when a user clicks during a download.
export class GalleryUpload {
  private paused = false
  private step = 0
  private files: string[] = []
  private finished = false
  running?: Promise<void>

  constructor(private chat: Chat, private id: number) {}

  pause() {
    this.paused = true
    return this.running
  }

  resume(view: CatalogPage) {
    if (this.finished || !view.gallery) return
    this.paused = false
    this.running = this.send(view.gallery, view.keyboard).catch(() => {
      // The confirmed table (or prefix) is still usable. Never replay an
      // ambiguous media edit or replace it with a second text message.
      this.finished = true
      console.warn('catalog.gallery_incomplete')
    })
  }

  private async send(gallery: NonNullable<CatalogPage['gallery']>, keyboard: CatalogPage['keyboard']) {
    while (!this.paused) {
      const chunk = gallery(++this.step, this.files.length)
      const media = this.files.map((file, i) => ({ id:`p${i}`, media:{type:'photo' as const,media:file} }))
      const receipt = await this.chat.edit(this.id, { html:chunk.html, keyboard, media })
      if (chunk.complete) {
        this.finished = true
        this.files = []
        return
      }
      const files: string[] = []
      photoFiles(receipt?.blocks ?? [], files)
      // A proxy can return just a message ID. Don't guess at associations:
      // send the complete original gallery once instead of reloading every prefix.
      if (files.length !== chunk.photos) {
        this.files = []
        this.step = Infinity
      } else this.files = files
    }
  }
}
