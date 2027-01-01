const app = document.querySelector('#app')
const dialog = document.querySelector('#dialog')
const notice = document.querySelector('#notice')
const money = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 })
const clock = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit',
})
const date = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
})
const pages = {
  meja: ['▦', 'Denah meja'],
  menu: ['≡', 'Menu & pesanan'],
  dapur: ['▤', 'Layar dapur'],
  bar: ['♧', 'Layar bar'],
  shift: ['◷', 'Kas & shift'],
}
const rolePages = { pelayan: ['meja', 'menu'], dapur: ['dapur'], bar: ['bar'], kasir: ['meja', 'menu', 'shift'] }
const canCash = () => !state.actor || ['admin', 'kasir'].includes(state.actor.role)
const canOrder = () => !state.actor || ['admin', 'kasir', 'pelayan'].includes(state.actor.role)
const canAdvance = station => !state.actor || ['admin', station].includes(state.actor.role)
const methodNames = { tunai: 'Tunai', qris: 'QRIS', kartu: 'Kartu / EDC' }
const ticketNames = { baru: 'Baru', diproses: 'Diproses', siap: 'Siap' }
const drafts = new Map()
let state
let view = location.hash.slice(1)
let tableId = 'G01'
let area = 'Semua area'
let category = 'Semua'
let search = ''
let busy = false
let stale = false
let pending
let currentSubmit
let noticeTimeout

const escape = value => String(value ?? '').replace(/[&<>"']/g, symbol => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[symbol])
const rp = value => money.format(value)
const time = value => clock.format(new Date(value)) + ' WIB'
const badge = (text, tone = '') => `<span class="badge ${tone}">${escape(text)}</span>`
const button = (text, action, style = 'secondary', value = '', disabled = false) =>
  `<button type="button" class="button ${style}" data-action="${action}" data-value="${escape(value)}" ${disabled ? 'disabled' : ''}>${text}</button>`
const activeShift = () => state.shifts.find(shift => !shift.closedAt)
const openOrders = () => state.orders.filter(order => !order.closedAt)
const orderAt = id => openOrders().find(order => order.tableId === id)
const total = lines => lines.reduce((sum, line) => sum + line.quantity * line.price, 0)
const paid = order => order.payments.reduce((sum, item) => sum + item.amount, 0)
const draftFor = id => drafts.get(id) ?? []
const shiftTickets = () => state.tickets.filter(ticket => ticket.shiftId === activeShift()?.id)

function notify(message, error = false) {
  clearTimeout(noticeTimeout)
  const formError = dialog.querySelector('.form-error')
  if (error && dialog.open && formError) {
    formError.textContent = message
    return
  }
  notice.textContent = message
  notice.classList.toggle('error', error)
  notice.classList.add('visible')
  noticeTimeout = setTimeout(() => notice.classList.remove('visible'), 4200)
}

async function refresh() {
  try {
    const response = await fetch('/api/state', { cache: 'no-store' })
    if (response.status === 401) {
      location.replace('/login')
      return
    }
    const data = await response.json()
    if (data.code === 'password_required') return location.replace('/ganti-sandi')
    if (!response.ok) throw new Error(data.error ?? 'Server sedang tidak dapat dijangkau.')
    const redraw = !state || data.version > state.version || data.actor?.role !== state.actor?.role || stale
    if (!state || data.version >= state.version) state = data
    stale = false
    if (redraw) render()
  } catch {
    stale = true
    if (state) render()
    else app.innerHTML = '<main class="loading">Server belum dapat dijangkau. Mencoba lagi…</main>'
  }
}

async function mutate(action, fields, version = state.version) {
  if (busy) return false
  const details = { action, ...fields }
  const signature = JSON.stringify(details)
  if (pending && pending.signature !== signature) {
    notify('Periksa aksi terakhir dengan mengirim ulang isian yang sama.', true)
    return false
  }
  pending ??= {
    signature,
    body: JSON.stringify({ ...details, version, requestId: cryptoId() }),
  }
  busy = true
  dialog.querySelectorAll('button[type="submit"]').forEach(element => { element.disabled = true })
  try {
    const response = await fetch('/api/actions', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: pending.body,
    })
    const data = await response.json()
    pending = undefined
    if (!response.ok) {
      if (response.status === 401) location.replace('/login')
      if (data.code === 'password_required') location.replace('/ganti-sandi')
      if (response.status === 409) {
        dialog.close()
        await refresh()
      }
      throw new Error(data.error)
    }
    if (data.version >= state.version) state = data
    return true
  } catch (error) {
    notify(pending ? 'Koneksi terputus. Kirim ulang aksi yang sama untuk memeriksa hasilnya.' : error.message, true)
    return false
  } finally {
    busy = false
    dialog.querySelectorAll('button[type="submit"]').forEach(element => { element.disabled = false })
    render()
  }
}

function cryptoId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
}

