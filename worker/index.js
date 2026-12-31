import { outlet } from '../menu.js'
import { act, requireValue } from './pos.js'
import assets from './assets.js'

const initial = { version: 0, nextOrder: 1, nextTicket: 1, shifts: [], orders: [], tickets: [], catalog: { tables: [], menu: [] } }

async function read(db) {
  const row = await db.prepare('SELECT body FROM pos_state WHERE id = 1').first()
  return row ? JSON.parse(row.body) : structuredClone(initial)
}

function result(data, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } })
}

async function replay(db, requestId, raw) {
  const row = await db.prepare('SELECT body FROM request_log WHERE id = ?').bind(requestId).first()
  if (!row) return false
  requireValue(row.body === raw, 'ID permintaan telah digunakan.', 409)
  return true
}

async function action(db, request, actor) {
  const { raw: body, input } = await mutationBody(request)
  const raw = actor.id + '\n' + body
  requireValue(input && typeof input.requestId === 'string' && /^[a-z0-9-]{16,64}$/i.test(input.requestId),
    'ID permintaan tidak valid.')

  const state = await read(db)
  authorize(actor, input, state)
  if (await replay(db, input.requestId, raw)) return result(present(state, actor))
  if (input.version !== state.version) {
    if (await replay(db, input.requestId, raw)) return result(present(await read(db), actor))
    requireValue(false, 'Data sudah berubah. Periksa data terbaru dan ulangi.', 409)
  }

  const current = present(state, actor)
  let catalogDetails
  if (adminActions.includes(input.action)) catalogDetails = catalogChange(state, input)
  else {
    if (input.action === 'open-shift') {
      requireValue(state.catalog.tables.some(item => item.active) && state.catalog.menu.some(item => item.active),
        'Aktifkan minimal satu meja dan satu item menu sebelum membuka shift.', 409)
      input.cashier = actor.name
    }
    act(state, input, current.menu, current.tables)
  }
  state.version++
  // D1 executes the batch atomically. Only the winning revision can record its request.
  const [update] = await db.batch([
    db.prepare(`INSERT INTO pos_state (id, version, body, last_request_id) VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET version = excluded.version, body = excluded.body,
        last_request_id = excluded.last_request_id
      WHERE pos_state.version = ? AND NOT EXISTS (SELECT 1 FROM request_log WHERE id = ?)`)
      .bind(state.version, JSON.stringify(state), input.requestId, input.version, input.requestId),
    auditStatement(db, actor, input.action, {
      target: input.id ?? input.orderId ?? input.tableId ?? input.ticketId ?? null,
      amount: input.action === 'pay' ? input.amount : undefined,
      method: input.action === 'pay' ? input.method : undefined,
      catalog: catalogDetails,
      version: state.version,
    }, input.requestId),
    db.prepare(`INSERT OR IGNORE INTO request_log (id, body)
      SELECT ?, ? FROM pos_state WHERE id = 1 AND last_request_id = ?`)
      .bind(input.requestId, raw, input.requestId),
  ])
  if (update.meta.changes === 0) {
    requireValue(await replay(db, input.requestId, raw), 'Data sudah berubah. Periksa data terbaru dan ulangi.', 409)
    return result(present(await read(db), actor))
  }
  return result(present(state, actor))
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname
    try {
      if (request.method === 'POST' && path === '/api/login') return await login(env, request)
      if (request.method === 'POST' && path === '/api/logout') return await logout(env, request)
      if (path.startsWith('/api/')) {
        const actor = await staffIdentity(env, request)
        if (request.method === 'POST' && path === '/api/password') return await changeStaffPassword(env, request, actor)
        if (actor.mustChangePassword) return result({ error: 'Ganti kata sandi sementara untuk melanjutkan.', code: 'password_required' }, 403)
        if (path === '/api/staff') return await manageStaff(env.DB, request, actor)
        if (request.method === 'GET' && path === '/api/state') {
          return result(present(await read(env.DB), actor))
        }
        if (request.method === 'POST' && path === '/api/actions') return await action(env.DB, request, actor)
        if (path === '/api/admin') return await staffAdmin(env, request, actor)
      }
      if (request.method === 'GET' && Object.hasOwn(assets, path)) {
        const [mime, content, encoding] = assets[path]
        const textAsset = encoding === 'utf8'
        const body = textAsset ? content : Uint8Array.from(atob(content), char => char.charCodeAt(0))
        const type = textAsset ? mime + '; charset=utf-8' : mime
        return new Response(body, { headers: { 'Content-Type': type, 'Cache-Control': 'no-cache' } })
      }
      return result({ error: 'Halaman tidak ditemukan.' }, 404)
    } catch (error) {
      if (!error.status) console.error(error)
      return result({ error: error.status ? error.message : 'Terjadi kesalahan pada server.' }, error.status ?? 500)
    }
  },
}
