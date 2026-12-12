import { REFERRAL_CAP } from '../commerce/schema'
import { esc, view, webUrl, type Button } from './base'

type Referrer = { code:string; invites:number }

export function invitationLink(username:string, account:Referrer) {
  const bot = `https://t.me/${username}`
  return account.invites < REFERRAL_CAP ? `${bot}?start=ref_${account.code}` : bot
}

function compose(url:string, text?:string) {
  const base = `https://t.me/share/url?url=${encodeURIComponent(url)}`
  return text ? `${base}&text=${encodeURIComponent(text)}` : base
}

export function canShare(url:string) {
  return url.startsWith('https://lalafo.kg/') && webUrl(url)
}

// The sender chooses both the chat and the final text. Never add their search,
// profile, saved list, seller copy, price or a personal link to the plain option.
export function shareListing(url:string, number:number, username:string, account:Referrer) {
  if (!canShare(url)) throw new Error('Missing Lalafo listing URL')
  const button:Button = {text:'Только объявление',url:compose(url),style:'primary'}
  const rows:Button[][] = [[button]]
  let info = ''
  if (account.invites < REFERRAL_CAP) {
    const text = `Искать на Lalafo через TapalakBot: ${invitationLink(username,account)}`
    rows.push([{text:'Объявление и приглашение',url:compose(url,text)}])
    info = `<p>С приглашением добавится ваша ссылка на бота. Если новый пользователь получит непустую подборку, вам обоим начислят по 3 поиска. Бонус действует для первых ${REFERRAL_CAP} друзей.</p>`
  }
  if (url.length <= 256) rows.push([{text:'Скопировать ссылку Lalafo',copy_text:{text:url}}])
  return view(`<h3>Поделиться объявлением № ${number}</h3>` +
    '<p>Выберите чат в Telegram. Перед отправкой можно изменить сообщение. Ваш запрос и избранное останутся в боте.</p>' + info, ...rows)
}

export function invite(url:string, invites=0, bonus=0) {
  const full = invites >= REFERRAL_CAP
  const intro = full ? `<h2>Бонус за ${REFERRAL_CAP} друзей получен</h2><p>Ссылкой по-прежнему можно делиться, но новых бонусов за приглашения не будет.</p>`
    : `<h2>Ещё 3 поиска за приглашение</h2><p>Отправьте ссылку тому, кто ещё не пользовался ботом. После первой подборки хотя бы с одним объявлением вы оба получите по 3 поиска.</p>`
  const summary = `<p>Друзей с подборкой: <b>${invites} из ${REFERRAL_CAP}</b><br/>Бонусных поисков осталось: <b>${bonus}</b></p>`
  if (!/^https:\/\/t\.me\/[A-Za-z0-9_]+(?:\?start=ref_[A-Za-z0-9_-]{1,60})?$/.test(url)) {
    return view(intro + '<p>Ссылку не удалось подготовить. Попробуйте /invite позже.</p>')
  }
  return view(intro + summary + `<p><a href="${esc(url)}">${esc(url)}</a></p>`,
    [{text:'Отправить другу',url:compose(url),style:'primary'},{text:'Скопировать',copy_text:{text:url}}])
}
