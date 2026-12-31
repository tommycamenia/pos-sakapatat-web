const content = document.querySelector('#admin-content')
const notice = document.querySelector('#admin-notice')
const date = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' })
const rupiah = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 })
let data
const roles = ['admin', 'supervisor', 'kasir', 'pelayan', 'dapur', 'bar']
let tab = 'staff'
let staffData
let selected
let busy = false

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char])
const field = (name, title, value, attrs = '') =>
  `<label>${title}<input name="${name}" value="${escape(value)}" ${attrs}></label>`
const choices = (name, title, options, current) =>
  `<label>${title}<select name="${name}">${options.map(option =>
    `<option ${current === option ? 'selected' : ''}>${escape(option)}</option>`).join('')}</select></label>`
const checkbox = active => `<label class="admin-toggle"><input type="checkbox" name="active" ${active ? 'checked' : ''}> Aktif</label>`

async function request(url, body) {
  const response = await fetch(url, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  } : { cache: 'no-store' })
  const result = await response.json()
  if (response.status === 401) location.replace('/login')
  if (result.code === 'password_required') location.replace('/ganti-sandi')
  if (!response.ok) throw Object.assign(new Error(result.error ?? 'Permintaan gagal.'), { status: response.status })
  return result
}

async function refresh() {
  if (tab === 'staff') staffData = await request('/api/staff')
  else data = await request('/api/admin')
  render()
}

function formFields(record) {
  const item = record ?? {}
  const key = field('id', 'Kode', item.id, 'required maxlength="40" pattern="[A-Za-z0-9][A-Za-z0-9_\\-]{0,39}"' + (record ? ' readonly' : ''))
  const active = checkbox(item.active ?? true)
  if (tab === 'tables') return key + field('area', 'Area', item.area, 'required maxlength="50"') +
    field('seats', 'Jumlah kursi', item.seats ?? 4, 'type="number" required min="1" max="50"') + active
  return key + field('name', 'Nama menu', item.name, 'required maxlength="100"') +
    field('category', 'Kategori', item.category, 'required maxlength="50"') +
    choices('station', 'Stasiun', ['dapur', 'bar'], item.station) +
    field('price', 'Harga dasar (Rp)', item.price, 'type="number" min="1" max="100000000"') +
    `<label>Varian opsional <small>Satu per baris, gunakan format kode | nama | harga. Harga dasar dipakai jika varian kosong.</small>
    <textarea name="variants" rows="3" placeholder="regular | Regular | 35000">${escape(item.variants?.map(v => [v.id, v.name, v.price].join(' | ')).join('\n'))}</textarea></label>
    <label>Pilihan opsional <small>Satu per baris. Jika diisi, staf memilih satu saat memesan.</small>
    <textarea name="options" rows="3">${escape(item.options?.join('\n'))}</textarea></label>` + active
}

function render() {
  document.querySelectorAll('[data-tab]').forEach(button => {
    const active = button.dataset.tab === tab
    button.classList.toggle('selected', active)
    button.setAttribute('aria-pressed', active)
  })
  if (tab === 'staff') {
    renderStaff()
    return
  }
  if (tab === 'audit') {
    content.innerHTML = `<section class="panel"><div class="panel-head"><h2>100 aktivitas terbaru</h2><button type="button" class="button secondary" data-refresh>Muat ulang</button></div>
      ${data.audit.map(event => `<div class="report-row"><div><strong>${escape(event.action)}</strong><small>${escape(event.actor_name)} (${escape(event.actor_id)}) · ${date.format(new Date(event.at))} WIB</small>
      <small>${escape(event.details)}</small></div></div>`).join('') || '<p class="summary">Belum ada aktivitas tercatat.</p>'}</section>`
    return
  }
  const items = data[tab]
  const record = items.find(item => item.id === selected)
  const title = { menu: 'Menu & harga', tables: 'Meja' }[tab]
  const description = {
    menu: 'Harga baru berlaku untuk pesanan yang dikirim setelah perubahan.',
    tables: 'Meja dengan tagihan terbuka harus diselesaikan sebelum dinonaktifkan.',
  }[tab]
  content.innerHTML = `<div class="columns">
    <section class="panel"><div class="panel-head"><div><h2>${title}</h2><small>${description}</small></div><button type="button" class="button secondary" data-new>Tambah</button></div>
    ${items.map(item => {
      const caption = item.area ?
        item.area + ' · ' + item.seats + ' kursi' : item.category + ' · ' + (item.price ? rupiah.format(item.price) : item.variants.length + ' varian')
      return `<div class="report-row"><div><strong>${escape(item.name ?? item.id)}</strong>
      <small>${escape(caption)} · ${item.active ? 'Aktif' : 'Nonaktif'}</small></div>
      <button class="button secondary compact" data-edit="${escape(item.id)}">Edit</button></div>`
    }).join('') || '<p class="summary">Belum ada data.</p>'}</section>
    <section class="panel"><div class="panel-head"><h2>${record ? 'Edit' : 'Tambah'} ${title.toLowerCase()}</h2></div>
    <form class="admin-form">${formFields(record)}<button class="button primary" type="submit">Simpan</button></form></section>
    </div>`
}

