import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { pbkdf2Sync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

test('production uses local admin sessions, rejects anonymous access, and audits mutations', async () => {
  execFileSync(process.execPath, ['worker/build.mjs'])
  const { default: worker } = await import('../dist/server/index.js')
  const sqlite = new DatabaseSync(':memory:')
  for (const file of ['0000_pos.sql', '0001_staff.sql', '0002_admin_login.sql']) sqlite.exec(readFileSync('drizzle/' + file, 'utf8'))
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
    assert.equal((await send('/api/logout', { cookie, method: 'POST' })).status, 200)
    assert.equal((await send('/api/state', { cookie })).status, 401)
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS sessions FROM pos_sessions').get().sessions, 0)
  } finally {
    sqlite.close()
  }
})
