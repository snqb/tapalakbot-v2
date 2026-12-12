import type { Api } from 'grammy'
import { telegram } from './telegram'
import { runtime } from './runtime'

// An explicit operation: changing the bot profile is never part of health checks or cold start.
export async function configure(api: Api, enableTopics = false) {
  // Enabling private topics incurs a non-refundable 15% fee on Stars purchases.
  // Omitting the topic fields preserves the owner's current setting in either direction.
  await api.setMySettings({ callback_query_mode:'default', ...(enableTopics ? {
    has_topics_enabled:true, allows_users_to_create_topics:true, has_topic_sidebar:true,
  } : {}) })
  await api.setMyShortDescription('Поиск по Lalafo в Кыргызстане. Сравните цены и узнайте, когда появится нужный вариант.')
  await api.setMyDescription('Напишите, что ищете, город и бюджет. Например: «Ноутбук для учёбы в Оше до 25 000 сом». Покажу подходящие объявления с Lalafo, отмечу оговорки и помогу следить за новыми предложениями.' +
    (enableTopics ? ' Для каждой покупки можно открыть отдельную тему.' : ''))
  await api.setMyCommands([
    ['start','Начать поиск'], ['saved','Избранное и сравнение'], ['track','Мои уведомления'],
    ['prices','Цены в объявлениях'], ['city','Город поиска'], ['pro','Лимиты и доступ Pro'],
    ['invite','Пригласить друга'], ['reset','Очистить диалог'], ['help','Как искать'],
    ['terms','Условия покупки'], ['paysupport','Помощь с оплатой'], ['support','Связаться с поддержкой'],
  ].map(([command, description]) => ({ command, description })))
}

if (import.meta.main) {
  const { token, proxy, environment } = runtime(process.env)
  const [apply, topics, ...extra] = process.argv.slice(2)
  if (!token || apply !== '--apply' || (topics !== undefined && topics !== '--enable-topics-15pct') || extra.length) {
    throw new Error('Usage: bun run setup:telegram --apply [--enable-topics-15pct] with the intended token')
  }
  try { await configure(telegram(token, proxy, environment).api, !!topics) }
  catch { console.error('Telegram profile setup failed'); process.exitCode = 1 }
}
