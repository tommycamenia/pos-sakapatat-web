import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

test('production authorizes staff, separates menus and stations, and audits each accepted mutation once', async () => {
  execFileSync(process.execPath, ['worker/build.mjs'])
  const { default: worker } = await import('../dist/server/index.js')
  const sqlite = new DatabaseSync(':memory:')
  for (const file of ['0000_pos.sql', '0001_staff.sql']) sqlite.exec(readFileSync('drizzle/' + file, 'utf8'))
  const DB = {
    prepare(sql) {
      const statement = sqlite.prepare(sql)
      const bind = (...values) => ({
        first: async () => statement.get(...values),
        all: async () => ({ results: statement.all(...values) }),
        run: () => ({ meta: statement.run(...values) }),
      })
      return { ...bind(), bind }
    },
    async batch(statements) {
      sqlite.exec('BEGIN')
      try {
        const results = statements.map(statement => statement.run())
        sqlite.exec('COMMIT')
        return results
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
  }
  const env = { DB, POS_OWNER_EMAIL: 'owner@example.test' }
  const send = async (path, user, body, id = user) => {
    const headers = { 'Content-Type': 'application/json' }
    if (user) {
      headers['oai-authenticated-user-id'] = id
      headers['oai-authenticated-user-email'] = user + '@example.test'
    }
    const response = await worker.fetch(new Request('https://example.test' + path, {
      method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined,
    }), env)
    return [response.status, await response.json()]
  }
  try {
    assert.equal((await send('/api/state'))[0], 401)
    assert.equal((await send('/api/state', 'unknown'))[0], 403)
    let [, state] = await send('/api/state', 'owner')
    assert.deepEqual(state.menu, [])
    assert.deepEqual(state.tables, [])
    const inputs = (action, fields) => ({ action, requestId: crypto.randomUUID(), version: state.version, ...fields })
    const mutate = async (user, action, fields) => {
      const body = inputs(action, fields)
      const [status, result] = await send('/api/actions', user, body)
      assert.equal(status, 200, result.error)
      state = result
      return body
    }
    const staff = (name, role, active = true) => send('/api/admin', 'owner', {
      email: name + '@example.test', name, role, active,
    })
    assert.equal((await send('/api/actions', 'owner', inputs('open-shift')))[0], 409)
    assert.equal((await staff('waiter', 'pelayan'))[0], 200)
    assert.equal((await staff('bar', 'bar'))[0], 200)
    assert.equal((await send('/api/admin', 'waiter'))[0], 403)
    assert.equal((await send('/api/state', 'waiter', undefined, 'different-user'))[0], 403)
    await mutate('owner', 'save-table', { id: 'G01', area: 'Garden', seats: 4, active: true })
    for (const station of ['dapur', 'bar']) {
      await mutate('owner', 'save-product', { id: station, name: station, category: 'Contoh',
        station, price: 10000, variants: [], options: [], active: true })
    }
    assert.equal((await send('/api/actions', 'waiter', inputs('open-shift', { openingCash: 0 })))[0], 403)
    await mutate('owner', 'open-shift', { cashier: 'spoofed', openingCash: 0 })
    assert.equal(state.shifts[0].cashier, 'Pemilik outlet')
    await mutate('waiter', 'open-table', { tableId: 'G01', guests: 2 })
    const orderId = state.orders[0].id
    const sent = await mutate('waiter', 'send', { orderId, lines: [
      { productId: 'dapur', quantity: 1 }, { productId: 'bar', quantity: 1 },
    ] })
    assert.equal((await send('/api/actions', 'waiter', sent))[0], 200)
    assert.equal((await send('/api/actions', 'owner', { ...sent, version: state.version }))[0], 409)
    const [, barState] = await send('/api/state', 'bar')
    assert.equal(barState.tickets.length, 1)
    assert.equal(barState.orders[0].lines[0].price, undefined)
    assert.equal(barState.orders[0].payments, undefined)
    assert.equal((await send('/api/actions', 'bar', inputs('ticket', { ticketId: state.tickets[0].id })))[0], 403)
    await mutate('bar', 'ticket', { ticketId: barState.tickets[0].id })
    assert.equal((await staff('waiter', 'pelayan', false))[0], 200)
    assert.equal((await send('/api/state', 'waiter'))[0], 403)
    const [, admin] = await send('/api/admin', 'owner')
    assert.equal(admin.audit.filter(event => event.action === 'send').length, 1)
    assert.equal(admin.audit.find(event => event.action === 'ticket').actor_name, 'bar')
    assert.equal(admin.audit.find(event => event.action === 'save-product').actor_name, 'Pemilik outlet')
    assert.equal(admin.audit.filter(event => event.action === 'save-staff').length, 3)
  } finally {
    sqlite.close()
  }
})
