import type { Api } from 'grammy'
import type { Update } from 'grammy/types'
import { owner, type Owner } from './domain'
import { Chat } from './telegram'
import { PrivateTopics, privateTopic } from './topics'
import { Dialog, type Services } from './dialog'
import { payment } from './plans'
import { withUsage } from './commerce/usage'

interface Work {
  owner: Owner
  text: string
  messageId: number
  name?: string
  callbackId?: string
  invited?: boolean
  privateTopic?: boolean
}
function parse(update:Update): Work | undefined {
  const cb = update.callback_query
  const msg = cb ? cb.message : update.message
  const invite = update.message
  if (invite?.write_access_allowed?.inviter && invite.chat.type === 'private' && invite.chat.id > 0) {
    // The inviter is the bot owner, not the buyer or a referral beneficiary.
    return { owner:owner(invite.chat.id,invite.chat.id,invite.message_thread_id),
      text:'', invited:true, messageId:invite.message_id }
  }
  if (!msg || !msg.date || !('from' in msg)) return
  const from = cb?.from ?? msg.from
  const text = (cb ? cb.data : msg.text)?.trim()
  if (!from || from.is_bot || !text || !Number.isSafeInteger(from.id) || !Number.isSafeInteger(msg.chat.id)) return
  return { owner:owner(from.id,msg.chat.id,msg.message_thread_id), text, name:from.first_name,
    privateTopic:!cb && update.message && !text.startsWith('/') && privateTopic(update.message),
    callbackId:cb?.id, messageId:msg.message_id }
}

export class Dispatcher {
  private dialogs = new Map<string, { chat:Chat; dialog:Dialog }>()
  private running = new Set<string>()
  private waiting = new Map<string,Work>()
  private idle: (() => void)[] = []
  private topics:PrivateTopics
  constructor(private api:Api, private svc:Services, private workers=8, private capacity=128) {
    this.topics = new PrivateTopics(svc.store.db,api)
    for (const { payload } of svc.store.db.query<{payload:string},[]>('SELECT payload FROM pending_dialogs ORDER BY update_id').all()) {
      const work:Work = JSON.parse(payload)
      this.waiting.set(work.owner.id,work)
    }
    this.pump()
  }
  async accept(update:Update) {
    if (!Number.isSafeInteger(update?.update_id)) return false
    if (update.message?.forum_topic_created || update.message?.forum_topic_edited) {
      // Ownership changes must survive even when the dialog's pending text is replaced.
      this.topics.observe(update.message)
      return true
    }
    const stop = update.stopped_message_generation
    if (stop) {
      const activity = this.dialogs.get(owner(stop.chat.id,stop.chat.id,stop.message_thread_id).id)?.dialog.conversation.activity
      if (activity && activity.id === stop.draft_id) activity.controller.abort()
      return true
    }
    if (update.pre_checkout_query || update.message?.successful_payment || update.message?.refunded_payment) {
      const msg = update.message
      const dialog = msg?.successful_payment && msg.chat.type === 'private'
        ? this.dialogs.get(owner(msg.chat.id,msg.chat.id,msg.message_thread_id).id)?.dialog : undefined
      return payment(this.api,this.svc.plans.commerce,update,dialog?.panel)
    }
    const work = parse(update)
    if (!work) return true
    const key = work.owner.id
    const { store } = this.svc
    if (work.invited && (this.running.has(key) || this.waiting.has(key) ||
        store.db.query('SELECT 1 FROM conversations WHERE owner=? OR owner GLOB ? LIMIT 1')
          .get(`tg-${work.owner.userId}`,`tg-${work.owner.userId}:*`))) return true
    if (!this.waiting.has(key) && this.waiting.size >= this.capacity) {
      return !!store.db.query('SELECT 1 FROM received_updates WHERE id=?').get(update.update_id)
    }
    // Acknowledge only an accepted update. A single durable pending slot per conversation
    // survives restart; once claimed, never replay a possibly delivered Telegram send.
    const accepted = store.db.transaction(() => {
      if (!store.receive(update.update_id)) return false
      store.db.query('INSERT OR REPLACE INTO pending_dialogs(owner,update_id,payload) VALUES (?,?,?)')
        .run(key,update.update_id,JSON.stringify(work))
      return true
    }).immediate()
    if (accepted) {
      this.waiting.set(key, work)
      this.pump()
    }
    return true
  }
  private pump() {
    for (const [key, work] of this.waiting) {
      if (this.running.size >= this.workers) break
      if (this.running.has(key)) continue
      this.svc.store.db.query('DELETE FROM pending_dialogs WHERE owner=?').run(key)
      this.waiting.delete(key)
      this.running.add(key)
      let state = this.dialogs.get(key)
      if (!state) {
        state = { chat:new Chat(this.api,work.owner), dialog:new Dialog(this.svc) }
        this.dialogs.set(key,state)
      }
      const started = Date.now(), trace = crypto.randomUUID()
      console.info(JSON.stringify({event:'update.start', trace}))
      const {dialog, chat} = state
      const onTopic = work.privateTopic ? this.topics.forTurn(work.owner) : undefined
      void withUsage(this.svc.store.db,'dialog',() => dialog.handle(chat,work,onTopic)).catch(error => {
        console.error(JSON.stringify({event:'update.error', trace, type:error?.name, status:error?.error_code}))
      }).finally(() => {
        console.info(JSON.stringify({event:'update.end',trace,latencyMs:Date.now()-started}))
        this.running.delete(key)
        this.pump()
      })
    }
    if (!this.running.size) for (const resolve of this.idle.splice(0)) resolve()
  }
  async drain() {
    if (this.running.size) {
      const { promise, resolve } = Promise.withResolvers<void>()
      this.idle.push(resolve)
      await promise
    }
    await this.topics.drain()
    await Promise.all(Array.from(this.dialogs.values(), state => state.dialog.conversation.catalog?.drain()))
  }
  prune() {
    const now = Date.now()
    for (const [key,{dialog}] of this.dialogs) {
      if (this.running.has(key)) continue
      if (now - dialog.last > 2 * 60 * 60_000) this.dialogs.delete(key)
      else dialog.conversation.catalog?.expire(now)
    }
    this.svc.store.prune()
  }
}
