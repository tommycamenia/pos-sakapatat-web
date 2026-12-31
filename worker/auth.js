const sessionCookie = '__Host-sakapatat_session'
const sessionSeconds = 12 * 60 * 60
const adminIdentity = { id: 'local:admin', username: 'admin', name: 'Admin', role: 'admin', owner: true }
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

function parseVerifier(value) {
  return /^([a-f0-9]{64}):([a-f0-9]{64})$/.exec(value ?? '')
}

async function derivePassword(password, salt) {
  const key = await crypto.subtle.importKey('raw', utf8.encode(password), 'PBKDF2', false, ['deriveBits'])
  const saltBytes = Uint8Array.from(salt.match(/../g), byte => Number.parseInt(byte, 16))
  return new Uint8Array(await crypto.subtle.deriveBits({
    name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations: 100000,
  }, key, 256))
}

async function passwordMatches(password, [, salt, expected]) {
  const bits = await derivePassword(password, salt)
  return bits.reduce((difference, byte, index) =>
    difference | (byte ^ Number.parseInt(expected.slice(index * 2, index * 2 + 2), 16)), 0) === 0
}

async function makeVerifier(password) {
  const salt = hex(crypto.getRandomValues(new Uint8Array(32)))
  return salt + ':' + hex(await derivePassword(password, salt))
}

function staffActor(record) {
  return { id: 'local:' + record.username, username: record.username, name: record.display_name,
    role: record.role, owner: false, mustChangePassword: !!record.must_change_password }
}

function requestToken(request) {
  const pair = request.headers.get('cookie')?.split(';').map(entry => entry.trim())
    .find(entry => entry.startsWith(sessionCookie + '='))
  const token = pair?.slice(sessionCookie.length + 1)
  return /^[a-f0-9]{64}$/.test(token ?? '') ? token : null
}

function sessionResponse(token, age, mustChangePassword = false) {
  return Response.json({ ok: true, mustChangePassword }, { headers: {
    'Cache-Control': 'no-store',
    'Set-Cookie': `${sessionCookie}=${token}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Strict`,
  } })
}

async function staffIdentity(env, request) {
  const token = requestToken(request)
  requireValue(token, 'Masuk dengan akun POS.', 401)
  const [verifier] = adminVerifier(env)
  const tokenHash = await digest(verifier + ':' + token)
  const session = await env.DB.prepare(`SELECT sessions.staff_username, accounts.username,
    accounts.display_name, accounts.role, accounts.must_change_password
    FROM pos_sessions sessions LEFT JOIN staff_accounts accounts ON accounts.username = sessions.staff_username
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?
      AND (sessions.staff_username IS NULL OR accounts.active = 1)`)
    .bind(tokenHash, Date.now()).first()
  requireValue(session, 'Sesi sudah berakhir. Silakan masuk kembali.', 401)
  return session.staff_username ? staffActor(session) : adminIdentity
}

async function login(env, request) {
  requireValue(request.headers.get('origin') === new URL(request.url).origin, 'Asal permintaan tidak diizinkan.', 403)
  const { input } = await mutationBody(request)
  requireValue(typeof input?.username === 'string' && input.username.length <= 100 &&
    typeof input.password === 'string' && input.password.length > 0 && input.password.length <= 256,
    'Username atau kata sandi tidak sesuai.', 401)
  const verifier = adminVerifier(env)
  const username = input.username.trim().toLowerCase()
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
  const account = username === 'admin' ? null : await staffRecord(env.DB, username)
  const staffVerifier = parseVerifier(account?.verifier)
  const valid = await passwordMatches(input.password, staffVerifier ?? verifier)
  requireValue(valid && (username === 'admin' || (account?.active && staffVerifier)), 'Username atau kata sandi tidak sesuai.', 401)
  const actor = account ? staffActor(account) : adminIdentity
  const token = hex(crypto.getRandomValues(new Uint8Array(32)))
  const tokenHash = await digest(verifier[0] + ':' + token)
  const previous = requestToken(request)
  const previousHash = previous ? await digest(verifier[0] + ':' + previous) : null
  const expiresAt = now + sessionSeconds * 1000
  const issue = account ? env.DB.prepare(`INSERT INTO pos_sessions (token_hash, expires_at, staff_username)
    SELECT ?, ?, username FROM staff_accounts WHERE username = ? AND active = 1 AND revision = ?`)
    .bind(tokenHash, expiresAt, username, account.revision) :
    env.DB.prepare('INSERT INTO pos_sessions (token_hash, expires_at) VALUES (?, ?)').bind(tokenHash, expiresAt)
  const [, issued] = await env.DB.batch([
    env.DB.prepare('DELETE FROM pos_sessions WHERE expires_at <= ? OR token_hash = ?').bind(now, previousHash),
    issue,
    guardedAudit(env.DB, actor, 'login', {}),
  ])
  requireValue(issued.meta.changes === 1, 'Akun berubah. Silakan masuk kembali.', 409)
  return sessionResponse(token, sessionSeconds, actor.mustChangePassword)
}

async function changeStaffPassword(env, request, actor) {
  requireValue(!actor.owner, 'Kata sandi pemilik dikelola melalui konfigurasi Sites.', 403)
  const { input } = await mutationBody(request)
  requireValue(typeof input?.currentPassword === 'string' && input.currentPassword.length > 0 && input.currentPassword.length <= 256 &&
    typeof input.newPassword === 'string' && input.newPassword.length >= 12 && input.newPassword.length <= 256 &&
    input.currentPassword !== input.newPassword, 'Gunakan kata sandi baru yang berbeda, minimal 12 karakter.')
  const account = await staffRecord(env.DB, actor.username)
  requireValue(account?.active && await passwordMatches(input.currentPassword, parseVerifier(account.verifier)),
    'Kata sandi saat ini tidak sesuai.', 403)
  const verifier = await makeVerifier(input.newPassword)
  const [updated] = await env.DB.batch([
    env.DB.prepare(`UPDATE staff_accounts SET verifier = ?, must_change_password = 0, revision = revision + 1
      WHERE username = ? AND active = 1 AND revision = ?`).bind(verifier, actor.username, account.revision),
    guardedAudit(env.DB, actor, 'change-password', {}),
    env.DB.prepare('DELETE FROM pos_sessions WHERE staff_username = ? AND changes() = 1').bind(actor.username),
  ])
  requireValue(updated.meta.changes === 1, 'Akun berubah. Masuk kembali.', 409)
  return sessionResponse('', 0)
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
