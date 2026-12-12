import { Commerce } from './commerce'
import { Dispatcher } from './dispatch'
import { probe } from './market'
import { Monitor } from './monitor'
import { search } from './search'
import { openDatabase, Store } from './store'
import { Chat, telegram } from './telegram'
import { Transport } from './transport'
import { notification } from './ui'
import { runtime, offer } from './runtime'
import { withUsage } from './commerce/usage'

async function start() {
  const env = process.env
  const profile = runtime(env)
  const { token, url, secret, host, environment } = profile
  const { price, support } = offer(profile)
  if (!token || !env.OPENROUTER_API_KEY) throw new Error('Bot and model credentials required')
  if (!!url !== !!secret || (secret && !/^[\w-]{1,256}$/.test(secret))) throw new Error('Invalid webhook configuration')
  if (host !== '127.0.0.1' && host !== '::1' && !env.MONITOR_ADMIN_TOKEN) throw new Error('Missing monitor authorization')
  const { api } = telegram(token,profile.proxy,environment)
  const { username, has_topics_enabled } = await api.getMe()
  if (price && has_topics_enabled) console.warn('sales.private_topics_fee_15_percent')
  if (!username) throw new Error('Missing bot username')
  const sessions = openDatabase(profile.session || 'data/tapalakbot-sessions.db')
  const store = new Store(sessions)
  const commerce = new Commerce(sessions,price)
  commerce.recoverReservations()
  const prices = openDatabase(profile.monitor || 'data/tapalakbot-monitor.db')
  const monitor = new Monitor(prices,(...args) => withUsage(sessions,'monitor',() => search(...args)),
    (owner,track,cards) => new Chat(api,owner).send(notification(cards,track)),
    uid => commerce.account(uid).pro)
  const dispatch = new Dispatcher(api,{ store, monitor, plans:{ commerce, username, price, support } })
  const transport = new Transport(dispatch,secret)
  const server = Bun.serve({ hostname:environment === 'test' ? host : undefined,
    port:Number(env.PORT || 8080), maxRequestBodySize:2_000_000, fetch:transport.handle })
  const internal = Bun.serve({ hostname:host, port:Number(env.MONITOR_PORT || 8787), fetch:req => monitor.handle(req) })
  await transport.start(api,url)
  let activeTick:Promise<void> | undefined
  const tick = () => activeTick ??= monitor.tick().catch(() => console.warn('monitor.tick_failed'))
    .finally(() => { activeTick = undefined })
  const scan = () => monitor.scan().catch(() => console.warn('monitor.scan_incomplete'))
  const refresh = async () => { transport.marketplace = await probe(); dispatch.prune() }
  const timers = [setInterval(tick,60_000),setInterval(refresh,60_000),setInterval(scan,4*60*60_000)]
  void refresh(); void tick(); void scan()
  console.info(JSON.stringify({event:'started',environment,transport:url ? 'webhook' : 'polling',sales:!!price}))
  async function stop() {
    transport.stop()
    timers.forEach(clearInterval)
    setTimeout(() => process.exit(1),25_000).unref()
    await Promise.all([server.stop(),internal.stop()])
    await Promise.all([dispatch.drain(),activeTick])
    process.exit(0)
  }
  process.once('SIGTERM',stop)
  process.once('SIGINT',stop)
}

if (import.meta.main) start().catch(error => {
  console.error('Startup failed:',error?.name, error?.error_code ?? '')
  process.exit(1)
})
