import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { menu as demoMenu, outlet, tables as demoTables } from './menu.js'

const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/styles.css', ['styles.css', 'text/css']],
  ['/sakapatat-logo.jpeg', ['sakapatat-logo.jpeg', 'image/jpeg']],
])
const publicDir = fileURLToPath(new URL('./public/', import.meta.url))
const methods = ['tunai', 'qris', 'kartu']
const idr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' })

function requireValue(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status })
}

function amount(value, minimum = 0) {
  requireValue(Number.isSafeInteger(value) && value >= minimum && value <= 100_000_000,
    'Masukkan nominal rupiah yang valid.')
  return value
}

function label(value, max = 120) {
  requireValue(typeof value === 'string' && value.trim().length <= max, 'Isian teks tidak valid.')
  return value.trim()
}

function total(order) {
  return order.lines.reduce((sum, line) => sum + line.price * line.quantity, 0)
}

function activeShift(state) {
  const shift = state.shifts.find(item => !item.closedAt)
  requireValue(shift, 'Buka shift untuk melanjutkan.', 409)
  return shift
}

function openOrder(state, id) {
  const shift = activeShift(state)
  const order = state.orders.find(item => item.id === id && item.shiftId === shift.id && !item.closedAt)
  requireValue(order, 'Tagihan aktif tidak ditemukan.', 409)
  return order
}

function makeLine(input, menu) {
  requireValue(input && typeof input === 'object', 'Item pesanan tidak valid.')
  const product = menu.find(item => item.id === input.productId)
  requireValue(product, 'Menu tidak ditemukan.')
  const variant = product.variants?.find(item => item.id === input.variantId)
  requireValue(!product.variants || variant, 'Pilih varian menu.')
  const option = label(input.option ?? '')
  requireValue(product.options ? product.options.includes(option) : option === '', 'Pilihan menu tidak valid.')
  requireValue(Number.isInteger(input.quantity) && input.quantity > 0 && input.quantity <= 99,
    'Jumlah item harus antara 1 dan 99.')
  return {
    id: randomUUID(), name: product.name, variant: variant?.name ?? '', option,
    note: label(input.note ?? ''), station: product.station,
    quantity: input.quantity, price: variant?.price ?? product.price,
  }
}

function act(state, input, { menu, tables }) {
  const now = new Date().toISOString()
  switch (input.action) {
    case 'open-shift': {
      requireValue(!state.shifts.some(shift => !shift.closedAt), 'Shift sudah dibuka.', 409)
      const cashier = label(input.cashier, 50)
      requireValue(cashier, 'Isi nama kasir.')
      state.shifts.push({
        id: randomUUID(), cashier, openingCash: amount(input.openingCash), openedAt: now,
        businessDate: idr.format(new Date(now)),
      })
      break
    }
    case 'open-table': {
      const shift = activeShift(state)
      requireValue(tables.some(table => table.id === input.tableId), 'Meja tidak ditemukan.')
      requireValue(!state.orders.some(order => order.tableId === input.tableId && !order.closedAt),
        'Meja sudah memiliki tagihan aktif.', 409)
      requireValue(Number.isInteger(input.guests) && input.guests >= 1 && input.guests <= 50,
        'Jumlah tamu harus antara 1 dan 50.')
      state.orders.push({
        id: randomUUID(), number: state.nextOrder++, tableId: input.tableId, guests: input.guests,
        shiftId: shift.id, openedAt: now, lines: [], payments: [],
      })
      break
    }
    case 'send': {
      const order = openOrder(state, input.orderId)
      requireValue(Array.isArray(input.lines) && input.lines.length > 0 && input.lines.length <= 100,
        'Tambahkan item sebelum mengirim pesanan.')
      const lines = input.lines.map(line => makeLine(line, menu))
      order.lines.push(...lines)
      for (const station of ['dapur', 'bar']) {
        const stationLines = lines.filter(line => line.station === station)
        if (!stationLines.length) continue
        state.tickets.push({
          id: randomUUID(), orderId: order.id, number: state.nextTicket++, tableId: order.tableId,
          shiftId: order.shiftId, station, lineIds: stationLines.map(line => line.id), status: 'baru', sentAt: now,
        })
      }
      break
    }
    case 'ticket': {
      const shift = activeShift(state)
      const ticket = state.tickets.find(item => item.id === input.ticketId && item.shiftId === shift.id)
      requireValue(ticket && ['baru', 'diproses'].includes(ticket.status), 'Tiket sudah selesai atau tidak ditemukan.', 409)
      ticket.status = ticket.status === 'baru' ? 'diproses' : 'siap'
      ticket.updatedAt = now
      break
    }
    case 'pay': {
      const order = openOrder(state, input.orderId)
      const due = total(order) - order.payments.reduce((sum, item) => sum + item.amount, 0)
      const paid = amount(input.amount, 1)
      requireValue(methods.includes(input.method), 'Metode pembayaran tidak valid.')
      requireValue(paid <= due, 'Nominal melebihi sisa tagihan.', 409)
      const received = input.method === 'tunai' ? amount(input.received, paid) : paid
      const reference = input.method === 'tunai' ? '' : label(input.reference, 60)
      requireValue(input.method === 'tunai' || reference, 'Isi referensi pembayaran yang sudah dikonfirmasi.')
      order.payments.push({
        id: randomUUID(), method: input.method, amount: paid, received, reference, paidAt: now,
      })
      if (paid === due) order.closedAt = now
      break
    }
    case 'release-table': {
      const order = openOrder(state, input.orderId)
      requireValue(order.lines.length === 0, 'Meja dengan pesanan terkirim harus diselesaikan melalui pembayaran.', 409)
      order.cancelled = true
      order.closedAt = now
      break
    }
    case 'close-shift': {
      const shift = activeShift(state)
      requireValue(!state.orders.some(order => order.shiftId === shift.id && !order.closedAt),
        'Selesaikan semua tagihan aktif sebelum tutup shift.', 409)
      requireValue(!state.tickets.some(ticket => ticket.shiftId === shift.id && ticket.status !== 'siap'),
        'Selesaikan tiket dapur dan bar sebelum tutup shift.', 409)
      const payments = state.orders.filter(order => order.shiftId === shift.id).flatMap(order => order.payments)
      shift.payments = Object.fromEntries(methods.map(method => [
        method, payments.filter(item => item.method === method).reduce((sum, item) => sum + item.amount, 0),
      ]))
      shift.expectedCash = shift.openingCash + shift.payments.tunai
      shift.countedCash = amount(input.countedCash)
      shift.difference = shift.countedCash - shift.expectedCash
      shift.note = label(input.note ?? '')
      requireValue(shift.difference === 0 || shift.note, 'Isi catatan selisih kas.')
      shift.closedAt = now
      break
    }
    default:
      requireValue(false, 'Aksi tidak ditemukan.')
  }
}