function render() {
  const field = document.activeElement
  const cursor = field?.id === 'menu-search' ? field.selectionStart : null
  const accessible = rolePages[state.actor?.role] ?? Object.keys(pages)
  if (!accessible.includes(view)) view = accessible[0]
  if (!state.tables.some(table => table.id === tableId)) tableId = state.tables[0]?.id
  const shift = activeShift()
  const content = {
    meja: renderFloor, menu: renderMenu, dapur: () => renderStation('dapur'),
    bar: () => renderStation('bar'), shift: renderShift,
  }[view]()
  app.innerHTML = `
    <div class="shell">
      <aside class="sidebar">
        <a class="brand" href="#meja" aria-label="Sakapatat POS, denah meja">
          <img src="/sakapatat-logo.jpeg" alt="Sakapatat Semarang" width="154" height="96">
        </a>
        <div class="outlet"><span class="outlet-icon" aria-hidden="true">⌂</span><span><strong>Semarang</strong><small>Diponegoro 24, Candisari</small></span></div>
        <nav aria-label="Navigasi utama">
          <p class="nav-label">OPERASIONAL</p>
          ${accessible.map(id => {
            const [icon, title] = pages[id]
            const count = shiftTickets().filter(ticket => ticket.station === id && ticket.status !== 'siap').length
            return `<a href="#${id}" class="nav-link ${view === id ? 'active' : ''}" ${view === id ? 'aria-current="page"' : ''}><span class="nav-icon" aria-hidden="true">${icon}</span><span>${title}</span>${count ? `<b>${count}</b>` : ''}</a>`
          }).join('')}
          ${state.actor?.role === 'admin' ? '<a class="nav-link" href="/admin">Panel admin</a>' : ''}
        </nav>
        <div class="sidebar-bottom">
          <span class="avatar">${shift?.cashier ? escape(shift.cashier.slice(0, 2).toUpperCase()) : 'SP'}</span>
          <span><strong>${escape(state.actor?.name ?? shift?.cashier ?? 'Sakapatat POS')}</strong><small>${escape(state.actor?.role ?? (shift ? 'Kasir shift' : 'Outlet Semarang'))}</small></span>
        </div>
      </aside>
      <div class="workspace">
        <header class="topbar">
          <div class="breadcrumb"><span>Operasional</span><span aria-hidden="true">/</span><strong>${pages[view][1]}</strong></div>
          <div class="top-actions">${badge(stale ? 'Koneksi terputus' : shift ? 'Shift aktif' : 'Shift belum dibuka', stale ? 'orange' : shift ? 'green' : 'neutral')}
            ${canCash() ? button(shift ? 'Lihat shift' : '+ Buka shift', shift ? 'go-shift' : 'open-shift', shift ? 'secondary compact' : 'primary compact') : ''}
            ${state.actor && !state.actor.owner ? '<a class="button secondary compact" href="/ganti-sandi">Ganti sandi</a>' : ''}
            ${state.actor ? '<button type="button" class="button secondary compact" data-action="logout">Keluar</button>' : ''}
          </div>
        </header>
        <main class="main">${content}</main>
        <footer><span>Sakapatat Beer Garden · Semarang</span><span>${state.actor ? 'Produksi · Akun staf' : 'Lingkungan demo · Harga simulasi'}</span></footer>
      </div>
    </div>`
  if (cursor !== null) {
    const replacement = document.querySelector('#menu-search')
    replacement?.focus()
    replacement?.setSelectionRange(cursor, cursor)
  }
}

