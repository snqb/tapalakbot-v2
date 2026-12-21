import { AbortController as ApiController } from 'abort-controller'
import nodeFetch, { Headers as TransportHeaders, type RequestInfo, type RequestInit } from 'node-fetch'
import { Bot, GrammyError, type Api } from 'grammy'
import type { InlineKeyboardMarkup, RichMessage } from 'grammy/types'
import type { Owner } from './domain'

export type View = {
  html:string
  keyboard?: InlineKeyboardMarkup
  media?: { id:string; media:{ type:'photo'; media:string } }[]
}
export const token = () => crypto.randomUUID().replaceAll('-', '').slice(0, 20)
export const escape = (text:string) => text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
export const plain = (text:string) => ({ html: `<p>${escape(text).replaceAll('\n','<br/>')}</p>` })

// grammY's Node adapter uses abort-controller, not the DOM type shipped by Bun.
export function apiTimeout(ms:number) {
  const controller = new ApiController()
  setTimeout(() => controller.abort(),ms).unref()
  return controller.signal
}

export function telegram(botToken:string, proxy?:string, environment:'prod'|'test' = 'prod') {
  if (!proxy) return new Bot(botToken, { client: { timeoutSeconds: 55, environment } })
  if (environment === 'test') throw new Error('Test Telegram cannot use the production relay')
  const base = new URL(proxy)
  if (base.protocol !== 'https:' && base.hostname !== '127.0.0.1') throw new Error('HTTPS required')
  return new Bot(botToken, { client: {
    timeoutSeconds: 55,
    buildUrl: (_root, _key, method) => `${proxy.replace(/\/$/, '')}/${method}`,
    fetch: Object.assign((url:RequestInfo, init?:RequestInit) => {
      const headers = new TransportHeaders(init?.headers)
      headers.set('Authorization', `Bearer ${botToken}`)
      return nodeFetch(url, { ...init, headers, redirect:'error', agent:undefined })
    }, nodeFetch),
  } })
}

export function rejected(error:unknown) {
  return error instanceof GrammyError && error.error_code >= 400 && error.error_code < 500
}

export function unsupported(error:unknown) {
  return error instanceof GrammyError && [400,404].includes(error.error_code)
}

// Require Telegram's own message id. A timeout or an unconfirmed send must never trigger a duplicate.
export class Chat {
  constructor(readonly api: Api, readonly owner: Owner) {}
  private menus = new Map<number, { expires:number; actions:string[] }>()

  private bind(id:number, view:View) {
    const actions = view.keyboard?.inline_keyboard.flatMap(row => row.flatMap(btn =>
      'callback_data' in btn && /^(nav|city):/.test(btn.callback_data) ? [btn.callback_data] : []))
    if (!actions?.length) this.menus.delete(id)
    else {
      this.menus.set(id,{expires:Date.now() + 1_800_000, actions})
      if (this.menus.size > 32) this.menus.delete(this.menus.keys().next().value!)
    }
  }

  reset() { this.menus.clear() }

  allows(id:number, data:string) {
    const menu = this.menus.get(id)
    return menu && menu.expires > Date.now() && menu.actions.includes(data)
  }

  async send(view: View, legacy = false) {
    const options = { message_thread_id: this.owner.threadId, reply_markup: view.keyboard }
    const message = legacy
      ? await this.api.sendMessage(this.owner.chatId, view.html, { ...options, parse_mode: 'HTML', link_preview_options: {is_disabled:true} })
      : await this.api.sendRichMessage(this.owner.chatId, { html: view.html }, options)
    if (!(message.message_id > 0)) throw new Error('Delivery not confirmed')
    this.bind(message.message_id,view)
    return message.message_id
  }

  async edit(id:number, view:View, keyboardOnly=false, legacy=false) {
    const args = { reply_markup: view.keyboard }
    let rich:RichMessage | undefined
    try {
      const response = keyboardOnly
        ? await this.api.editMessageReplyMarkup(this.owner.chatId, id, args)
        : await this.api.editMessageText(this.owner.chatId, id, legacy ? view.html : {
            html:view.html, media:view.media?.length ? view.media : undefined,
          },
            legacy ? { ...args, parse_mode: 'HTML', link_preview_options: {is_disabled:true} } : args)
      if (response === true || response.message_id !== id) throw new Error('Edit not confirmed')
      if ('rich_message' in response) rich = response.rich_message
    } catch (error) {
      if (!(error instanceof GrammyError && error.error_code === 400 && /message is not modified/i.test(error.description))) throw error
    }
    this.bind(id,view)
    return rich
  }
}

// Only server-owned progress goes to a draft, never unchecked model content.
export class Activity {
  readonly id = 1 + Math.floor(Math.random() * 2147483646)
  readonly controller = new AbortController()
  private running?: Promise<void>
  private latest?: string
  private statusId?: number
  private done = false

  constructor(private chat: Chat) {}

  progress = (text: string) => {
    if (!this.done && !this.controller.signal.aborted) {
      this.latest = text
      this.running ??= this.drain()
    }
  }

  private async drain() {
    const { owner, api } = this.chat
    const options = { message_thread_id: owner.threadId }
    while (this.latest && !this.done && !this.controller.signal.aborted) {
      const status = this.latest
      this.latest = undefined
      const timeout = apiTimeout(3000)
      try {
        if (owner.userId === owner.chatId) {
          await api.sendRichMessageDraft(owner.chatId, this.id,
            { html: `<tg-thinking>${escape(status)}</tg-thinking>` }, { ...options, can_stop: true }, timeout)
        } else if (!this.statusId) {
          this.statusId = (await api.sendMessage(owner.chatId, status, options, timeout)).message_id
        } else await api.editMessageText(owner.chatId, this.statusId, status, {}, timeout)
      } catch { /* Progress is ephemeral, unlike the final result. */ }
    }
    this.running = undefined
  }

  async finish() {
    this.done = true
    await this.running
    if (this.statusId) await this.chat.api.deleteMessage(this.chat.owner.chatId, this.statusId, apiTimeout(2000)).catch(() => {})
  }
}