export function createPosServer(databasePath = process.env.POS_DB ?? 'data/pos.sqlite', catalog = {
  menu: demoMenu, tables: demoTables,
}) {
  const menu = catalog.menu.filter(item => item.active !== false)
  const tables = catalog.tables.filter(table => table.active !== false)
  if (databasePath !== ':memory:') mkdirSync(dirname(resolve(databasePath)), { recursive: true })
  const db = new DatabaseSync(databasePath)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS pos_state (id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS request_log (id TEXT PRIMARY KEY, body TEXT NOT NULL);
  `)
  db.prepare('INSERT OR IGNORE INTO pos_state VALUES (1, ?)').run(JSON.stringify({
    version: 0, nextOrder: 1, nextTicket: 1, shifts: [], orders: [], tickets: [],
  }))
  const read = () => JSON.parse(db.prepare('SELECT body FROM pos_state WHERE id = 1').get().body)

  const server = createServer(async (req, res) => {
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(data))
    }
    try {
      const path = new URL(req.url, 'http://localhost').pathname
      if (req.method === 'GET' && path === '/api/state') {
        return send(200, { ...read(), outlet, tables, menu })
      }
      if (req.method === 'POST' && path === '/api/actions') {
        requireValue(req.headers['content-type']?.split(';')[0] === 'application/json',
          'Gunakan application/json.', 415)
        let raw = ''
        for await (const chunk of req) {
          raw += chunk
          if (raw.length > 100_000) return send(413, { error: 'Payload terlalu besar.' })
        }
        let input
        try { input = JSON.parse(raw) } catch { return send(400, { error: 'JSON tidak valid.' }) }
        requireValue(input && typeof input.requestId === 'string' && /^[a-z0-9-]{16,64}$/i.test(input.requestId),
          'ID permintaan tidak valid.')
        db.exec('BEGIN IMMEDIATE')
        let state
        try {
          const previous = db.prepare('SELECT body FROM request_log WHERE id = ?').get(input.requestId)
          state = read()
          if (previous) {
            requireValue(previous.body === raw, 'ID permintaan telah digunakan.', 409)
          } else {
            requireValue(input.version === state.version, 'Data sudah berubah. Periksa data terbaru dan ulangi.', 409)
            act(state, input, { menu, tables })
            state.version++
            db.prepare('UPDATE pos_state SET body = ? WHERE id = 1').run(JSON.stringify(state))
            db.prepare('INSERT INTO request_log VALUES (?, ?)').run(input.requestId, raw)
          }
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
        return send(200, { ...state, outlet, tables, menu })
      }
      if (req.method === 'GET' && files.has(path)) {
        const [name, type] = files.get(path)
        res.writeHead(200, { 'Content-Type': type.startsWith('text/') ? type + '; charset=utf-8' : type, 'Cache-Control': 'no-cache' })
        return res.end(readFileSync(resolve(publicDir, name)))
      }
      return send(404, { error: 'Halaman tidak ditemukan.' })
    } catch (error) {
      if (!error.status) console.error(error)
      return send(error.status ?? 500, { error: error.status ? error.message : 'Terjadi kesalahan pada server.' })
    }
  })
  server.on('close', () => db.close())
  return server
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 3000)
  const host = process.env.HOST ?? '127.0.0.1'
  const catalog = process.env.POS_CATALOG ?
    JSON.parse(readFileSync(process.env.POS_CATALOG, 'utf8')) : undefined
  createPosServer(process.env.POS_DB, catalog).listen(port, host, () => console.log(`Sakapatat POS: http://${host}:${port}`))
}
