const app = document.querySelector('#app')
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const money = cents => currency.format(cents / 100)
const displayState = state => state.replaceAll('_', ' ')

function el(tag, text, options = {}) {
  const node = document.createElement(tag)
  if (text != null) node.textContent = text
  Object.assign(node, options)
  return node
}
function append(parent, ...children) { parent.append(...children); return parent }
function panel(title, ...children) { return append(el('section', null, { className: 'panel' }), el('h2', title), ...children) }
function message() {
  const node = el('p', '', { className: 'status' })
  node.setAttribute('role', 'status')
  return node
}
function labeled(text, input) {
  const label = el('label', text)
  label.append(input)
  return label
}
async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || 'Request failed')
  return data
}
function form(label, fields, status, submit, disabled = () => false) {
  const button = el('button', label)
  const node = append(el('form'), ...fields, button, status)
  node.addEventListener('submit', async event => {
    event.preventDefault()
    button.disabled = true
    try { await submit() }
    catch (error) { status.textContent = error.message }
    finally { button.disabled = disabled() }
  })
  return node
}
function orderList(orders) {
  return orders.length ? orders.map(order => append(el('div', null, { className: 'record' }),
    el('strong', order.id), el('p', order.items.join(', ') + ' · ' + money(order.total)),
    el('p', displayState(order.state), { className: 'muted' }),
    ...(order.tracking ? [append(el('details'), el('summary', order.tracking.carrier + ' · ' + order.tracking.number),
      append(el('ul'), ...order.tracking.events.map(event => el('li',
        displayState(event.state) + ' · ' + new Date(event.reportedAt).toLocaleString()))))] : [])))
    : [el('p', 'No orders yet.', { className: 'muted' })]
}