function heading(title, description, extra = '') {
  return `<div class="page-heading"><div><p class="date">${escape(date.format(new Date()))}</p><h1>${title}</h1><p>${description}</p></div>${extra}</div>`
}

function renderFloor() {
  const occupied = openOrders().length
  const areas = ['Semua area', ...new Set(state.tables.map(table => table.area))]
  return `
    ${heading('Denah Meja', 'Pantau meja dan kelola pesanan dine-in dalam satu tampilan.')}
    <div class="stats">
      ${stat('▦', 'Total meja', state.tables.length, 'Di seluruh area')}
      ${stat('◉', 'Meja terisi', occupied, 'Tagihan masih terbuka', 'orange')}
      ${stat('✓', 'Meja tersedia', state.tables.length - occupied, 'Siap menerima tamu', 'green')}
    </div>
    <div class="columns">
      <section class="panel floor">
        <div class="panel-head"><div><h2>Area layanan</h2><small>Pilih meja untuk melihat atau membuat tagihan.</small></div>
          <span class="floor-key"><i></i> Terisi</span>
        </div>
        <div class="filters">${areas.map(item => button(escape(item), 'area', area === item ? 'chip selected' : 'chip', item)).join('')}</div>
        <div class="table-list">${areas.filter(item => item !== 'Semua area' && (area === 'Semua area' || area === item)).map(item => `
          <section class="table-group"><h3>${escape(item)}</h3><div class="table-grid">
          ${state.tables.filter(table => table.area === item).map(table => {
            const order = orderAt(table.id)
            return `<button type="button" class="table-card ${table.id === tableId ? 'selected' : ''} ${order ? 'occupied' : ''}"
                data-action="table" data-value="${table.id}" aria-pressed="${table.id === tableId}">
              <span class="table-symbol" aria-hidden="true"></span><span class="table-number">${table.id}</span>
              <span class="table-meta">${order ? order.guests + ' tamu · Terisi' : table.seats + ' kursi · Tersedia'}</span>
            </button>`
          }).join('')}</div></section>`).join('')}</div>
      </section>
      ${renderBill()}
    </div>`
}

function stat(icon, title, number, caption, tone = '') {
  return `<div class="stat"><span class="stat-icon ${tone}" aria-hidden="true">${icon}</span><div><div class="stat-title">${title}</div><strong>${number}</strong><small>${caption}</small></div></div>`
}

function renderBill() {
  const table = state.tables.find(item => item.id === tableId)
  if (!table) return '<section class="panel shift-empty"><p>Belum ada meja aktif. Minta admin menyiapkan denah.</p></section>'
  const order = orderAt(tableId)
  const draft = order ? draftFor(order.id) : []
  const due = order ? total(order.lines) - paid(order) : 0
  return `<section class="panel bill">
    <div class="panel-head"><div><p class="eyebrow">TAGIHAN MEJA</p><h2>${table.id} <span>· ${escape(table.area)}</span></h2></div>
      ${badge(order ? 'Terisi' : 'Tersedia', order ? 'orange' : 'green')}</div>
    ${order ? `
      <div class="bill-meta"><span>#${String(order.number).padStart(4, '0')} · ${order.guests} tamu</span><span>${time(order.openedAt)}</span></div>
      <div class="bill-body">
        ${order.lines.length ? `<h3>Pesanan terkirim</h3>${order.lines.map(line => billLine(line)).join('')}` : ''}
        ${draft.length ? `<h3>Draft perangkat ini</h3>${draft.map((line, index) => billLine(line, index)).join('')}` : ''}
        ${!order.lines.length && !draft.length ? empty('≡', 'Pesanan masih kosong', 'Pilih menu untuk menambahkan item ke meja ini.') : ''}
      </div>
      <div class="bill-bottom">
        ${draft.length ? `<div class="bill-row"><span>Draft</span><strong>${rp(total(draft))}</strong></div>` : ''}
        ${paid(order) ? `<div class="bill-row"><span>Sudah dibayar</span><strong>${rp(paid(order))}</strong></div>` : ''}
        <div class="bill-row total"><span>Sisa tagihan</span><strong>${rp(due)}</strong></div>
        ${view === 'meja' ? button('+ Pilih menu', 'go-menu', 'secondary wide') : ''}
        ${canOrder() && draft.length ? button('Kirim ke dapur / bar', 'send', 'primary wide') : ''}
        ${canCash() ? button('Terima pembayaran', 'pay', draft.length ? 'secondary wide' : 'primary wide', '', due <= 0 || !!draft.length) : ''}
        ${canOrder() && !order.lines.length && !draft.length ? button('Batalkan buka meja', 'release-table', 'plain wide') : ''}
      </div>` : `
      <div class="bill-body">${empty('▤', 'Belum ada tagihan', 'Buka meja untuk mulai mencatat pesanan tamu.')}</div>
      <div class="bill-bottom"><div class="bill-row total"><span>Sisa tagihan</span><strong>${rp(0)}</strong></div>
      ${activeShift() && canOrder() ? button('+ Buka meja', 'open-table', 'primary wide') : !activeShift() && canCash() ? button('+ Buka shift', 'open-shift', 'primary wide') : ''}</div>`}
  </section>`
}

