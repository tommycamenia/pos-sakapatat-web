import { menu, outlet, tables } from '../menu.js'
import { act, requireValue } from './pos.js'
import assets from './assets.js'

const initial = { version: 0, nextOrder: 1, nextTicket: 1, shifts: [], orders: [], tickets: [] }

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

async function action(db, request) {
  requireValue(request.headers.get('content-type')?.split(';')[0] === 'application/json',
    'Gunakan application/json.', 415)
  requireValue(Number(request.headers.get('content-length')) <= 100_000, 'Payload terlalu besar.', 413)
  const raw = await request.text()
  requireValue(raw.length <= 100_000, 'Payload terlalu besar.', 413)
  let input
  try { input = JSON.parse(raw) } catch { return result({ error: 'JSON tidak valid.' }, 400) }
  requireValue(input && typeof input.requestId === 'string' && /^[a-z0-9-]{16,64}$/i.test(input.requestId),
    'ID permintaan tidak valid.')

  if (await replay(db, input.requestId, raw)) return result({ ...await read(db), outlet, tables, menu })
  const state = await read(db)
  if (input.version !== state.version) {
    if (await replay(db, input.requestId, raw)) return result({ ...await read(db), outlet, tables, menu })
    requireValue(false, 'Data sudah berubah. Periksa data terbaru dan ulangi.', 409)
  }

  act(state, input)
  state.version++
  // D1 executes the batch atomically. Only the winning revision can record its request.
  const [update] = await db.batch([
    db.prepare(`INSERT INTO pos_state (id, version, body, last_request_id) VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET version = excluded.version, body = excluded.body,
        last_request_id = excluded.last_request_id
      WHERE pos_state.version = ?`).bind(state.version, JSON.stringify(state), input.requestId, input.version),
    db.prepare(`INSERT OR IGNORE INTO request_log (id, body)
      SELECT ?, ? FROM pos_state WHERE id = 1 AND last_request_id = ?`)
      .bind(input.requestId, raw, input.requestId),
  ])
  if (update.meta.changes === 0) {
    requireValue(await replay(db, input.requestId, raw), 'Data sudah berubah. Periksa data terbaru dan ulangi.', 409)
    return result({ ...await read(db), outlet, tables, menu })
  }
  return result({ ...state, outlet, tables, menu })
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname
    try {
      if (request.method === 'GET' && path === '/api/state') {
        return result({ ...await read(env.DB), outlet, tables, menu })
      }
      if (request.method === 'POST' && path === '/api/actions') return await action(env.DB, request)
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
