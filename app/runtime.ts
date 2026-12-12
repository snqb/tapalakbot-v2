import { webUrl } from './ui/base'

type Env = Record<string, string | undefined>

// Profile updates, refunds and the running bot must select the same Telegram network.
// Test mode never borrows a production credential, webhook, relay or database.
export function runtime(env: Env) {
  const environment = env.TELEGRAM_ENV ?? 'prod'
  if (environment !== 'prod' && environment !== 'test') throw new Error('Invalid TELEGRAM_ENV')
  if (environment === 'test') {
    const token = env.TEST_BOT_TOKEN
    const botId = token?.match(/^([1-9]\d*):[\w-]+$/)?.[1]
    if (!token || !botId || token === env.BOT_TOKEN) throw new Error('Separate TEST_BOT_TOKEN required')
    const dir = `data/telegram-test/${botId}`
    return {
      environment, token, session:`${dir}/sessions.db`, monitor:`${dir}/monitor.db`,
      proxy:undefined, url:undefined, secret:undefined, host:'127.0.0.1',
      stars:env.TEST_PRO_STARS, contact:env.TEST_SUPPORT_CONTACT,
    } as const
  }
  if (env.TEST_BOT_TOKEN && (!env.TELEGRAM_ENV || env.TEST_BOT_TOKEN === env.BOT_TOKEN)) {
    throw new Error('Select TELEGRAM_ENV and use separate credentials')
  }
  return {
    environment, token:env.BOT_TOKEN, session:env.SESSION_DB_PATH, monitor:env.MONITOR_DB_PATH,
    proxy:env.TELEGRAM_PROXY_URL, url:env.WEBHOOK_URL, secret:env.TELEGRAM_WEBHOOK_SECRET,
    host:env.MONITOR_HOST || '127.0.0.1', stars:env.PRO_STARS, contact:env.SUPPORT_CONTACT,
  } as const
}

export function offer({ stars, contact }: Pick<ReturnType<typeof runtime>, 'stars'|'contact'>) {
  const price = stars ? Number(stars) : undefined
  const support = contact?.trim()
  if (price !== undefined) {
    if (!/^[1-9]\d*$/.test(stars!) || !Number.isSafeInteger(price)) throw new Error('Invalid Stars price')
    if (!support || (!/^@[A-Za-z0-9_]{5,32}$/.test(support) && !(support.startsWith('https://') && webUrl(support)))) {
      throw new Error('Set a reachable support contact before enabling sales')
    }
  }
  return { price, support }
}