function empty(icon, title, detail) {
  return `<div class="empty"><span aria-hidden="true">${icon}</span><strong>${title}</strong><small>${detail}</small></div>`
}

function billLine(line, index) {
  const detail = [line.variant, line.option, line.note].filter(Boolean).join(' · ')
  return `<div class="line"><span class="qty">${line.quantity}×</span><div><strong>${escape(line.name)}</strong>
    ${detail ? `<small>${escape(detail)}</small>` : ''}</div><strong>${rp(line.quantity * line.price)}</strong>
    ${index === undefined ? '' : `<button class="remove" data-action="remove" data-value="${index}" aria-label="Hapus ${escape(line.name)}">×</button>`}</div>`
}

function renderMenu() {
  const categories = ['Semua', ...new Set(state.menu.map(item => item.category))]
  const products = state.menu.filter(item => (category === 'Semua' || item.category === category) &&
    item.name.toLowerCase().includes(search.trim().toLowerCase()))
  return `${heading('Menu & Pesanan', 'Tambahkan item, lalu kirim ke stasiun yang menyiapkannya.')}
    <div class="columns"><section class="panel catalog">
      <div class="panel-head"><div><h2>Katalog menu</h2><small>Katalog Sakapatat Semarang</small></div>
        <label class="table-picker">Meja <select id="table-picker">${state.tables.map(table => `
          <option value="${table.id}" ${table.id === tableId ? 'selected' : ''}>${table.id}${orderAt(table.id) ? ' · Terisi' : ''}</option>`).join('')}</select></label>
      </div>
      <div class="catalog-body">
        <input id="menu-search" type="search" placeholder="Cari makanan atau minuman" aria-label="Cari menu" value="${escape(search)}">
        <div class="filters">${categories.map(item => button(escape(item), 'category', category === item ? 'chip selected' : 'chip', item)).join('')}</div>
        <div class="product-grid">${products.map(product => {
          const price = product.price ?? Math.min(...product.variants.map(item => item.price))
          return `<button class="product" data-action="product" data-value="${product.id}" type="button" ${canOrder() && orderAt(tableId) ? '' : 'disabled'}>
            ${badge(product.station === 'bar' ? 'Bar' : 'Dapur', product.station === 'bar' ? 'green' : 'orange')}
            <strong>${escape(product.name)}</strong><span>${product.variants ? 'Mulai ' : ''}${rp(price)} <b aria-hidden="true">+</b></span></button>`
        }).join('')}</div>
        ${products.length ? '' : empty('⌕', 'Menu tidak ditemukan', 'Coba kata pencarian atau kategori lain.')}
      </div></section>${renderBill()}</div>`
}

function renderStation(station) {
  const titles = { dapur: 'Layar Dapur', bar: 'Layar Bar' }
  const tickets = shiftTickets().filter(ticket => ticket.station === station)
  return `${heading(titles[station], 'Pantau tiket, mulai pengerjaan, dan tandai saat pesanan siap.')}
    <div class="station-grid">${Object.entries(ticketNames).map(([status, title]) => {
      const group = tickets.filter(ticket => ticket.status === status)
      return `<section class="panel station-column"><div class="panel-head"><h2>${title}</h2>${badge(String(group.length), status === 'siap' ? 'green' : 'orange')}</div>
        <div class="station-body">${group.length ? group.map(renderTicket).join('') : empty('▤', 'Belum ada tiket', 'Tiket akan tampil di sini.')}</div></section>`
    }).join('')}</div>`
}

