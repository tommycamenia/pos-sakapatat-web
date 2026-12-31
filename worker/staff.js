const staffRoles = ['admin', 'supervisor', 'kasir', 'pelayan', 'dapur', 'bar']
const frontActions = ['open-table', 'release-table', 'send']
const cashierActions = ['open-shift', 'close-shift', 'pay']
const adminActions = ['save-product', 'save-table']

function authorize(actor, input, state) {
  if (adminActions.includes(input.action)) {
    requireValue(actor.role === 'admin', 'Perubahan master data hanya untuk admin.', 403)
    return
  }
  if (actor.role === 'admin') return
  if (actor.role === 'kasir' && [...frontActions, ...cashierActions].includes(input.action)) return
  if (actor.role === 'pelayan' && frontActions.includes(input.action)) return
  if (input.action === 'ticket' && ['dapur', 'bar'].includes(actor.role)) {
    const ticket = state.tickets.find(item => item.id === input.ticketId)
    if (ticket?.station === actor.role) return
  }
  requireValue(false, 'Peran Anda tidak diizinkan menjalankan aksi ini.', 403)
}

function mutationBody(request) {
  requireValue(request.headers.get('content-type')?.split(';')[0] === 'application/json',
    'Gunakan application/json.', 415)
  const origin = request.headers.get('origin')
  requireValue(!origin || origin === new URL(request.url).origin, 'Asal permintaan tidak diizinkan.', 403)
  requireValue(Number(request.headers.get('content-length')) <= 100_000, 'Payload terlalu besar.', 413)
  return request.text().then(raw => {
    requireValue(raw.length <= 100_000, 'Payload terlalu besar.', 413)
    try { return { raw, input: JSON.parse(raw) } } catch {
      requireValue(false, 'JSON tidak valid.')
    }
  })
}

function auditStatement(db, actor, action, details, requestId) {
  const columns = 'INSERT INTO audit_events (id, at, actor_id, actor_name, action, details)'
  const values = [randomUUID(), new Date().toISOString(), actor.id, actor.name, action, JSON.stringify(details)]
  if (requestId) {
    return db.prepare(columns + ' SELECT ?, ?, ?, ?, ?, ? FROM pos_state WHERE id = 1 AND last_request_id = ? AND changes() = 1')
      .bind(...values, requestId)
  }
  return db.prepare(columns + ' VALUES (?, ?, ?, ?, ?, ?)').bind(...values)
}

function guardedAudit(db, actor, action, details) {
  return db.prepare(`INSERT INTO audit_events (id, at, actor_id, actor_name, action, details)
    SELECT ?, ?, ?, ?, ?, ? WHERE changes() = 1`)
    .bind(randomUUID(), new Date().toISOString(), actor.id, actor.name, action, JSON.stringify(details))
}

function staffRecord(db, username) {
  return db.prepare('SELECT * FROM staff_accounts WHERE username = ?').bind(username).first()
}

async function manageStaff(db, request, actor) {
  requireValue(actor.role === 'admin', 'Manajemen staf hanya untuk admin.', 403)
  if (request.method === 'GET') {
    const { results } = await db.prepare(`SELECT username, display_name AS name, role, active, must_change_password AS pending
      FROM staff_accounts ORDER BY active DESC, display_name, username`).all()
    return result({ staff: results, username: actor.username })
  }

  requireValue(request.method === 'POST', 'Metode tidak didukung.', 405)
  const { input } = await mutationBody(request)
  const username = typeof input?.username === 'string' ? input.username.trim().toLowerCase() : ''
  requireValue(/^[a-z0-9][a-z0-9._-]{2,39}$/.test(username), 'Username harus 3–40 karakter, memakai huruf kecil, angka, titik, garis bawah, atau tanda hubung.')
  requireValue(username !== 'admin' && username !== actor.username, 'Akun pemilik dan akun Anda sendiri tidak bisa diubah dari sini.', 403)
  const operation = input.operation
  requireValue(['create', 'update', 'reset'].includes(operation), 'Aksi staf tidak valid.')
  const current = await staffRecord(db, username)
  requireValue(operation !== 'create' || !current, 'Username sudah digunakan.', 409)
  requireValue(operation === 'create' || current, 'Akun staf tidak ditemukan.', 404)

  const details = { username }
  let temporaryPassword
  let write
  let revoke = false
  if (operation === 'create' || operation === 'update') {
    const name = label(input.name, 80)
    const role = input.role
    requireValue(name && staffRoles.includes(role) && typeof input.active === 'boolean', 'Lengkapi nama, peran, dan status akun.')
    Object.assign(details, { name, role, active: input.active })
    if (operation === 'create') {
      temporaryPassword = hex(crypto.getRandomValues(new Uint8Array(12)))
      write = db.prepare(`INSERT INTO staff_accounts (username, display_name, role, verifier, active, must_change_password)
        VALUES (?, ?, ?, ?, ?, 1) ON CONFLICT(username) DO NOTHING`)
        .bind(username, name, role, await makeVerifier(temporaryPassword), Number(input.active))
    } else {
      details.previous = { name: current.display_name, role: current.role, active: !!current.active }
      revoke = current.role !== role || !!current.active !== input.active
      write = db.prepare(`UPDATE staff_accounts SET display_name = ?, role = ?, active = ?, revision = revision + 1
        WHERE username = ? AND revision = ?`).bind(name, role, Number(input.active), username, current.revision)
    }
  } else {
    temporaryPassword = hex(crypto.getRandomValues(new Uint8Array(12)))
    revoke = true
    write = db.prepare(`UPDATE staff_accounts SET verifier = ?, must_change_password = 1, revision = revision + 1
      WHERE username = ? AND revision = ?`).bind(await makeVerifier(temporaryPassword), username, current.revision)
  }
  const changes = [write, guardedAudit(db, actor, operation + '-staff', details)]
  if (revoke) changes.push(db.prepare('DELETE FROM pos_sessions WHERE staff_username = ? AND changes() = 1').bind(username))
  const [updated] = await db.batch(changes)
  requireValue(updated.meta.changes === 1, 'Akun baru saja berubah. Muat ulang daftar staf.', 409)
  return result({ saved: true, temporaryPassword })
}

