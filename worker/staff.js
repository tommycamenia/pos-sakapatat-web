const staffRoles = ['admin', 'supervisor', 'kasir', 'pelayan', 'dapur', 'bar']
const frontActions = ['open-table', 'release-table', 'send']
const cashierActions = ['open-shift', 'close-shift', 'pay']
const adminActions = ['save-product', 'save-table']

function cleanEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

async function staffIdentity(env, request) {
  const id = request.headers.get('oai-authenticated-user-id')
  const email = cleanEmail(request.headers.get('oai-authenticated-user-email'))
  requireValue(id && email, 'Masuk dengan akun ChatGPT staf.', 401)
  const owner = email === cleanEmail(env.POS_OWNER_EMAIL)
  if (owner) return { id, email, name: 'Pemilik outlet', role: 'admin', owner: true }

  let record = await env.DB.prepare('SELECT * FROM staff WHERE email = ?').bind(email).first()
  requireValue(record?.active && (!record.user_id || record.user_id === id), 'Akun ini belum mendapat akses staf.', 403)
  if (!record.user_id) {
    await env.DB.prepare('UPDATE staff SET user_id = ? WHERE email = ? AND user_id IS NULL AND active = 1')
      .bind(id, email).run()
    record = await env.DB.prepare('SELECT * FROM staff WHERE email = ?').bind(email).first()
    requireValue(record?.active && record.user_id === id, 'Akun staf tidak dapat digunakan.', 403)
  }
  return { id, email, name: record.display_name, role: record.role, owner: false }
}

function authorize(actor, input, state) {
  if (adminActions.includes(input.action)) {
    requireValue(actor.role === 'admin', 'Perubahan master data hanya untuk admin.', 403)
    return
  }
  if (['admin', 'supervisor'].includes(actor.role)) return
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

async function staffAdmin(env, request, actor) {
  requireValue(actor.role === 'admin', 'Panel ini hanya untuk admin.', 403)
  if (request.method === 'GET') {
    const staff = await env.DB.prepare('SELECT email, display_name, role, active FROM staff ORDER BY display_name, email').all()
    const audit = await env.DB.prepare('SELECT at, actor_name, action, details FROM audit_events ORDER BY at DESC, id DESC LIMIT 100').all()
    const state = await read(env.DB)
    return result({
      staff: staff.results, audit: audit.results,
      menu: state.catalog.menu, tables: state.catalog.tables, version: state.version,
    })
  }
  requireValue(request.method === 'POST', 'Metode tidak didukung.', 405)
  const { input } = await mutationBody(request)
  const email = cleanEmail(input?.email)
  requireValue(email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'Email staf tidak valid.')
  requireValue(email !== cleanEmail(env.POS_OWNER_EMAIL) && email !== actor.email, 'Akun ini tidak dapat diubah.')
  const name = label(input.name, 80)
  requireValue(name && staffRoles.includes(input.role) && typeof input.active === 'boolean', 'Nama, peran, atau status tidak valid.')
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO staff(email, display_name, role, active) VALUES (?, ?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET display_name = excluded.display_name,
        role = excluded.role, active = excluded.active`).bind(email, name, input.role, Number(input.active)),
    auditStatement(env.DB, actor, 'save-staff', { email, role: input.role, active: input.active }),
  ])
  return result({ saved: true })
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
