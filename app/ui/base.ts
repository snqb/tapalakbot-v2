import type { InlineKeyboardButton, InlineKeyboardMarkup } from 'grammy/types'
import type { Card } from '../domain'

export type View = { html: string; keyboard: InlineKeyboardMarkup }
export type Button = InlineKeyboardButton
export const view = (html: string, ...rows: Button[][]): View => ({
  html, keyboard: { inline_keyboard: rows.filter(row => row.length) },
})
export const button = (text: string, callback_data: string): Button => {
  if (Buffer.byteLength(callback_data) > 64) throw new RangeError('Button data exceeds Telegram limit')
  return { text, callback_data }
}
export function control(prefix: string, token: string) {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(token)) throw new RangeError('Invalid view token')
  return (text: string, action: string) => button(text, `${prefix}:${token}:${action}`)
}
const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const esc = (s: string) => s.replace(/[&<>"']/g, ch => entities[ch]!)
export const titleOf = (c: Card) => c.title.trim() || 'Объявление'
export function webUrl(raw: string): boolean {
  if (!/^https?:\/\//i.test(raw) || /[\s\\\p{Cc}]/u.test(raw)) return false
  try { const url = new URL(raw); return !!url.hostname && !url.username && !url.password } catch { return false }
}
export function link(text: string, url: string) {
  return webUrl(url) ? `<a href="${esc(url)}">${esc(text)}</a>` : esc(text)
}
const formatter = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 21 })
export const amount = (n?: number | null) => n == null || !Number.isFinite(n) ? null : formatter.format(n).replaceAll(',', '\u202f')
export function unit(currency?: string | null) {
  const value = currency?.trim()
  return value ? /^(KGS|сом)$/i.test(value) ? 'сом' : value : null
}
export function money(c: Card) {
  const digits = amount(c.price)
  return digits == null ? 'Цена не указана' : `${digits} ${unit(c.currency) ?? 'валюта не указана'}`
}
export function fitsRich(html: string) {
  if (Buffer.byteLength(html) > 32767) return false
  const tags = html.match(/<[a-z]/gi)
  return !tags || tags.length <= 499
}
export function rich(html: string, ...rows: Button[][]) {
  if (!fitsRich(html)) throw new RangeError('Message exceeds Telegram limit')
  return view(html, ...rows)
}
export const chunks = <T>(items: T[], width: number) => Array.from(
  { length: Math.ceil(items.length / width) }, (_, i) => items.slice(i * width, (i + 1) * width),
)
