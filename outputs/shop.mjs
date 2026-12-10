import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { answer, identify } from './agent.mjs'

const port = Number(process.env.SHOP_PORT || 4173)
const origin = 'http://127.0.0.1:' + port
const publicOrigin = process.env.SHOP_PUBLIC_URL ? new URL(process.env.SHOP_PUBLIC_URL) : null
const localHost = new URL(origin).host
let publicWindow = 0
let publicRequests = 0
let publicInference = 0
const data = resolve(process.env.SHOP_DATA_DIR || 'work/shop-data')
mkdirSync(data, { recursive: true, mode: 0o700 })
const keyPath = resolve(data, 'staff-key.txt')
try { writeFileSync(keyPath, randomBytes(24).toString('hex'), { flag: 'wx', mode: 0o600 }) }
catch (error) { if (error.code !== 'EEXIST') throw error }
const staffKey = readFileSync(keyPath, 'utf8').trim()
const equal = (a, b) => timingSafeEqual(hash(a), hash(b))
function hash(value) { return createHash('sha256').update(value).digest() }
const staffToken = randomBytes(32).toString('hex')
const db = new DatabaseSync(resolve(data, 'shop.sqlite'))
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS customers (id TEXT PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY, customerId TEXT NOT NULL, items TEXT NOT NULL,
    total INTEGER NOT NULL, state TEXT NOT NULL, updatedAt TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tickets (
    id TEXT PRIMARY KEY, customerId TEXT NOT NULL, orderId TEXT, reason TEXT NOT NULL,
    question TEXT NOT NULL, createdAt TEXT NOT NULL, reply TEXT
  );
  CREATE TABLE IF NOT EXISTS checkouts (
    id TEXT PRIMARY KEY, customerId TEXT NOT NULL, items TEXT NOT NULL,
    total INTEGER NOT NULL, state TEXT NOT NULL, orderId TEXT
  );
  CREATE TABLE IF NOT EXISTS carrier_events (
    eventId INTEGER PRIMARY KEY, orderId TEXT NOT NULL, state TEXT NOT NULL, reportedAt TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS agent_metrics (
    id INTEGER PRIMARY KEY, result TEXT NOT NULL, latencyMs INTEGER NOT NULL,
    modelIssue INTEGER NOT NULL, createdAt TEXT NOT NULL
  );
`)
const get = (sql, ...params) => db.prepare(sql).get(...params)
const all = (sql, ...params) => db.prepare(sql).all(...params)
const run = (sql, ...params) => db.prepare(sql).run(...params)
const readAsset = name => readFileSync(new URL(name, import.meta.url))
const catalog = () => JSON.parse(readAsset('./shop-data.json'))
const states = ['pending', 'label_created', 'in_transit', 'out_for_delivery', 'delivered', 'exception']
const orderView = row => {
  const events = all('SELECT state, reportedAt FROM carrier_events WHERE orderId = ? ORDER BY eventId DESC', row.id)
  return { ...row, items: JSON.parse(row.items), tracking: events.length
    ? { carrier: 'Fieldroom Parcel (demo)', number: 'FP' + row.id.slice(3), events }
    : null }
}
function transaction(action) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = action()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
function cookie(req, name) {
  return req.headers.cookie?.match(new RegExp('(?:^|; )' + name + '=([a-f0-9]+)(?:;|$)'))?.[1] || ''
}
function setCookie(res, name, token, secure = false) {
  res.setHeader('Set-Cookie', name + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000' + (secure ? '; Secure' : ''))
}
function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}
async function payload(req) {
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > 16000) throw new Error('Request too large')
    chunks.push(chunk)
  }
  const value = JSON.parse(Buffer.concat(chunks).toString())
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid request')
  return value
}

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'")
  let url
  try { url = new URL(req.url, origin) }
  catch { return send(res, 400, { error: 'Invalid request URL' }) }
  const path = url.pathname
  const isPublic = Boolean(publicOrigin && req.headers.host === publicOrigin.host)
  if (!isPublic && (req.headers.host !== localHost || req.headers['cf-ray'])) return send(res, 403, { error: 'Invalid host' })
  if (isPublic && (path === '/inbox' || path.startsWith('/api/staff'))) return send(res, 404, { error: 'Staff inbox is available locally' })
  if (req.method === 'POST' && req.headers.origin !== (isPublic ? publicOrigin.origin : origin)) return send(res, 403, { error: 'Invalid origin' })
  if (isPublic && (req.method === 'POST' || path === '/')) {
    const minute = Math.floor(Date.now() / 60_000)
    if (minute !== publicWindow) { publicWindow = minute; publicRequests = 0 }
    if (++publicRequests > 60) return send(res, 429, { error: 'Demo is busy. Try again in a minute.' })
  }
  const staff = equal(cookie(req, 'staff'), staffToken)
  let customerId = cookie(req, 'customer')
  try {
    if (req.method === 'GET') {
      const assets = {
        '/': ['./shop.html', 'text/html'],
        '/inbox': ['./shop.html', 'text/html'],
        '/checkout': ['./shop.html', 'text/html'],
        '/shop.css': ['./shop.css', 'text/css'],
        '/shop-ui.mjs': ['./shop-ui.mjs', 'text/javascript'],
        '/fieldroom-hero.webp': ['./fieldroom-hero.webp', 'image/webp']
      }
      if (Object.hasOwn(assets, path)) {
        if (path === '/' && !get('SELECT id FROM customers WHERE id = ?', customerId)) {
          customerId = randomBytes(32).toString('hex')
          run('INSERT INTO customers VALUES (?)', customerId)
          setCookie(res, 'customer', customerId, isPublic)
        }
        const [file, type] = assets[path]
        res.writeHead(200, { 'Content-Type': type.startsWith('image/') ? type : type + '; charset=utf-8' })
        return res.end(readAsset(file))
      }
      if (path === '/api/health') {
        let ready = false
        try {
          const response = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(1500) })
          const model = process.env.OLLAMA_MODEL || 'qwen2.5:1.5b'
          ready = response.ok && (await response.json()).models.some(item => item.name === model || item.name === model + ':latest')
        } catch { /* Unreachable Ollama is a normal degraded state. */ }
        return send(res, ready ? 200 : 503, { store: 'ready', ollama: ready ? 'ready' : 'unavailable' })
      }
      if (path === '/api/store') return send(res, 200, {
        ...catalog(),
        publicDemo: isPublic,
        orders: all('SELECT id, items, total, state, updatedAt FROM orders WHERE customerId = ? ORDER BY rowid DESC', customerId).map(orderView),
        tickets: all('SELECT id, question, reply FROM tickets WHERE customerId = ? ORDER BY rowid DESC', customerId)
      })
      if (path === '/api/checkout') {
        const row = get('SELECT id, items, total, state, orderId FROM checkouts WHERE id = ? AND customerId = ?', url.searchParams.get('id') || '', customerId)
        if (!row) return send(res, 404, { error: 'Checkout not found in this browser' })
        return send(res, 200, { ...row, items: JSON.parse(row.items) })
      }
      if (path === '/api/staff') {
        if (!staff) return send(res, 401, { error: 'Staff sign-in required' })
        return send(res, 200, {
          states,
          metrics: all('SELECT result, COUNT(*) AS count, ROUND(AVG(latencyMs)) AS averageMs, SUM(modelIssue) AS modelIssues FROM agent_metrics GROUP BY result ORDER BY result'),
          orders: all('SELECT id, items, total, state, updatedAt FROM orders ORDER BY rowid DESC').map(orderView),
          tickets: all('SELECT id, orderId, reason, question, createdAt, reply FROM tickets ORDER BY rowid DESC')
        })
      }
    }
    if (req.method === 'POST') {
      let body
      try { body = await payload(req) }
      catch { return send(res, 400, { error: 'Invalid request body' }) }
      if (path === '/api/staff/login') {
        if (typeof body.key !== 'string' || !equal(body.key, staffKey)) return send(res, 401, { error: 'Invalid staff key' })
        setCookie(res, 'staff', staffToken)
        return send(res, 200, { ok: true })
      }
      if (path.startsWith('/api/staff/')) {
        if (!staff) return send(res, 401, { error: 'Staff sign-in required' })
        if (typeof body.id !== 'string') return send(res, 400, { error: 'A record ID is required' })
        if (path === '/api/staff/status' && states.slice(1).includes(body.state)) {
          const recorded = transaction(() => {
            const order = get('SELECT state FROM orders WHERE id = ?', body.id)
            if (!order) return false
            if (order.state === body.state) return true
            const timestamp = new Date().toISOString()
            run('INSERT INTO carrier_events (orderId, state, reportedAt) VALUES (?, ?, ?)', body.id, body.state, timestamp)
            run('UPDATE orders SET state = ?, updatedAt = ? WHERE id = ?', body.state, timestamp, body.id)
            return true
          })
          return send(res, recorded ? 200 : 404, { ok: recorded })
        }
        if (path === '/api/staff/reply' && typeof body.reply === 'string' && body.reply.trim() && body.reply.length <= 2000) {
          const result = run('UPDATE tickets SET reply = ? WHERE id = ? AND reply IS NULL', body.reply.trim(), body.id)
          return send(res, result.changes ? 200 : 409, result.changes ? { ok: true } : { error: 'Ticket is unavailable or already answered' })
        }
        return send(res, 400, { error: 'Invalid staff action' })
      }
      if (!get('SELECT id FROM customers WHERE id = ?', customerId)) return send(res, 401, { error: 'Open the storefront first' })
      const { products, policies } = catalog()
      if (path === '/api/checkout') {
        if (!Array.isArray(body.items) || !body.items.length || body.items.length > 25) {
          return send(res, 400, { error: 'Add 1–25 items to the bag' })
        }
        const items = body.items.map(id => products.find(product => product.id === id))
        if (items.some(item => !item)) return send(res, 400, { error: 'Unknown product' })
        const id = randomBytes(24).toString('hex')
        run('INSERT INTO checkouts VALUES (?, ?, ?, ?, ?, NULL)', id, customerId, JSON.stringify(items.map(item => item.name)),
          items.reduce((total, item) => total + item.price, 0), 'pending')
        return send(res, 201, { url: '/checkout?id=' + id })
      }
      if (path === '/api/checkout/result') {
        if (typeof body.id !== 'string' || !['approve', 'decline', 'cancel'].includes(body.outcome)) {
          return send(res, 400, { error: 'Invalid demo payment request' })
        }
        const result = transaction(() => {
          const checkout = get('SELECT * FROM checkouts WHERE id = ? AND customerId = ?', body.id, customerId)
          if (!checkout) return null
          if (checkout.state === 'paid' || checkout.state === 'cancelled') {
            return { state: checkout.state, orderId: checkout.orderId }
          }
          if (body.outcome !== 'approve') {
            const state = body.outcome === 'decline' ? 'declined' : 'cancelled'
            run('UPDATE checkouts SET state = ? WHERE id = ?', state, checkout.id)
            return { state }
          }
          const orderId = 'FR-' + randomBytes(6).toString('hex').toUpperCase()
          run('INSERT INTO orders VALUES (?, ?, ?, ?, ?, ?)', orderId, customerId, checkout.items,
            checkout.total, 'pending', new Date().toISOString())
          run("UPDATE checkouts SET state = 'paid', orderId = ? WHERE id = ?", orderId, checkout.id)
          return { state: 'paid', orderId }
        })
        return result ? send(res, 200, result) : send(res, 404, { error: 'Checkout not found in this browser' })
      }
      if (path === '/api/support') {
        if (typeof body.question !== 'string') return send(res, 400, { error: 'Enter a question' })
        if (isPublic && publicInference >= 2) return send(res, 429, { error: 'Demo support is busy. Try again shortly.' })
        const row = typeof body.orderId === 'string' && get('SELECT * FROM orders WHERE id = ? AND customerId = ?', body.orderId, customerId)
        const order = row ? { ...orderView(row), shipmentId: row.id } : null
        const started = performance.now()
        let modelIssue = 0
        if (isPublic) publicInference++
        let result
        try {
          result = await answer({
          question: body.question, customerId, orderId: order?.id,
          store: {
            orders: order ? [order] : [],
            knowledge: [...policies, ...products.map(product => ({
              id: product.id, keywords: product.keywords,
              topic: product.name + ' product information described here: ' + product.description,
              answer: product.name + ' — ' + product.description
            }))]
          },
          classify: async (question, knowledge) => {
            try { return await identify(question, knowledge, { localOnly: true }) }
            catch (error) { modelIssue = 1; throw error }
          },
          status: async id => {
            const order = get('SELECT state, updatedAt FROM orders WHERE id = ? AND customerId = ?', id, customerId)
            const event = order && get('SELECT state, reportedAt FROM carrier_events WHERE orderId = ? ORDER BY eventId DESC LIMIT 1', id)
            return event ? { state: event.state, updatedAt: event.reportedAt } : order
          },
          queue: async ticket => {
            run('INSERT INTO tickets (id, customerId, orderId, reason, question, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
              ticket.id, customerId, ticket.orderId ?? null, ticket.reason, ticket.question, ticket.createdAt)
          }
          })
        } finally {
          if (isPublic) publicInference--
        }
        try {
          run('INSERT INTO agent_metrics (result, latencyMs, modelIssue, createdAt) VALUES (?, ?, ?, ?)',
            result.type, Math.round(performance.now() - started), modelIssue, new Date().toISOString())
        } catch (error) {
          console.error('Agent metrics could not be recorded:', error.name)
        }
        return send(res, 200, result)
      }
    }
    return send(res, 404, { error: 'Page not found' })
  } catch (error) {
    console.error(error.name, error.message)
    return send(res, 500, { error: 'The store could not complete the request' })
  }
})
server.listen(port, '127.0.0.1', () => console.log('Store: ' + origin + ' | Inbox: ' + origin + '/inbox'))
