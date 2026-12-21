import type { Database } from 'bun:sqlite'
import type { Api } from 'grammy'
import type { Message } from 'grammy/types'
import { owner, type Owner, type TopicHint } from './domain'
import { parseBudget } from './market/budget'
import { apiTimeout } from './telegram'

// The general topic is 1. Only the actual sender in their private bot chat can opt in.
export function privateTopic(msg:Message) {
  const thread = msg.message_thread_id
  return msg.chat.type === 'private' && Number.isSafeInteger(msg.chat.id) && msg.chat.id > 0 &&
    msg.from?.id === msg.chat.id && !msg.from.is_bot && !msg.business_connection_id && !msg.guest_query_id &&
    thread !== undefined && Number.isSafeInteger(thread) && thread > 1
}

// Never put raw user text, arbitrary model punctuation, or an emoji ID from a tool into Telegram.
function caption(value:string) {
  const match = /^(\p{Extended_Pictographic}\uFE0F?) +([\p{L}\d][\p{L}\d -]{1,39})$/u.exec(value.normalize('NFKC').trim())
  if (!match) return
  // A model may copy the current budget into a title that outlives refinements.
  const name = parseBudget(match[2]!).query
  if (!/\p{L}/u.test(name) || name.split(' ').length > 5 || /\d(?:[ -]*\d){5}/u.test(name)) return
  return { emoji: match[1]!, name }
}

const key = (emoji:string) => emoji.replace(/\uFE0F/g, '')
const related = ['🚗🚙🚘', '💻🖥', '🏢💼', '🏠🏡🏘', '📱📞☎']

function iconFor(icons:Map<string,string>, emoji:string) {
  const symbol = key(emoji)
  const direct = icons.get(symbol)
  if (direct) return direct
  const group = related.find(set => set.includes(symbol))
  if (group) for (const variant of group) if (icons.has(variant)) return icons.get(variant)
}

export class PrivateTopics {
  private stickers?:Promise<Map<string,string>>
  private expires = 0
  private edits = new Set<Promise<void>>()

  constructor(private db:Database, private api:Api) {
    // Separate from conversation snapshots: a finishing turn must not undo a manual edit.
    db.exec(`CREATE TABLE IF NOT EXISTS private_topic_titles (
      owner TEXT PRIMARY KEY, state TEXT NOT NULL CHECK (state IN ('open','claimed','protected'))
    )`)
  }

  observe(msg:Message) {
    if (!privateTopic(msg)) return
    const id = owner(msg.chat.id, msg.chat.id, msg.message_thread_id).id
    const created = msg.forum_topic_created
    if (created?.is_name_implicit === true && !created.icon_custom_emoji_id && !msg.forum_topic_edited) {
      // A replayed or late creation cannot reopen a protected or already claimed topic.
      this.db.query("INSERT OR IGNORE INTO private_topic_titles VALUES (?, 'open')").run(id)
    } else {
      // An icon-only edit (including removal) is also an explicit user choice.
      this.db.query("INSERT OR REPLACE INTO private_topic_titles VALUES (?, 'protected')").run(id)
    }
  }

  forTurn({id,chatId,threadId}:Owner):TopicHint | undefined {
    if (!threadId || !this.db.query("SELECT 1 FROM private_topic_titles WHERE owner=? AND state='open'").get(id)) return
    const icons = this.icons() // Overlap the first model call; the dialog never waits for Telegram.
    return (value, signal) => {
      const title = caption(value)
      if (!title || signal?.aborted) return
      const edit = this.rename(id, chatId, threadId, title, icons, signal)
        .catch(() => { console.warn('topic.edit_unconfirmed') })
        .finally(() => this.edits.delete(edit))
      this.edits.add(edit)
    }
  }

  private async rename(id:string, chatId:number, threadId:number, title:{emoji:string;name:string},
                       icons:Promise<Map<string,string>>, signal?:AbortSignal) {
    // Claim before yielding. Never retry an ambiguous edit or substitute a later refinement.
    const claim = this.db.query("UPDATE private_topic_titles SET state='claimed' WHERE owner=? AND state='open'").run(id)
    if (!claim.changes) return
    const {emoji, name} = title
    const icon = iconFor(await icons, emoji)
    if (signal?.aborted || !this.db.query("SELECT 1 FROM private_topic_titles WHERE owner=? AND state='claimed'").get(id)) return
    await this.api.editForumTopic(chatId, threadId, icon
      ? { name, icon_custom_emoji_id:icon } : { name:`${emoji} ${name}` }, apiTimeout(3000))
  }

  private icons() {
    if (this.stickers && Date.now() < this.expires) return this.stickers
    this.expires = Date.now() + 6 * 60 * 60_000
    this.stickers = this.api.getForumTopicIconStickers(apiTimeout(1500)).then(stickers => {
      const icons = new Map<string,string>()
      for (const sticker of stickers) {
        if (sticker.type === 'custom_emoji' && sticker.emoji && sticker.custom_emoji_id) {
          icons.set(key(sticker.emoji), sticker.custom_emoji_id)
        }
      }
      return icons
    }).catch(() => {
      this.expires = Date.now() + 60_000
      return new Map<string,string>()
    })
    return this.stickers
  }

  async drain() { await Promise.all(this.edits) }
}