function renderTicket(ticket) {
  const order = state.orders.find(item => item.id === ticket.orderId)
  const lines = order.lines.filter(line => ticket.lineIds.includes(line.id))
  return `<article class="ticket"><div class="ticket-head"><strong>Meja ${ticket.tableId}</strong><small>#${String(ticket.number).padStart(4, '0')} · ${time(ticket.sentAt)}</small></div>
    <ul>${lines.map(line => `<li><strong>${line.quantity}× ${escape(line.name)}</strong>
      <small>${escape([line.variant, line.option, line.note].filter(Boolean).join(' · '))}</small></li>`).join('')}</ul>
    ${ticket.status === 'siap' ? `<small>Siap ${time(ticket.updatedAt)}</small>` :
      canAdvance(ticket.station) ? button(ticket.status === 'baru' ? 'Mulai proses' : 'Tandai siap', 'ticket', 'primary wide compact', ticket.id) : ''}</article>`
}

function renderShift() {
  const shift = activeShift() ?? state.shifts.at(-1)
  const orders = shift ? state.orders.filter(order => order.shiftId === shift.id && !order.cancelled) : []
  const payments = orders.flatMap(order => order.payments)
  const totals = Object.fromEntries(Object.keys(methodNames).map(method => [
    method, payments.filter(payment => payment.method === method).reduce((sum, payment) => sum + payment.amount, 0),
  ]))
  const open = orders.filter(order => !order.closedAt).length
  const tickets = shiftTickets().filter(ticket => ticket.status !== 'siap').length
  return `${heading('Kas & Shift', 'Lihat penerimaan, cetak struk, dan rekonsiliasi uang kas.',
    canCash() && shift && !shift.closedAt ? button('Tutup shift', 'close-shift', 'primary') : '')}
    ${shift ? `
    <div class="stats">
      ${stat('₨', 'Pembayaran diterima', rp(payments.reduce((sum, payment) => sum + payment.amount, 0)), 'Semua metode')}
      ${stat('◷', 'Tagihan aktif', open, 'Pada shift ini', 'orange')}
      ${stat('✓', 'Kas yang diharapkan', rp(shift.openingCash + totals.tunai), 'Modal kas + penerimaan tunai', 'green')}
    </div>
    <div class="columns shift-columns">
      <section class="panel"><div class="panel-head"><div><h2>Transaksi shift</h2><small>${escape(shift.businessDate)} · ${escape(shift.cashier)}</small></div>
        ${badge(shift.closedAt ? 'Ditutup' : 'Aktif', shift.closedAt ? 'neutral' : 'green')}</div>
        <div class="report-list">${orders.length ? orders.slice().reverse().map(order => `<div class="report-row">
          <div><strong>Meja ${order.tableId} · #${String(order.number).padStart(4, '0')}</strong><small>${time(order.openedAt)} · ${order.closedAt ? 'Lunas' : 'Terbuka'}</small></div>
          <strong>${rp(total(order.lines))}</strong>${order.closedAt ? button('Struk', 'receipt', 'secondary compact', order.id) : ''}</div>`).join('') :
          empty('▤', 'Belum ada transaksi', 'Tagihan pada shift ini akan tampil di sini.')}</div>
      </section>
      <section class="panel"><div class="panel-head"><h2>Rekonsiliasi</h2></div><div class="summary">
        <div class="bill-row"><span>Modal kas</span><strong>${rp(shift.openingCash)}</strong></div>
        ${Object.entries(totals).map(([method, value]) => `<div class="bill-row"><span>${methodNames[method]}</span><strong>${rp(value)}</strong></div>`).join('')}
        ${shift.closedAt ? `
          <div class="bill-row total"><span>Kas dihitung</span><strong>${rp(shift.countedCash)}</strong></div>
          <div class="bill-row"><span>Selisih</span><strong>${rp(shift.difference)}</strong></div>
          ${shift.note ? `<p class="hint">${escape(shift.note)}</p>` : ''}` :
          `<p class="hint">${open} tagihan terbuka · ${tickets} tiket belum siap</p>`}
      </div></section>
    </div>` : `<section class="panel shift-empty">${empty('◷', 'Belum ada shift', 'Siapkan modal kas untuk memulai operasional.')}${canCash() ? button('+ Buka shift', 'open-shift', 'primary') : ''}</section>`}
    ${state.shifts.some(item => item.closedAt && item.id !== shift?.id) ? `<section class="panel history"><div class="panel-head"><h2>Riwayat shift</h2></div>
    ${state.shifts.filter(item => item.closedAt && item.id !== shift?.id).slice().reverse().map(item => `<div class="report-row"><div><strong>${escape(item.businessDate)} · ${escape(item.cashier)}</strong><small>Tutup ${time(item.closedAt)} · Selisih ${rp(item.difference)}</small></div><strong>${rp(Object.values(item.payments).reduce((sum, value) => sum + value, 0))}</strong></div>`).join('')}</section>` : ''}`
}

