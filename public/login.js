const form = document.querySelector('#login')
const button = form.querySelector('button')
const message = document.querySelector('#login-message')

form.addEventListener('submit', async event => {
  event.preventDefault()
  if (button.disabled) return
  button.disabled = true
  message.textContent = ''
  try {
    const response = await fetch('/api/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.fromEntries(new FormData(form))),
    })
    const data = await response.json()
    if (!response.ok) throw new Error(data.error)
    location.replace(data.mustChangePassword ? '/ganti-sandi' : '/')
  } catch (error) {
    message.textContent = error.message || 'Gagal masuk. Coba lagi.'
    form.elements.password.value = ''
    form.elements.password.focus()
  } finally {
    button.disabled = false
  }
})
