import type { Api } from 'grammy'
import type { Update } from 'grammy/types'
import { apiTimeout, type Chat, plain, token } from './telegram'
import type { Alerts, WatchReturn } from './alerts'
import type { Session } from './domain'
import type { Commerce } from './commerce'
import * as ui from './ui'

export type Plans = { commerce:Commerce; price?:number; support?:string; username:string }
export const date = (ts:number) => new Intl.DateTimeFormat('ru-RU', {
  day:'numeric', month:'long', year:'numeric', hour:'2-digit', minute:'2-digit', timeZone:'Asia/Bishkek',
}).format(ts) + ' (Бишкек)'

// Payment events bypass model latency and the latest-message coalescer. A merchant
// acknowledgement can fail without ever repeating the credit or the refund.
export async function payment(api:Api, commerce:Commerce, update:Update, panel?:PlanPanel) {
  if (update.pre_checkout_query) {
    const q = update.pre_checkout_query
    const ok = commerce.checkout(q)
    await api.answerPreCheckoutQuery(q.id, ok, ok ? {} : { error_message:'Счёт недействителен. Откройте /pro заново.' }, apiTimeout(6500))
    return true
  }
  const msg = update.message
  if (!msg?.successful_payment && !msg?.refunded_payment) return false
  if (msg.chat.type !== 'private') return true
  const user = msg.chat.id
  const changed = msg.successful_payment
    ? msg.from?.id === user && commerce.paid(user,msg.successful_payment)
    : commerce.refunded(user,msg.refunded_payment!)
  if (changed) {
    const account = commerce.account(user)
    const receipt = msg.successful_payment ? 'Оплата получена.' : 'Возврат зарегистрирован.'
    const status = account.pro ? `Pro действует до ${date(account.until)}.` : 'Сейчас действует бесплатный тариф.'
    const payload = msg.successful_payment?.invoice_payload
    const resume = payload && account.pro ? panel?.paidWatch(payload) : undefined
    const retry = payload && panel?.takeQuery(payload)
    const existing = resume && 'trackId' in resume.watch
    const next = existing ? '\nЧастота пока не изменилась. Выберите новую здесь или в /track.'
      : resume ? '\nПроверьте бюджет и включите уведомления. Пока они выключены.'
      : retry ? '\nСкопируйте запрос и отправьте его снова. Поиск сам не запустится.'
      : msg.successful_payment ? '\nОтправьте запрос для поиска или откройте /saved.' : ''
    const reply_markup = resume
      ? { inline_keyboard:[[{ text:existing ? 'Выбрать частоту ›' : 'Проверять каждые 15 минут ›', callback_data:resume.action, style:'primary' as const }]] }
      : retry ? { inline_keyboard:[[{ text:'Скопировать запрос', copy_text:{ text:retry } }]] } : undefined
    const sent = await api.sendMessage(user,`${receipt} ${status}${next}\nЛимиты — /pro. Помощь — /paysupport.`,
      { message_thread_id:msg.message_thread_id, reply_markup, protect_content:true },
      apiTimeout(4000)).catch(() => console.warn('payment.receipt_unconfirmed'))
    if (resume && sent && sent.message_id > 0) resume.messageId = sent.message_id
  }
  return true
}

export class PlanPanel {
  private consent?: { id:number; expires:number; price:number; watch?:WatchReturn }
  private pendingWatch?: { payload:string; watch:WatchReturn }
  private receipt?: { action:string; messageId?:number; watch:WatchReturn }
  private blocked?: { text:string; expires:number; invoice?:string }

  clearQuery() { this.blocked = undefined }

  syncWatch(alerts:Alerts, session:Session) {
    if (this.pendingWatch && !alerts.current(this.pendingWatch.watch,session)) this.pendingWatch = undefined
    if (this.receipt && !alerts.current(this.receipt.watch,session)) this.receipt = undefined
  }

  paidWatch(payload:string) {
    if (this.pendingWatch?.payload !== payload) return
    const {watch} = this.pendingWatch
    this.pendingWatch = undefined
    if (watch.expires <= Date.now()) return
    this.receipt = { watch, action:`watch:${token()}` }
    return this.receipt
  }

  async resumeWatch(chat:Chat, alerts:Alerts, session:Session, id:number, action:string) {
    const receipt = this.receipt
    if (!receipt || receipt.messageId !== id || receipt.action !== action) return false
    this.receipt = undefined
    return alerts.resume(chat,receipt.watch,session)
  }

  async terms(chat:Chat, price?:number, watch?:WatchReturn) {
    const id = await chat.send(ui.terms(price ?? null,watch && 'trackId' in watch ? 'saved' : !!watch))
    if (price) this.consent = { id, price, expires:Date.now() + 15 * 60_000, watch }
    return id
  }

  // A receipt may offer a manual retry, never repeat a compound agent action or
  // silently spend the first paid search. Keep query text out of payment records.
  takeQuery(payload:string) {
    const blocked = this.blocked
    if (!blocked || blocked.invoice !== payload) return
    this.clearQuery()
    if (blocked.expires > Date.now()) return blocked.text
  }

  async show(chat:Chat, plans:Plans, page:string, blockedText?:string) {
    const { userId, chatId } = chat.owner
    if (userId !== chatId) return chat.send({
      ...plain('Тариф и бонусы доступны в личном чате.'),
      keyboard:{inline_keyboard:[[{ text:'Открыть тарифы', url:`https://t.me/${plans.username}?start=pro` }]]},
    })
    const { commerce, price, username, support } = plans
    const account = commerce.account(userId)
    if (page === 'terms') return this.terms(chat,price)
    if (page === 'paysupport' || page === 'support') return chat.send(ui.paySupport(support))
    if (page === 'invite') {
      return chat.send(ui.invite(ui.invitationLink(username,account),account.invites,account.bonus))
    }
    if (blockedText && blockedText.length <= 256) {
      this.blocked = {text:blockedText, expires:Date.now()+30*60_000}
    }
    return chat.send(ui.pro(price, account.pro ? date(account.until) : undefined, account.remaining, account.invites))
  }
  async accept(chat:Chat, plans:Plans, id:number, alerts:Alerts, session:Session) {
    const { userId, chatId, threadId } = chat.owner
    const consent = this.consent
    if (!consent || consent.id !== id || consent.expires <= Date.now() || consent.price !== plans.price || userId !== chatId) return false
    this.consent = undefined
    if (consent.watch && (!alerts.current(consent.watch,session) || plans.commerce.account(userId).pro)) return false
    const { amount, payload } = plans.commerce.invoice(userId,true)
    if (consent.watch) this.pendingWatch = { payload, watch:consent.watch }
    else if (this.blocked) this.blocked.invoice = payload
    const invoice = await chat.api.sendInvoice(chatId,'Tapalak Pro · 30 дней','30 поисков в день и до 10 подписок на новые объявления. Без автопродления.',
      payload,'XTR',[{label:'Pro · 30 дней', amount}],
      { message_thread_id:threadId, provider_token:'', start_parameter:'pro', protect_content:true })
    return invoice.message_id > 0
  }
}