async function storefront() {
  const initial = await api('/api/store')
  if (initial.publicDemo) document.querySelector('nav a[href="/inbox"]').remove()
  const bag = JSON.parse(sessionStorage.getItem('fieldroom-bag') || '[]')
    .map(id => initial.products.find(product => product.id === id)).filter(Boolean)
  const heroLink = el('a', 'Explore the collection', { href: '#catalog', className: 'primary-link' })
  const heroIntro = append(el('div', null, { className: 'hero-intro' }),
    append(el('h1', 'Everyday gear.'), el('em', 'Outside ready.')),
    el('p', 'Bottles, bags, and drinkware for early starts and long weekends.'), heroLink)
  const grid = el('div', null, { className: 'grid' })
  const catalog = append(el('section', null, { id: 'catalog' }), el('h2', 'Shop the catalog'), grid)
  const bagContents = el('div')
  const checkoutStatus = message()
  const orders = el('div')
  const ticketList = el('div')
  const selectedOrder = el('select')
  const question = el('textarea', null, { rows: 3, required: true, maxLength: 2000 })
  const reply = message()

  function renderAccount(data) {
    const selection = selectedOrder.value
    orders.replaceChildren(...orderList(data.orders))
    selectedOrder.replaceChildren(el('option', 'No order selected', { value: '' }),
      ...data.orders.map(order => el('option', order.id, { value: order.id })))
    if (data.orders.some(order => order.id === selection)) selectedOrder.value = selection
    ticketList.replaceChildren(...(data.tickets.length ? data.tickets.map(ticket =>
      append(el('div', null, { className: 'record' }), el('strong', ticket.question),
        el('p', ticket.reply || 'Waiting for a staff reply.', { className: 'muted' }), el('small', ticket.id)))
      : [el('p', 'No support tickets yet.', { className: 'muted' })]))
  }
  const checkout = form('Continue to demo checkout', [], checkoutStatus, async () => {
    const { url } = await api('/api/checkout', { items: bag.map(product => product.id) })
    location.assign(url)
  }, () => bag.length === 0)
  function renderBag() {
    sessionStorage.setItem('fieldroom-bag', JSON.stringify(bag.map(product => product.id)))
    bagContents.replaceChildren()
    for (const [index, product] of bag.entries()) {
      const remove = el('button', 'Remove', { type: 'button', className: 'secondary' })
      remove.setAttribute('aria-label', 'Remove ' + product.name)
      remove.onclick = () => { bag.splice(index, 1); renderBag() }
      bagContents.append(append(el('div', null, { className: 'record' }),
        el('p', product.name + ' · ' + money(product.price)), remove))
    }
    bagContents.append(el('p', bag.length ? 'Total ' + money(bag.reduce((sum, item) => sum + item.price, 0)) : 'Your bag is empty.'))
    checkout.querySelector('button').disabled = bag.length === 0
  }
  for (const product of initial.products) {
    const add = el('button', 'Add to bag', { type: 'button' })
    add.onclick = () => {
      if (bag.length >= 25) { checkoutStatus.textContent = 'The bag holds up to 25 items.'; return }
      bag.push(product)
      renderBag()
      checkoutStatus.textContent = product.name + ' added to bag.'
    }
    const name = append(el('div', null, { className: 'product-name' }),
      append(el('div'), el('span', product.category, { className: 'category' }), el('h3', product.name)),
      el('span', money(product.price), { className: 'price' }))
    grid.append(append(el('article', null, { className: 'card ' + product.theme }),
      name, el('p', product.description), add))
  }
  const orderPanel = panel('Your orders', orders)
  orderPanel.id = 'orders'
  const refresh = el('button', 'Refresh orders and replies', { type: 'button', className: 'secondary' })
  const refreshStatus = message()
  refresh.onclick = async () => {
    try { renderAccount(await api('/api/store')); refreshStatus.textContent = 'Orders and replies updated.' }
    catch (error) { refreshStatus.textContent = error.message }
  }
  orderPanel.append(refresh, refreshStatus)
  question.placeholder = 'Ask about gear, returns, or an order…'
  const support = panel('Ask Fieldroom', form('Send question', [
    labeled('Question', question), labeled('Order (optional)', selectedOrder)
  ], reply, async () => {
    reply.textContent = 'Checking…'
    const result = await api('/api/support', { question: question.value, orderId: selectedOrder.value })
    reply.textContent = result.text
    if (result.type === 'handoff') renderAccount(await api('/api/store'))
  }))
  support.classList.add('support-composer')
  if (initial.publicDemo) support.append(el('p', 'Demo only. Please use fictional details.', { className: 'muted demo-note' }))
  const suggestions = el('div', null, { className: 'suggestions' })
  for (const [label, text] of [
    ['Bottle capacity', 'How much does the Trail Bottle hold?'],
    ['Returns', 'What is your return policy?'],
    ['Track my order', 'Where is my order?']
  ]) {
    const button = el('button', label, { type: 'button', className: 'secondary' })
    button.onclick = () => { question.value = text; question.focus() }
    suggestions.append(button)
  }
  support.append(suggestions)
  support.id = 'support'
  app.replaceChildren(append(el('div', null, { className: 'hero' }), heroIntro, support), catalog,
    append(el('div', null, { className: 'columns' }), panel('Your bag', bagContents, checkout), orderPanel),
    append(el('div', null, { className: 'columns' }), panel('Your support tickets', ticketList), panel('Store policies',
      ...initial.policies.map(policy => append(el('div', null, { className: 'record' }),
        el('h3', policy.id === 'returns' ? 'Returns' : 'Shipping'), el('p', policy.answer))))))
  renderBag()
  renderAccount(initial)
  const orderId = new URLSearchParams(location.search).get('order')
  if (initial.orders.some(order => order.id === orderId)) selectedOrder.value = orderId
}