function modal(title, content, submitLabel, submit) {
  currentSubmit = submit
  dialog.innerHTML = `<form><div class="dialog-head"><h2 id="dialog-title">${title}</h2><button type="button" class="remove" data-action="dismiss" aria-label="Tutup">×</button></div>
    <div class="dialog-body">${content}<div class="form-error" role="alert"></div></div><div class="dialog-actions">${button('Tutup', 'dismiss')}
    ${submitLabel ? `<button class="button primary" type="submit">${submitLabel}</button>` : ''}</div></form>`
  if (!dialog.open) dialog.showModal()
}

function field(title, name, attributes, type = 'text') {
  return `<label>${title}<input name="${name}" type="${type}" ${attributes}></label>`
}

function select(title, name, choices) {
  return `<label>${title}<select name="${name}">${choices.map(([id, text]) => `<option value="${escape(id)}">${escape(text)}</option>`).join('')}</select></label>`
}

function go(page) {
  view = page
  location.hash = page
  render()
}

function tableActions(action, order) {
  const table = state.tables.find(item => item.id === tableId)
  const version = state.version
  if (action === 'open-table') {
    modal('Buka meja ' + table.id, field('Jumlah tamu', 'guests', `required min="1" max="50" value="${table.seats}"`, 'number'),
      'Buka meja', async form => {
        if (await mutate('open-table', { tableId: table.id, guests: Number(form.get('guests')) }, version)) {
          go('menu')
          notify('Meja ' + table.id + ' dibuka.')
          return true
        }
        return false
      })
  }
  if (action === 'release-table' && order) {
    modal('Batalkan buka meja ' + table.id, '<p>Meja akan tersedia kembali.</p>', 'Batalkan meja',
      () => mutate('release-table', { orderId: order.id }, version))
  }
}

function editProduct(product, order) {
  if (!product || !order) return
  modal(escape(product.name), `
    ${product.variants ? select('Varian', 'variant', product.variants.map(item => [item.id, item.name + ' · ' + rp(item.price)])) : `<p class="dialog-total">${rp(product.price)}</p>`}
    ${product.options ? select('Pilihan saus', 'option', product.options.map(item => [item, item])) : ''}
    ${field('Jumlah', 'quantity', 'required min="1" max="99" value="1"', 'number')}
    ${field('Catatan untuk stasiun', 'note', 'maxlength="120" placeholder="Opsional"')}`, 'Tambah ke pesanan', form => {
    const variant = product.variants?.find(item => item.id === form.get('variant'))
    drafts.set(order.id, [...draftFor(order.id), {
      productId: product.id, name: product.name, variantId: variant?.id ?? '', variant: variant?.name ?? '',
      price: variant?.price ?? product.price, option: form.get('option') ?? '', note: form.get('note') ?? '',
      quantity: Number(form.get('quantity')),
    }])
    render()
    return true
  })
}