async function staffAdmin(env, request, actor) {
  requireValue(actor.role === 'admin', 'Panel ini hanya untuk admin.', 403)
  requireValue(request.method === 'GET', 'Metode tidak didukung.', 405)
  const audit = await env.DB.prepare('SELECT at, actor_id, actor_name, action, details FROM audit_events ORDER BY at DESC, id DESC LIMIT 100').all()
  const state = await read(env.DB)
  return result({ audit: audit.results, menu: state.catalog.menu, tables: state.catalog.tables, version: state.version })
}

function itemId(value) {
  requireValue(typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(value), 'Kode harus 1–40 karakter, huruf, angka, garis bawah atau tanda hubung.')
  return value
}

function catalogChange(state, input) {
  const active = input.active
  requireValue(typeof active === 'boolean', 'Status aktif tidak valid.')
  const id = itemId(input.id)
  const next = input.action === 'save-table' ? state.catalog.tables : state.catalog.menu
  let item
  if (input.action === 'save-table') {
    const area = label(input.area, 50)
    requireValue(area && Number.isInteger(input.seats) && input.seats >= 1 && input.seats <= 50, 'Area dan kapasitas meja tidak valid.')
    requireValue(active || !state.orders.some(order => order.tableId === id && !order.closedAt),
      'Selesaikan tagihan sebelum menonaktifkan meja.', 409)
    item = { id, area, seats: input.seats, active }
  } else {
    const name = label(input.name, 100)
    const category = label(input.category, 50)
    const station = input.station
    requireValue(name && category && ['dapur', 'bar'].includes(station), 'Nama, kategori, dan stasiun wajib diisi.')
    requireValue(Array.isArray(input.variants) && input.variants.length <= 30, 'Varian tidak valid.')
    const variants = input.variants.map(variant => ({
      id: itemId(variant?.id), name: label(variant.name, 50), price: amount(variant.price, 1),
    }))
    requireValue(new Set(variants.map(variant => variant.id)).size === variants.length && variants.every(variant => variant.name), 'Kode varian harus unik dan memiliki nama.')
    requireValue(Array.isArray(input.options) && input.options.length <= 30, 'Pilihan tambahan tidak valid.')
    const options = [...new Set(input.options.map(option => label(option, 50)).filter(Boolean))]
    item = { id, name, category, station, active, ...(variants.length ? { variants } : { price: amount(input.price, 1) }) }
    if (options.length) item.options = options
  }
  const position = next.findIndex(record => record.id === id)
  const before = next[position]
  if (position < 0) {
    requireValue(next.length < 400, 'Batas data master tercapai.')
    next.push(item)
  } else next[position] = item
  return { before, after: item }
}

function present(state, actor) {
  const { catalog, ...data } = state
  const menu = catalog.menu.filter(item => item.active)
  const tables = catalog.tables.filter(item => item.active)
  const station = ['dapur', 'bar'].includes(actor.role) ? actor.role : null
  const shift = data.shifts.find(item => !item.closedAt)
  if (station) {
    const tickets = data.tickets.filter(item => item.station === station && item.shiftId === shift?.id)
    const lineIds = new Set(tickets.flatMap(ticket => ticket.lineIds))
    const orderIds = new Set(tickets.map(ticket => ticket.orderId))
    return { version: data.version, outlet, actor, menu: [], tables: [], tickets,
      shifts: shift ? [{ id: shift.id }] : [],
      orders: data.orders.filter(item => orderIds.has(item.id)).map(order => ({
        id: order.id, closedAt: order.closedAt,
        lines: order.lines.filter(line => lineIds.has(line.id)).map(({ price, ...line }) => line),
      })),
    }
  }
  if (actor.role === 'pelayan') {
    data.shifts = shift ? [{ id: shift.id, cashier: shift.cashier, openedAt: shift.openedAt }] : []
    data.orders = data.orders.filter(item => !item.closedAt).map(order => ({
      ...order, payments: order.payments.map(({ amount }) => ({ amount })),
    }))
    data.tickets = data.tickets.filter(ticket => ticket.shiftId === shift?.id)
  }
  return { ...data, actor, outlet, tables, menu }
}
