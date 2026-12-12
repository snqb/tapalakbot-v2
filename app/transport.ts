import { AbortController as ApiController } from 'abort-controller'
import { GrammyError } from 'grammy'
import { timingSafeEqual } from 'node:crypto'
import type { Api } from 'grammy'
import type { Update } from 'grammy/types'
import type { Dispatcher } from './dispatch'

const allowed_updates = ['message','callback_query','pre_checkout_query','stopped_message_generation'] as const

export class Transport {
  private active = false
  marketplace = false
  private shutdown = new ApiController()
  constructor(private dispatch:Dispatcher, private secret?:string) {}

  handle = async (req:Request) => {
    const path = new URL(req.url).pathname
    if (req.method === 'GET' && path === '/health') return Response.json({ok:true})
    if (req.method === 'GET' && path === '/ready') {
      const ok = this.active && this.marketplace
      return Response.json({ok,transport:this.active,marketplace:this.marketplace},{status:ok ? 200 : 503})
    }
    if (req.method !== 'POST' || path !== '/webhook' || !this.secret) return new Response(null,{status:404})
    const header = Buffer.from(req.headers.get('X-Telegram-Bot-Api-Secret-Token') ?? '')
    const expected = Buffer.from(this.secret)
    if (header.length !== expected.length || !timingSafeEqual(header,expected)) return new Response(null,{status:403})
    const update = await req.json().catch(() => null) as Update | null
    if (!update || !Number.isSafeInteger(update.update_id)) return new Response(null,{status:400})
    try {
      return new Response(null,{status:await this.dispatch.accept(update) ? 200 : 503})
    } catch { return new Response(null,{status:503}) }
  }

  async start(api:Api, url?:string) {
    if (url) {
      if (!this.secret || !url.startsWith('https://')) throw new Error('Invalid webhook configuration')
      await api.setWebhook(url,{ secret_token:this.secret, allowed_updates, max_connections:1 })
      this.active = true
      return
    }
    if (this.secret) throw new Error('Missing WEBHOOK_URL')
    if ((await api.getWebhookInfo()).url) throw new Error('Refusing to replace an existing webhook')
    void this.poll(api).catch(() => { this.active = false; console.error('poll.stopped') })
  }

  private async poll(api: Api) {
    let offset:number | undefined
    const signal = this.shutdown.signal
    while (!signal.aborted) {
      try {
        const updates = await api.getUpdates({ offset, timeout:25, allowed_updates },signal)
        this.active = !signal.aborted
        for (const update of updates) {
          if (signal.aborted) break
          if (!await this.dispatch.accept(update)) { await Bun.sleep(250); break }
          offset = update.update_id + 1
        }
      } catch (error) {
        this.active = false
        if (signal.aborted || (error instanceof GrammyError && error.error_code === 409)) return
        console.warn('poll.unavailable')
        await Bun.sleep(2000)
      }
    }
  }
  stop() { this.active = false; this.shutdown.abort() }
}
