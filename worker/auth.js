const sessionCookie = '__Host-sakapatat_session'
const sessionSeconds = 12 * 60 * 60
const adminIdentity = { id: 'local:admin', name: 'Admin', role: 'admin', owner: true }
const utf8 = new TextEncoder()

function adminVerifier(env) {
  const match = /^([a-f0-9]{64}):([a-f0-9]{64})$/.exec(env.POS_ADMIN_VERIFIER ?? '')
  requireValue(match, 'Login admin belum dikonfigurasi.', 503)
  return match
}

function hex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

async function digest(value) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(value))))
}

async function passwordMatches(password, [, salt, expected]) {
  const key = await crypto.subtle.importKey('raw', utf8.encode(password), 'PBKDF2', false, ['deriveBits'])
  const saltBytes = Uint8Array.from(salt.match(/../g), byte => Number.parseInt(byte, 16))
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations: 100000 }, key, 256)
  return new Uint8Array(bits).reduce((difference, byte, index) =>
    difference | (byte ^ Number.parseInt(expected.slice(index * 2, index * 2 + 2), 16)), 0) === 0
}

function requestToken(request) {
  const pair = request.headers.get('cookie')?.split(';').map(entry => entry.trim())
    .find(entry => entry.startsWith(sessionCookie + '='))
  const token = pair?.slice(sessionCookie.length + 1)
  return /^[a-f0-9]{64}$/.test(token ?? '') ? token : null
}

function sessionResponse(token, age) {
  return Response.json({ ok: true }, { headers: {
    'Cache-Control': 'no-store',
    'Set-Cookie': `${sessionCookie}=${token}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Strict`,
  } })
}

async function staffIdentity(env, request) {
  const token = requestToken(request)
  requireValue(token, 'Masuk dengan akun admin POS.', 401)
  const [verifier] = adminVerifier(env)
  const tokenHash = await digest(verifier + ':' + token)
  const session = await env.DB.prepare('SELECT 1 AS active FROM pos_sessions WHERE token_hash = ? AND expires_at > ?')
    .bind(tokenHash, Date.now()).first()
  requireValue(session, 'Sesi sudah berakhir. Silakan masuk kembali.', 401)
  return adminIdentity
}

async function login(env, request) {
  requireValue(request.headers.get('origin') === new URL(request.url).origin, 'Asal permintaan tidak diizinkan.', 403)
  const { input } = await mutationBody(request)
  requireValue(typeof input?.username === 'string' && input.username.length <= 100 &&
    typeof input.password === 'string' && input.password.length > 0 && input.password.length <= 256,
    'Username atau kata sandi tidak sesuai.', 401)
  const verifier = adminVerifier(env)
  const now = Date.now()
  const bucket = Math.floor(now / 60_000)
  const client = await digest(request.headers.get('cf-connecting-ip') ?? 'unknown')
  const rateLimit = (id, limit) => env.DB.prepare(`INSERT INTO pos_login_limits (bucket, client, attempts) VALUES (?, ?, 1)
    ON CONFLICT(bucket, client) DO UPDATE SET attempts = attempts + 1 WHERE attempts < ?
    RETURNING attempts`).bind(bucket, id, limit)
  const [global, perClient] = await env.DB.batch([
    rateLimit('global', 40), rateLimit(client, 5),
    env.DB.prepare('DELETE FROM pos_login_limits WHERE bucket < ?').bind(bucket - 1),
  ])
  if (!global.results?.length || !perClient.results?.length) {
    return Response.json({ error: 'Terlalu banyak percobaan. Coba lagi dalam satu menit.' },
      { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': '60' } })
  }
  const valid = await passwordMatches(input.password, verifier)
  requireValue(valid && input.username === 'admin', 'Username atau kata sandi tidak sesuai.', 401)

  const token = hex(crypto.getRandomValues(new Uint8Array(32)))
  const tokenHash = await digest(verifier[0] + ':' + token)
  const previous = requestToken(request)
  const previousHash = previous ? await digest(verifier[0] + ':' + previous) : null
  await env.DB.batch([
    env.DB.prepare('DELETE FROM pos_sessions WHERE expires_at <= ? OR token_hash = ?').bind(now, previousHash),
    env.DB.prepare('INSERT INTO pos_sessions (token_hash, expires_at) VALUES (?, ?)')
      .bind(tokenHash, now + sessionSeconds * 1000),
    auditStatement(env.DB, adminIdentity, 'login', {}),
  ])
  return sessionResponse(token, sessionSeconds)
}

async function logout(env, request) {
  requireValue(request.headers.get('origin') === new URL(request.url).origin, 'Asal permintaan tidak diizinkan.', 403)
  const actor = await staffIdentity(env, request)
  const [verifier] = adminVerifier(env)
  const tokenHash = await digest(verifier + ':' + requestToken(request))
  await env.DB.batch([
    env.DB.prepare('DELETE FROM pos_sessions WHERE token_hash = ?').bind(tokenHash),
    auditStatement(env.DB, actor, 'logout', {}),
  ])
  return sessionResponse('', 0)
}
