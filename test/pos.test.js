import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createPosServer } from '../server.js'

async function start(path) {
  const server = createPosServer(path)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const base = 'http://127.0.0.1:' + server.address().port
  return {
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
    state: async () => (await fetch(base + '/api/state')).json(),
    post: async body => {
      const res = await fetch(base + '/api/actions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      return { status: res.status, data: await res.json() }
    },
  }
}

test('shift, routing dua stasiun, pembayaran campuran, dan rekonsiliasi tetap tersimpan', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sakapatat-test-'))
  const path = join(dir, 'test.sqlite')
  let api = await start(path)
  let state = await api.state()
  const post = (action, fields = {}) => api.post({ action, version: state.version, requestId: randomUUID(), ...fields })
  async function advance(action, fields) {
    const result = await post(action, fields)
    assert.equal(result.status, 200, result.data.error)
    state = result.data
  }

  try {
    assert.equal((await post('open-table', { tableId: 'G01', guests: 2 })).status, 409)
    await advance('open-shift', { cashier: 'Kasir Demo', openingCash: 100000 })
    await advance('open-table', { tableId: 'G01', guests: 2 })
    assert.equal((await post('open-table', { tableId: 'G01', guests: 2 })).status, 409)
    const orderId = state.orders[0].id

    const fries = { productId: 'fries', quantity: 2, variantId: 'regular', option: 'Mayonnaise', price: 1 }
    const tea = { productId: 'tea', quantity: 1 }
    assert.equal((await post('send', { orderId, lines: [fries, { productId: 'missing', quantity: 1 }] })).status, 400)
    assert.equal((await api.state()).orders[0].lines.length, 0)

    const send = { action: 'send', version: state.version, requestId: randomUUID(), orderId, lines: [fries, tea] }
    const first = await api.post(send)
    assert.equal(first.status, 200)
    state = first.data
    const retry = await api.post(send)
    assert.equal(retry.status, 200)
    assert.equal(retry.data.version, state.version)
    assert.equal(retry.data.tickets.length, 2)
    assert.equal((await api.post({ ...send, lines: [tea] })).status, 409)
    assert.equal((await post('send', { orderId, lines: [tea], version: 0 })).status, 409)
    assert.deepEqual(state.tickets.map(ticket => ticket.station), ['dapur', 'bar'])
    assert.equal(state.orders[0].lines[0].price, 35000)

    await advance('send', { orderId, lines: [tea] })
    assert.equal(state.tickets.length, 3)
    assert.equal((await post('close-shift', { countedCash: 100000 })).status, 409)
    assert.equal((await post('pay', { orderId, method: 'tunai', amount: 115000, received: 115000 })).status, 409)
    await advance('pay', { orderId, method: 'tunai', amount: 50000, received: 60000 })
    assert.equal(state.orders[0].closedAt, undefined)
    await advance('pay', { orderId, method: 'qris', amount: 64000, reference: 'DEMO-QR-1' })
    assert.ok(state.orders[0].closedAt)
    assert.equal((await post('close-shift', { countedCash: 150000 })).status, 409)

    for (const ticket of state.tickets) {
      await advance('ticket', { ticketId: ticket.id })
      await advance('ticket', { ticketId: ticket.id })
    }
    assert.equal((await post('close-shift', { countedCash: 149000 })).status, 400)
    await advance('close-shift', { countedCash: 149000, note: 'Selisih demo' })

    await api.close()
    api = await start(path)
    const saved = await api.state()
    assert.deepEqual(saved.shifts[0].payments, { tunai: 50000, qris: 64000, kartu: 0 })
    assert.equal(saved.shifts[0].difference, -1000)
    assert.deepEqual(saved.orders, state.orders)
  } finally {
    await api.close()
    await rm(dir, { recursive: true, force: true })
  }
})