function renderStaff() {
  const record = staffData.staff.find(item => item.username === selected)
  const self = record?.username === staffData.username
  const editButton = item => item.username === staffData.username ? '' :
    `<button class="button secondary compact" data-edit="${escape(item.username)}">Edit</button>`
  content.innerHTML = `<div class="columns">
    <section class="panel"><div class="panel-head"><div><h2>Akun staf</h2><small>Setiap staf masuk dengan username dan kata sandinya sendiri.</small></div><button type="button" class="button secondary" data-new>Tambah</button></div>
      <div class="report-row"><div><strong>Admin utama</strong><small>admin · Akun pemilik</small></div></div>
      ${staffData.staff.map(item => `<div class="report-row"><div><strong>${escape(item.name)}</strong>
      <small>${escape(item.username)} · ${escape(item.role)} · ${item.active ? (item.pending ? 'Perlu ganti sandi' : 'Aktif') : 'Nonaktif'}</small></div>
      ${editButton(item)}</div>`).join('')}</section>
    <section class="panel"><div class="panel-head"><h2>${record ? 'Edit staf' : 'Tambah staf'}</h2></div>
      ${self ? '' : `<form class="admin-form" data-staff>
      ${field('username', 'Username', record?.username, 'required minlength="3" maxlength="40"' + (record ? ' readonly' : ''))}
      ${field('name', 'Nama staf', record?.name, 'required maxlength="80"')}
      ${choices('role', 'Peran', roles, record?.role ?? 'pelayan')}
      ${checkbox(record ? !!record.active : true)}
      <button class="button primary" type="submit" value="${record ? 'update' : 'create'}">Simpan</button>
      ${record ? '<button class="button secondary" type="submit" value="reset">Reset kata sandi</button>' : ''}
      </form>`}</section></div>`
}

function showTemporaryPassword(password) {
  const box = document.createElement('dialog')
  box.innerHTML = `<form method="dialog"><div class="dialog-head"><h2>Kata sandi sementara</h2></div>
    <div class="dialog-body"><p>Berikan kata sandi ini langsung kepada staf. Kata sandi hanya muncul sekali dan wajib diganti saat masuk.</p>
    <label>Kata sandi <input readonly aria-label="Kata sandi sementara"></label></div>
    <div class="dialog-actions"><button class="button primary">Selesai</button></div></form>`
  box.querySelector('input').value = password
  document.body.append(box)
  box.addEventListener('close', () => box.remove(), { once: true })
  box.showModal()
}

function lines(value) {
  return String(value ?? '').split('\n').map(line => line.trim()).filter(Boolean)
}

document.addEventListener('click', event => {
  const button = event.target.closest('button')
  if ((!data && !staffData) || busy || !button) return
  if (button.dataset.tab) {
    tab = button.dataset.tab
    selected = undefined
    refresh().catch(error => { notice.textContent = error.message })
    return
  }
  if (button.hasAttribute('data-new')) { selected = undefined; render(); content.querySelector('input')?.focus() }
  if (button.dataset.edit) { selected = button.dataset.edit; render(); content.querySelector('form')?.scrollIntoView({ block: 'nearest' }) }
  if (button.hasAttribute('data-refresh')) refresh().catch(error => { notice.textContent = error.message })
})

content.addEventListener('submit', async event => {
  event.preventDefault()
  if (busy) return
  busy = true
  const values = Object.fromEntries(new FormData(event.target))
  const submit = event.submitter ?? event.target.querySelector('button[type="submit"]')
  const operation = event.target.hasAttribute('data-staff') ? submit.value : ''
  if (operation === 'reset' && !window.confirm('Reset kata sandi dan akhiri sesi staf ini?')) {
    busy = false
    return
  }
  submit.disabled = true
  notice.textContent = ''
  try {
    if (operation) {
      const saved = await request('/api/staff', { ...values, active: !!values.active, operation })
      selected = values.username.trim().toLowerCase()
      if (saved.temporaryPassword) showTemporaryPassword(saved.temporaryPassword)
      await refresh()
      notice.textContent = 'Akun staf tersimpan.'
      return
    }
    const variants = lines(values.variants).map(line => {
      const [id, name, price, extra] = line.split('|').map(part => part.trim())
      if (!id || !name || !price || extra !== undefined) throw new Error('Gunakan format kode | nama | harga untuk setiap varian.')
      return { id, name, price: Number(price) }
    })
    await request('/api/actions', {
      ...values, active: !!values.active, seats: Number(values.seats), price: Number(values.price),
      variants, options: lines(values.options), action: tab === 'tables' ? 'save-table' : 'save-product',
      requestId: crypto.randomUUID(), version: data.version,
    })
    selected = values.id
    await refresh()
    notice.textContent = 'Perubahan tersimpan.'
  } catch (error) {
    notice.textContent = error.message
    if (error.status === 409) {
      try { data = await request('/api/admin') } catch { /* Keep the form for manual retry. */ }
    }
  } finally {
    busy = false
    submit.disabled = false
  }
})

refresh().catch(error => { notice.textContent = error.message })
