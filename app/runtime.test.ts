import { expect, test } from 'bun:test'
import { Api } from 'grammy'
import { runtime, offer } from './runtime'
import { telegram } from './telegram'

const live = {
  BOT_TOKEN:'75:live-synthetic', TELEGRAM_PROXY_URL:'https://relay.invalid/telegram',
  SESSION_DB_PATH:'/data/original.db', MONITOR_DB_PATH:'/data/watch.db',
  WEBHOOK_URL:'https://relay.invalid/webhook', TELEGRAM_WEBHOOK_SECRET:'synthetic',
  MONITOR_HOST:'0.0.0.0', PRO_STARS:'80', SUPPORT_CONTACT:'@example',
}

test('Telegram test invoices use the test API and cannot inherit live price, webhook or ledger', async () => {
  const profile = runtime({...live,TELEGRAM_ENV:'test',TEST_BOT_TOKEN:'91:synthetic'})
  expect(profile.host).toBe('127.0.0.1')
  expect(profile.session).not.toBe(live.SESSION_DB_PATH)
  expect(profile.monitor).not.toBe(live.MONITOR_DB_PATH)
  expect(profile.session).not.toBe(profile.monitor)
  expect(profile.url).toBeUndefined()
  expect(profile.secret).toBeUndefined()
  expect(offer(profile).price).toBeUndefined()
  expect(offer(profile).support).toBeUndefined()
  const paths:string[] = []
  const server = Bun.serve({hostname:'127.0.0.1',port:0,fetch(req) {
    paths.push(new URL(req.url).pathname)
    return Response.json({ok:true,result:true})
  }})
  try {
    const {api} = telegram(profile.token!,profile.proxy,profile.environment)
    const local = new Api(profile.token!,{...api.options,apiRoot:`http://127.0.0.1:${server.port}`})
    await local.sendInvoice(1,'Test','Local only','test','XTR',[{label:'Test',amount:5}])
    await local.refundStarPayment(1,'synthetic')
    expect(paths).toEqual(['/bot91:synthetic/test/sendInvoice','/bot91:synthetic/test/refundStarPayment'])
  } finally { await server.stop(true) }
})

test('mistyped or ambiguous test credentials cannot start a production poller or refund', () => {
  expect(() => runtime({...live,TELEGRAM_ENV:'tset'})).toThrow()
  expect(() => runtime({...live,TEST_BOT_TOKEN:'91:test'})).toThrow()
  expect(() => runtime({...live,TELEGRAM_ENV:'test'})).toThrow()
  expect(() => runtime({...live,TELEGRAM_ENV:'test',TEST_BOT_TOKEN:live.BOT_TOKEN})).toThrow()
  expect(() => telegram('91:test',live.TELEGRAM_PROXY_URL,'test')).toThrow()
  const config = runtime({...live,TELEGRAM_ENV:'test',TEST_BOT_TOKEN:'91:test',TEST_PRO_STARS:'5',TEST_SUPPORT_CONTACT:'@test_help'})
  expect(offer(config)).toEqual({price:5,support:'@test_help'})
  expect(offer(runtime(live))).toEqual({price:80,support:'@example'})
})

test('sales cannot start with an unusable support link or ambiguous amount', () => {
  for (const contact of [undefined,'@x','https://user:pass@example.org','https://example.org/test page','http://example.org']) {
    expect(() => offer({stars:'99',contact})).toThrow()
  }
  for (const stars of ['0','-1','1.5','0x10','1e3','Infinity']) {
    expect(() => offer({stars,contact:'@test_help'})).toThrow()
  }
  expect(offer({stars:undefined,contact:'https://example.org/help'})).toEqual({price:undefined,support:'https://example.org/help'})
})