function payment(order) {
  if (!order || draftFor(order.id).length) return
  const version = state.version
  const due = total(order.lines) - paid(order)
  modal('Pembayaran · Meja ' + order.tableId, `
    <div class="bill-row total"><span>Sisa tagihan</span><strong>${rp(due)}</strong></div>
    ${select('Metode', 'method', Object.entries(methodNames))}
    ${field('Nominal dibayar', 'amount', `required min="1" max="${due}" value="${due}"`, 'number')}
    <div id="cash-fields">${field('Uang diterima', 'received', `required min="${due}" max="100000000" value="${due}"`, 'number')}
    <p id="change" class="hint">Kembalian ${rp(0)}</p></div>
    <div id="reference-fields" hidden>${field('Referensi QRIS / EDC', 'reference', 'maxlength="60" placeholder="Nomor transaksi yang sudah dikonfirmasi"')}
    <p class="hint">Verifikasi pembayaran pada aplikasi merchant atau terminal EDC sebelum mencatat.</p></div>`,
  'Catat pembayaran', async form => {
    const method = form.get('method')
    const amount = Number(form.get('amount'))
    const ok = await mutate('pay', {
      orderId: order.id, method, amount, received: Number(form.get('received')), reference: form.get('reference'),
    }, version)
    if (ok) notify(amount === due ? 'Tagihan lunas. Struk tersedia di Kas & Shift.' : 'Pembayaran sebagian tercatat.')
    return ok
  })
  const form = dialog.querySelector('form')
  const update = event => {
    const cash = form.elements.method.value === 'tunai'
    const amount = Number(form.elements.amount.value)
    const received = form.elements.received
    if (event?.target === form.elements.amount && cash && received.value === received.min) received.value = amount
    received.min = amount
    received.required = cash
    received.disabled = !cash
    dialog.querySelector('#cash-fields').hidden = !cash
    form.elements.reference.required = !cash
    form.elements.reference.disabled = cash
    dialog.querySelector('#reference-fields').hidden = cash
    dialog.querySelector('#change').textContent = 'Kembalian ' + rp(Math.max(0, Number(received.value) - amount))
  }
  form.addEventListener('input', update)
  update()
}

function shiftActions(action) {
  const version = state.version
  if (action === 'open-shift') {
    modal('Buka shift kasir', `
      ${field('Nama kasir', 'cashier', 'required maxlength="50" placeholder="Nama petugas"')}
      ${field('Modal kas (Rp)', 'openingCash', 'required min="0" max="100000000" value="0"', 'number')}`,
    'Buka shift', async form => {
      const ok = await mutate('open-shift', { cashier: form.get('cashier'), openingCash: Number(form.get('openingCash')) }, version)
      if (ok) notify('Shift kasir dibuka.')
      return ok
    })
    return
  }
  const shift = activeShift()
  if (!shift) return
  if (openOrders().length || shiftTickets().some(ticket => ticket.status !== 'siap')) {
    notify('Selesaikan semua tagihan dan tiket sebelum menutup shift.', true)
    return
  }
  const expected = shift.openingCash + state.orders.filter(order => order.shiftId === shift.id)
    .flatMap(order => order.payments).filter(item => item.method === 'tunai')
    .reduce((sum, item) => sum + item.amount, 0)
  modal('Tutup shift kasir', `
    <div class="bill-row total"><span>Kas yang diharapkan</span><strong>${rp(expected)}</strong></div>
    ${field('Kas fisik dihitung (Rp)', 'countedCash', 'required min="0" max="100000000" placeholder="0"', 'number')}
    ${field('Catatan selisih kas', 'note', 'maxlength="120" placeholder="Wajib jika terdapat selisih"')}`,
  'Konfirmasi tutup shift', async form => {
    const ok = await mutate('close-shift', { countedCash: Number(form.get('countedCash')), note: form.get('note') }, version)
    if (ok) notify('Shift ditutup dan rekonsiliasi tersimpan.')
    return ok
  })
  const form = dialog.querySelector('form')
  form.elements.countedCash.addEventListener('input', () => {
    form.elements.note.required = Number(form.elements.countedCash.value) !== expected
  })
}

