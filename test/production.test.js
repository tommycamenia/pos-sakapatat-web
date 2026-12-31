import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { pbkdf2Sync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

test('production enforces all local staff roles, rotation, revocation, and individual audit', async () => {
  execFileSync(process.execPath, ['worker/build.mjs'])
  const { default: worker } = await import('../dist/server/index.js')
  const sqlite = new DatabaseSync(':memory:')
  for (const file of ['0000_pos.sql', '0001_staff.sql', '0002_admin_login.sql', '0003_staff_accounts.sql']) sqlite.exec(readFileSync('drizzle/' + file, 'utf8'))
  const DB = {
    prepare(sql) {
      const statement = sqlite.prepare(sql)
      const bind = (...values) => ({
        first: async () => statement.get(...values),
        all: async () => ({ results: statement.all(...values) }),
        run: () => sql.includes('RETURNING') ?
          { results: statement.all(...values) } : { meta: statement.run(...values) },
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
  const password = 'test-only-long-password'
  const salt = Buffer.alloc(32, 5)
  const verifier = salt.toString('hex') + ':' + pbkdf2Sync(password, salt, 100000, 32, 'sha256').toString('hex')
  const env = { DB, POS_ADMIN_VERIFIER: verifier }
  const send = (path, options = {}) => {
    const headers = { 'Content-Type': 'application/json', Origin: options.origin ?? 'https://example.test' }
    if (options.cookie) headers.Cookie = options.cookie
    if (options.ip) headers['CF-Connecting-IP'] = options.ip
    if (options.identity) {
      headers['oai-authenticated-user-id'] = 'old-user'
      headers['oai-authenticated-user-email'] = 'owner@example.test'
    }
    return worker.fetch(new Request('https://example.test' + path, {
      method: options.method ?? (options.body ? 'POST' : 'GET'),
      headers, body: options.body ? JSON.stringify(options.body) : undefined,
    }), env)
  }
  try {
    assert.equal((await send('/api/state', { identity: true })).status, 401)
    assert.equal((await send('/api/admin')).status, 401)
    const credentials = { username: 'admin', password }
    assert.equal((await send('/api/login', { body: credentials, origin: 'https://elsewhere.test' })).status, 403)
    for (let index = 0; index < 5; index++) {
      assert.equal((await send('/api/login', { body: { ...credentials, password: 'wrong' }, ip: '192.0.2.2' })).status, 401)
    }
    assert.equal((await send('/api/login', { body: credentials, ip: '192.0.2.2' })).status, 429)
    const loginResponse = await send('/api/login', { body: credentials, ip: '192.0.2.3' })
    assert.equal(loginResponse.status, 200)
    const setCookie = loginResponse.headers.get('set-cookie')
    assert.match(setCookie, /HttpOnly; Secure; SameSite=Strict/)
    const cookie = setCookie.split(';')[0]
    assert.notEqual(sqlite.prepare('SELECT token_hash FROM pos_sessions').get().token_hash, cookie.split('=')[1])
    let state = await (await send('/api/state', { cookie })).json()
    assert.equal(state.actor.role, 'admin')
    assert.deepEqual(state.menu, [])
    assert.deepEqual(state.tables, [])

    async function action(action, fields) {
      const body = { action, version: state.version, requestId: crypto.randomUUID(), ...fields }
      const response = await send('/api/actions', { cookie, body })
      assert.equal(response.status, 200, await response.clone().text())
      state = await response.json()
      return body
    }
    const table = await action('save-table', { id: 'G01', area: 'Garden', seats: 4, active: true })
    assert.equal((await send('/api/actions', { cookie, body: table })).status, 200)
    const admin = await (await send('/api/admin', { cookie })).json()
    assert.equal(admin.audit.filter(event => event.action === 'save-table').length, 1)
    assert.equal(admin.audit.find(event => event.action === 'login').actor_name, 'Admin')
    let nextIp = 10
    async function signIn(username, password) {
      const response = await send('/api/login', { body: { username, password }, ip: '192.0.2.' + nextIp++ })
      const data = await response.json()
      assert.equal(response.status, 200, data.error)
      return { cookie: response.headers.get('set-cookie').split(';')[0], data }
    }
    async function staffRequest(body) {
      const response = await send('/api/staff', { cookie, body })
      assert.equal(response.status, 200, await response.clone().text())
      return response.json()
    }
    const roles = ['admin', 'supervisor', 'kasir', 'pelayan', 'dapur', 'bar']
    const userCookies = {}
    const newPassword = 'new-test-only-password'
    for (const role of roles) {
      const username = role + '-test'
      const staff = await staffRequest({ operation: 'create', username, name: role + ' Test', role, active: true })
      const temporary = await signIn(username, staff.temporaryPassword)
      assert.equal(temporary.data.mustChangePassword, true)
      assert.equal((await send('/api/state', { cookie: temporary.cookie })).status, 403)
      assert.equal((await send('/api/staff', { cookie: temporary.cookie })).status, 403)
      const changed = await send('/api/password', {
        cookie: temporary.cookie,
        body: { currentPassword: staff.temporaryPassword, newPassword },
      })
      assert.equal(changed.status, 200, await changed.clone().text())
      assert.equal((await send('/api/state', { cookie: temporary.cookie })).status, 401)
      const session = await signIn(username, newPassword)
      assert.equal(session.data.mustChangePassword, false)
      userCookies[role] = session.cookie
      const data = await (await send('/api/state', { cookie: session.cookie })).json()
      assert.equal(data.actor.role, role)
      assert.equal((await send('/api/staff', { cookie: session.cookie })).status, role === 'admin' ? 200 : 403)
      assert.equal((await send('/api/admin', { cookie: session.cookie })).status, role === 'admin' ? 200 : 403)
    }
    const list = await staffRequest()
    assert.equal(list.staff.length, 6)
    assert.equal(JSON.stringify(list).includes('verifier'), false)

    async function attempt(role, action, fields, status, authCookie = userCookies[role]) {
      const body = { action, version: state.version, requestId: crypto.randomUUID(), ...fields }
      const response = await send('/api/actions', { cookie: authCookie, body })
      assert.equal(response.status, status, role + ' / ' + action + ': ' + await response.clone().text())
      if (status === 200) state = await (await send('/api/state', { cookie })).json()
    }
    for (const station of ['dapur', 'bar']) {
      await attempt('admin', 'save-product', { id: station, name: station, category: 'Tes',
        station, price: 15000, variants: [], options: [], active: true }, 200)
    }
    await attempt('supervisor', 'open-shift', { openingCash: 100000 }, 403)
    await attempt('pelayan', 'open-shift', { openingCash: 100000 }, 403)
    await attempt('kasir', 'open-shift', { openingCash: 100000 }, 200)
    assert.equal(state.shifts[0].cashier, 'kasir Test')
    await attempt('pelayan', 'open-table', { tableId: 'G01', guests: 2 }, 200)
    const orderId = state.orders[0].id
    await attempt('pelayan', 'send', { orderId, lines: ['dapur', 'bar'].map(productId => ({ productId, quantity: 1 })) }, 200)
    await attempt('pelayan', 'pay', { orderId, method: 'tunai', amount: 30000, received: 30000 }, 403)
    for (const station of ['dapur', 'bar']) {
      const own = state.tickets.find(ticket => ticket.station === station)
      const other = state.tickets.find(ticket => ticket.station !== station)
      const stationData = await (await send('/api/state', { cookie: userCookies[station] })).json()
      assert.deepEqual(stationData.tickets.map(ticket => ticket.id), [own.id])
      assert.equal(stationData.orders[0].lines[0].price, undefined)
      assert.equal(stationData.orders[0].payments, undefined)
      await attempt(station, 'ticket', { ticketId: other.id }, 403)
      await attempt('kasir', 'ticket', { ticketId: own.id }, 403)
      await attempt(station, 'ticket', { ticketId: own.id }, 200)
      await attempt(station, 'ticket', { ticketId: own.id }, 200)
    }
    await attempt('kasir', 'pay', { orderId, method: 'tunai', amount: 30000, received: 30000 }, 200)
    await attempt('kasir', 'close-shift', { countedCash: 130000 }, 200)
    assert.equal(state.shifts[0].difference, 0)
    const filtered = await (await send('/api/state', { cookie: userCookies.pelayan })).json()
    assert.equal(filtered.orders.length, 0)

    await staffRequest({ operation: 'update', username: 'pelayan-test', name: 'Pelayan', role: 'kasir', active: true })
    assert.equal((await send('/api/state', { cookie: userCookies.pelayan })).status, 401)
    const roleChanged = await signIn('pelayan-test', newPassword)
    assert.equal((await (await send('/api/state', { cookie: roleChanged.cookie })).json()).actor.role, 'kasir')
    await staffRequest({ operation: 'update', username: 'pelayan-test', name: 'Pelayan', role: 'kasir', active: false })
    assert.equal((await send('/api/state', { cookie: roleChanged.cookie })).status, 401)
    const reset = await staffRequest({ operation: 'reset', username: 'bar-test' })
    assert.equal((await send('/api/state', { cookie: userCookies.bar })).status, 401)
    assert.equal((await send('/api/login', { body: { username: 'bar-test', password: newPassword }, ip: '192.0.2.80' })).status, 401)
    assert.equal((await signIn('bar-test', reset.temporaryPassword)).data.mustChangePassword, true)
    assert.equal((await send('/api/staff', { cookie, body: { operation: 'reset', username: 'admin' } })).status, 403)
    const { audit } = await (await send('/api/admin', { cookie })).json()
    assert.equal(audit.find(event => event.action === 'pay').actor_id, 'local:kasir-test')
    assert.equal(audit.find(event => event.action === 'send').actor_id, 'local:pelayan-test')
    assert.equal(audit.filter(event => event.action === 'reset-staff').length, 1)
    assert.equal(JSON.stringify(audit).includes(reset.temporaryPassword), false)
    assert.equal((await send('/api/logout', { cookie, method: 'POST' })).status, 200)
    assert.equal((await send('/api/state', { cookie })).status, 401)
  } finally {
    sqlite.close()
  }
})