async function checkoutPage() {
  document.title = 'Demo checkout | Fieldroom Supply'
  const id = new URLSearchParams(location.search).get('id') || ''
  const checkout = await api('/api/checkout?id=' + encodeURIComponent(id))
  const summary = append(el('ul'), ...checkout.items.map(item => el('li', item)))
  const status = message()
  const actions = el('div', null, { className: 'stack' })
  const link = el('a', 'Back to shop', { href: '/' })
  function show(result) {
    if (result.state === 'paid') {
      sessionStorage.removeItem('fieldroom-bag')
      status.textContent = 'Demo payment approved. Order ' + result.orderId
      link.textContent = 'View your order'
      link.href = '/?order=' + encodeURIComponent(result.orderId) + '#orders'
      actions.replaceChildren()
    } else if (result.state === 'cancelled') {
      status.textContent = 'Checkout cancelled.'
      actions.replaceChildren()
    } else if (result.state === 'declined') {
      status.textContent = 'Demo payment declined. You can try again.'
    }
  }
  for (const [outcome, label] of [['approve', 'Simulate payment approval'], ['decline', 'Simulate payment decline'], ['cancel', 'Cancel checkout']]) {
    const button = el('button', label, { type: 'button', className: outcome === 'approve' ? '' : 'secondary' })
    button.onclick = async () => {
      for (const control of actions.children) control.disabled = true
      try { show(await api('/api/checkout/result', { id, outcome })) }
      catch (error) { status.textContent = error.message }
      finally { for (const control of actions.children) control.disabled = false }
    }
    actions.append(button)
  }
  app.replaceChildren(panel('Demo checkout', el('p', 'Payments are simulated. No card details or charges.'),
    summary, el('p', 'Total ' + money(checkout.total), { className: 'price' }), actions, status, link))
  show(checkout)
}

async function inbox() {
  document.title = 'Support inbox | Fieldroom Supply'
  let data
  try { data = await api('/api/staff') }
  catch {
    const key = el('input', null, { type: 'password', required: true, autocomplete: 'current-password' })
    app.replaceChildren(panel('Staff sign-in', form('Sign in', [labeled('Staff key', key)], message(), async () => {
      await api('/api/staff/login', { key: key.value })
      await inbox()
    })))
    return
  }
  const tickets = data.tickets.map(ticket => {
    const card = append(el('article', null, { className: 'record' }), el('h3', ticket.question),
      el('p', [ticket.reply ? 'Answered' : 'Open', ticket.reason, ticket.orderId].filter(Boolean).join(' · ')),
      el('small', ticket.id))
    if (ticket.reply) card.append(el('p', ticket.reply))
    else {
      const reply = el('textarea', null, { rows: 3, maxLength: 2000, required: true })
      card.append(form('Send reply', [labeled('Reply', reply)], message(), async () => {
        await api('/api/staff/reply', { id: ticket.id, reply: reply.value })
        await inbox()
      }))
    }
    return card
  })
  const fulfillment = data.orders.map(order => {
    const state = el('select')
    state.append(...data.states.map(value => el('option', displayState(value), {
      value, selected: order.state === value, disabled: value === 'pending'
    })))
    return append(el('div', null, { className: 'record' }), el('strong', order.id),
      el('p', order.items.join(', ')),
      form('Publish demo scan', [labeled('Carrier scan', state)], message(), async () => {
        await api('/api/staff/status', { id: order.id, state: state.value })
        await inbox()
      }))
  })
  const refresh = el('button', 'Refresh inbox', { type: 'button', className: 'secondary' })
  refresh.onclick = () => inbox()
  app.replaceChildren(el('h1', 'Support inbox'), refresh,
    panel('Agent activity', ...(data.metrics.length ? data.metrics.map(metric =>
      el('p', metric.result + ' · ' + metric.count + ' requests · ' + metric.averageMs + ' ms average · ' + metric.modelIssues + ' model errors'))
      : [el('p', 'No support activity yet.')])),
    append(el('div', null, { className: 'columns' }),
      panel('Customer tickets', ...(tickets.length ? tickets : [el('p', 'No tickets yet.')])),
      panel('Carrier simulator', ...(fulfillment.length ? fulfillment : [el('p', 'No paid demo orders yet.')]))))
}

try { await (location.pathname === '/inbox' ? inbox() : location.pathname === '/checkout' ? checkoutPage() : storefront()) }
catch (error) { app.replaceChildren(el('p', error.message)) }