function showReceipt(order) {
  if (!order?.closedAt || order.cancelled) return
  const paperControl = select('Lebar kertas', 'receipt-width', [['58', '58 mm'], ['80', '80 mm']])
  modal('Struk pembayaran', `
    <div class="receipt-controls">${paperControl}
      <p class="hint">Pilih lebar yang sama di pengaturan printer.</p>
    </div>
    <article class="receipt" data-width="80" aria-label="Pratinjau struk pembayaran">
      <header class="receipt-header">
        <img class="receipt-logo" src="/sakapatat-logo.jpeg" width="400" height="400" alt="Logo Sakapatat Semarang">
        <h3>Sakapatat Beer Garden</h3>
        <p>Semarang · Jl. Diponegoro No. 24</p>
        <p>Meja ${escape(order.tableId)} · #${String(order.number).padStart(4, '0')} · ${time(order.closedAt)}</p>
      </header>
      ${order.lines.map(line => billLine(line)).join('')}
      <div class="bill-row total"><span>Total</span><strong>${rp(total(order.lines))}</strong></div>
      ${order.payments.map(item => `<div class="bill-row"><span>${methodNames[item.method]}${item.reference ? ' · ' + escape(item.reference) : ''}</span><strong>${rp(item.amount)}</strong></div>`).join('')}
      ${state.actor ? '' : '<p class="hint">Struk simulasi</p>'}
    </article>`, 'Cetak', async () => {
    try {
      await dialog.querySelector('.receipt-logo').decode()
      window.print()
    } catch {
      notify('Logo belum bisa dimuat. Coba buka ulang struk sebelum mencetak.', true)
    }
    return false
  })
  const width = dialog.querySelector('[name="receipt-width"]')
  const receipt = dialog.querySelector('.receipt')
  width.value = '80'
  width.addEventListener('change', () => {
    receipt.dataset.width = width.value
  })
}

async function handleAction(action, value) {
  if (!state || busy) return
  const order = orderAt(tableId)
  switch (action) {
    case 'logout': {
      busy = true
      try {
        const response = await fetch('/api/logout', { method: 'POST' })
        if (!response.ok && response.status !== 401) throw new Error('Gagal keluar. Coba lagi.')
        location.replace('/login')
      } catch (error) {
        notify(error.message, true)
      } finally {
        busy = false
      }
      break
    }
    case 'area': area = value; render(); break
    case 'table': tableId = value; render(); break
    case 'category': category = value; render(); break
    case 'go-menu': go('menu'); break
    case 'go-shift': go('shift'); break
    case 'open-table':
    case 'release-table': tableActions(action, order); break
    case 'open-shift':
    case 'close-shift': shiftActions(action); break
    case 'pay': payment(order); break
    case 'receipt': showReceipt(state.orders.find(item => item.id === value)); break
    case 'product': editProduct(state.menu.find(item => item.id === value), order); break
    case 'remove':
      if (order && !pending) {
        drafts.set(order.id, draftFor(order.id).filter((_, index) => index !== Number(value)))
        render()
      }
      break
    case 'send':
      if (order && await mutate('send', { orderId: order.id, lines: draftFor(order.id) })) {
        drafts.delete(order.id)
        render()
        notify('Pesanan dikirim ke stasiun terkait.')
      }
      break
    case 'ticket':
      if (await mutate('ticket', { ticketId: value })) notify('Status tiket diperbarui.')
      break
  }
}

app.addEventListener('click', event => {
  const element = event.target.closest('[data-action]')
  if (element) void handleAction(element.dataset.action, element.dataset.value)
})
app.addEventListener('input', event => {
  if (event.target.id === 'menu-search') {
    search = event.target.value
    render()
  }
})
app.addEventListener('change', event => {
  if (event.target.id === 'table-picker') {
    tableId = event.target.value
    render()
  }
})
dialog.addEventListener('click', event => {
  if (event.target.closest('[data-action="dismiss"]') && !busy) dialog.close()
})
dialog.addEventListener('cancel', event => {
  if (busy) event.preventDefault()
})
dialog.addEventListener('submit', async event => {
  event.preventDefault()
  if (!busy && await currentSubmit?.(new FormData(event.target))) dialog.close()
})
window.addEventListener('hashchange', () => {
  view = location.hash.slice(1)
  if (state) render()
})
void refresh()
setInterval(() => { if (!busy) void refresh() }, 2500)
