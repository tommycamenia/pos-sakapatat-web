import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
const manifest = JSON.parse(await readFile('.openai/hosting.json', 'utf8'))
if (!manifest.project_id || manifest.d1 !== 'DB') throw new Error('Site identity and DB binding are required')
const assets = {}
for (const [route, path, mime] of [
  ['/', 'public/index.html', 'text/html'],
  ['/app.js', 'public/app.js', 'text/javascript'],
  ['/styles.css', 'public/styles.css', 'text/css'],
]) {
  assets[route] = [mime, await readFile(path, 'utf8')]
}
await mkdir('dist/server', { recursive: true })
for (const name of ['index.js', 'pos.js']) await copyFile('worker/' + name, 'dist/server/' + name)
await copyFile('menu.js', 'dist/menu.js')
await writeFile('dist/server/assets.js', 'export default ' + JSON.stringify(assets) + '\n')
