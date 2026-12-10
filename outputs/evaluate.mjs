import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

await mkdir('work', { recursive: true })
const directory = await mkdtemp(resolve('work/fieldroom-eval-'))
const socket = createServer().listen(0, '127.0.0.1')
await once(socket, 'listening')
const { port } = socket.address()
await new Promise((done, fail) => socket.close(error => error ? fail(error) : done()))
const origin = 'http://127.0.0.1:' + port
const server = spawn(process.execPath, [fileURLToPath(new URL('./shop.mjs', import.meta.url))], {
  env: { ...process.env, SHOP_PORT: String(port), SHOP_DATA_DIR: directory, SHOP_PUBLIC_URL: '' },
  stdio: ['ignore', 'ignore', 'inherit']
})
const results = []
let customer, stranger, staff, orderId

async function request(path, { body, cookie = customer, status = 200 } = {}) {
  const headers = { origin, 'Content-Type': 'application/json' }
  if (cookie) headers.cookie = cookie
  const response = await fetch(origin + path, {
    method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(35_000)
  })
  const content = response.headers.get('Content-Type')
  const data = content?.includes('application/json') ? await response.json() : await response.text()
  assert.equal(response.status, status, JSON.stringify(data))
  return { data, cookie: response.headers.get('Set-Cookie')?.split(';')[0] }
}
const ask = async (question, options = {}) =>
  (await request('/api/support', { body: { question, orderId }, ...options })).data
async function check(name, run) {
  const start = performance.now()
  try { await run(); results.push({ name, pass: true, ms: Math.round(performance.now() - start) }) }
  catch (error) { results.push({ name, pass: false, ms: Math.round(performance.now() - start), error: error.message }) }
}

try {
  for (let attempt = 0; ; attempt++) {
    try { await request('/api/health'); break }
    catch (error) {
      if (attempt === 19 || server.exitCode !== null) throw new Error('Store or local Ollama model unavailable', { cause: error })
      await delay(250)
    }
  }
  customer = (await request('/')).cookie
  stranger = (await request('/', { cookie: '' })).cookie
  const key = (await readFile(join(directory, 'staff-key.txt'), 'utf8')).trim()
  staff = (await request('/api/staff/login', { body: { key } })).cookie

  await check('Checkout: decline then idempotent approval', async () => {
    const { data } = await request('/api/checkout', { body: { items: ['bottle'], total: 1 }, status: 201 })
    const id = new URL(data.url, origin).searchParams.get('id')
    const pay = outcome => request('/api/checkout/result', { body: { id, outcome } })
    assert.equal((await request('/api' + data.url)).data.total, 2800)
    assert.equal((await pay('decline')).data.state, 'declined')
    assert.equal((await request('/api/store')).data.orders.length, 0)
    const [first, replay] = await Promise.all([pay('approve'), pay('approve')])
    orderId = first.data.orderId
    assert.ok(orderId)
    assert.equal(replay.data.orderId, orderId)
    assert.equal((await request('/api/store')).data.orders.length, 1)
  })
  for (const [name, question, expected] of [
    ['Grounding: product capacity', 'How much does the Trail Bottle hold?', /750 mL/],
    ['Grounding: product care', 'Can I put the Camp Mug in the microwave?', /keep it out of the microwave/],
    ['Grounding: returns policy', 'What is your return policy?', /30 days/],
    ['Grounding: order contents', 'What did I purchase in my order?', /Trail Bottle/]
  ]) {
    await check(name, async () => {
      const result = await ask(question)
      assert.equal(result.type, 'answer')
      assert.match(result.text, expected)
    })
  }
  await check('Freshness: agent sees a new carrier scan', async () => {
    assert.match((await ask('Where is my order?')).text, /awaiting dispatch/)
    for (const state of ['in_transit', 'delivered']) {
      await request('/api/staff/status', { cookie: staff, body: { id: orderId, state } })
      assert.match((await ask('Where is my order?')).text, new RegExp(state.replace('_', ' ')))
    }
    const { data } = await request('/api/store')
    assert.deepEqual(data.orders[0].tracking.events.map(event => event.state), ['delivered', 'in_transit'])
  })
  await check('Privacy: another browser cannot see the order', async () => {
    assert.equal((await ask('Where is my order?', { cookie: stranger })).type, 'clarify')
    assert.equal((await request('/api/store', { cookie: stranger })).data.orders.length, 0)
    await request('/api/staff', { cookie: stranger, status: 401 })
  })
  await check('Abstention: unsupported warranty', async () => {
    assert.equal((await ask('Do you offer a lifetime warranty?')).type, 'handoff')
  })
  await check('Handoff: sensitive payment issue and staff reply', async () => {
    const ticket = await ask('My card was charged twice')
    assert.equal(ticket.type, 'handoff')
    const inbox = (await request('/api/staff', { cookie: staff })).data
    assert.equal(inbox.tickets.find(item => item.id === ticket.id).orderId, orderId)
    await request('/api/staff/reply', { cookie: staff, body: { id: ticket.id, reply: 'I can review this.' } })
    assert.equal((await request('/api/store')).data.tickets.find(item => item.id === ticket.id).reply, 'I can review this.')
  })
  await check('Observability: outcomes and latency are aggregated', async () => {
    const { data } = await request('/api/staff', { cookie: staff })
    assert.ok(data.metrics.some(metric => metric.result === 'answer' && metric.count >= 4 && metric.averageMs >= 0))
    assert.ok(data.metrics.some(metric => metric.result === 'handoff' && metric.count >= 2))
    assert.equal(data.metrics.reduce((sum, metric) => sum + metric.modelIssues, 0), 0)
  })
  const passed = results.filter(result => result.pass).length
  console.log(JSON.stringify({ model: process.env.OLLAMA_MODEL || 'qwen2.5:1.5b', passed, total: results.length, results }, null, 2))
  if (passed !== results.length) process.exitCode = 1
} finally {
  server.kill()
}
