import { mkdir, readFile, writeFile } from 'node:fs/promises'
const manifest = JSON.parse(await readFile('.openai/hosting.json', 'utf8'))
if (!manifest.project_id || manifest.d1 !== 'DB') throw new Error('Site identity and DB binding are required')

const assets = {}
for (const [route, path, mime] of [
  ['/', 'public/index.html', 'text/html'],
  ['/login', 'public/login.html', 'text/html'],
  ['/ganti-sandi', 'public/password.html', 'text/html'],
  ['/password.js', 'public/password.js', 'text/javascript'],
  ['/login.js', 'public/login.js', 'text/javascript'],
  ['/admin', 'public/admin.html', 'text/html'],
  ['/admin.js', 'public/admin.js', 'text/javascript'],
  ['/app.js', 'public/app.js', 'text/javascript'],
  ['/styles.css', 'public/styles.css', 'text/css'],
  ['/sakapatat-logo.jpeg', 'public/sakapatat-logo.jpeg', 'image/jpeg'],
]) {
  const encoding = mime.startsWith('text/') ? 'utf8' : 'base64'
  assets[route] = [mime, await readFile(path, encoding), encoding]
}

const sources = await Promise.all(['menu.js', 'worker/pos.js', 'worker/staff.js', 'worker/auth.js', 'worker/index.js'].map(path => readFile(path, 'utf8')))
const [menu, core, staff, auth, worker] = sources.map(source => source.replace(/^import .*\n/gm, ''))
const entry = [
  'const assets = ' + JSON.stringify(assets),
  menu.replace(/^export /gm, ''),
  core.replace(/^export /gm, ''),
  staff,
  auth,
  worker,
].join('\n\n')
await mkdir('dist/server', { recursive: true })
await writeFile('dist/server/index.js', entry)
