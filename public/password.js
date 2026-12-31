const form = document.querySelector('#login')
const message = document.querySelector('#login-message')
const submit = form.querySelector('button[type="submit"]')

async function save(path, payload) {
  const response = await fetch(path, {
    method: 'POST',
    ...(payload ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } : {}),
  })
  if (response.ok || response.status === 401) return location.replace('/login')
  const data = await response.json()
  throw new Error(data.error ?? 'Permintaan gagal.')
}

form.addEventListener('submit', async event => {
  event.preventDefault()
  const { currentPassword, newPassword, confirm } = Object.fromEntries(new FormData(form))
  if (newPassword !== confirm) {
    message.textContent = 'Ulangi kata sandi baru dengan nilai yang sama.'
    return
  }
  submit.disabled = true
  message.textContent = ''
  try { await save('/api/password', { currentPassword, newPassword }) }
  catch (error) { message.textContent = error.message }
  finally { submit.disabled = false }
})

document.querySelector('#password-logout').addEventListener('click', () => {
  save('/api/logout').catch(error => { message.textContent = error.message })
})
