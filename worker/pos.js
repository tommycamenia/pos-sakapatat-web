import { menu, tables } from '../menu.js'

const randomUUID = () => crypto.randomUUID()
const methods = ['tunai', 'qris', 'kartu']
const idr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' })

export function requireValue(condition, message, status = 400) {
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

function makeLine(input) {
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

export function act(state, input) {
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
      const lines = input.lines.map(makeLine)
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

