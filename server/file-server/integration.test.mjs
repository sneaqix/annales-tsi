// Integration test of the file server against the real Supabase project.
// Starts the server on a temporary root, creates test rows and two throwaway accounts,
// checks every access rule, then deletes everything. Run: npm test (in server/).
// With FILES_TEST_PUBLIC_URL=https://... it targets the running service through the public
// URL instead (test files then go to a temporary folder inside /srv/annales).
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { loadEnv } from '../shared/env.mjs'

const env = loadEnv()
const API = `https://${env.SUPABASE_PROJECT_REF}.supabase.co`
const PORT = 18787
const PUBLIC = process.env.FILES_TEST_PUBLIC_URL?.replace(/\/+$/, '')
const BASE = PUBLIC || `http://127.0.0.1:${PORT}`
const ORIGIN = 'https://sneaqix.github.io'
const tag = Math.random().toString(36).slice(2, 7)
const realRoot = process.env.FILES_ROOT || '/srv/annales'
const root = PUBLIC ? path.join(realRoot, `_test-${tag}`) : fs.mkdtempSync(path.join(os.tmpdir(), 'annales-files-'))
// Paths stored in the database are relative to the server's root.
const rel = (p) => (PUBLIC ? `_test-${tag}/` : '') + p
const outside = path.join(os.tmpdir(), `annales-outside-${tag}.pdf`)   // never inside a served root
const PDF = Buffer.from('%PDF-1.4\n% test file ' + 'x'.repeat(2000) + '\n%%EOF\n')
let server
const ids = {}
const tokens = {}

async function rest(method, pathname, body, token) {
  const key = token ? env.SUPABASE_PUBLISHABLE_KEY : env.SUPABASE_SECRET_KEY
  const r = await fetch(API + pathname, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${token || key}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await r.text()
  if (!r.ok) throw new Error(`${method} ${pathname}: ${r.status} ${text}`)
  return text ? JSON.parse(text) : null
}

async function signup(username) {
  const r = await rest('POST', '/auth/v1/signup', {
    email: `${username}@comptes.annales-tsi.fr`, password: 'motdepasse-test',
    data: { username, signup_code: env.SIGNUP_CODE },
  }, 'anon')
  return { id: r.user.id, token: r.access_token }
}

const get = (p, token, headers = {}) => fetch(BASE + p, {
  headers: { Origin: ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
})

before(async () => {
  fs.mkdirSync(path.join(root, 'test'), { recursive: true })
  fs.writeFileSync(path.join(root, 'test/sujet.pdf'), PDF)
  fs.writeFileSync(path.join(root, 'test/prive.pdf'), PDF)
  fs.writeFileSync(path.join(root, 'test/perso.pdf'), PDF)
  fs.writeFileSync(outside, PDF)
  fs.symlinkSync(outside, path.join(root, 'test/lien.pdf'))

  const a = await signup(`test-fa-${tag}`)
  const b = await signup(`test-fb-${tag}`)
  ids.userA = a.id; ids.userB = b.id; tokens.a = a.token; tokens.b = b.token
  // A plays the admin (the row disappears with the account at the end).
  await rest('PATCH', `/rest/v1/profiles?id=eq.${a.id}`, { is_admin: true })

  ids.exam = (await rest('POST', '/rest/v1/exams', {
    bank_code: 'ccinp', year: 1990, subject_code: 'maths', epreuve_key: `test-${tag}`,
    epreuve_label: 'Test serveur de fichiers', local_pdf_path: rel('test/sujet.pdf'),
  }))[0].id
  ids.privateDoc = (await rest('POST', '/rest/v1/documents', {
    exam_id: ids.exam, kind: 'solution', title: 'test privé', local_path: rel('test/prive.pdf'),
    source: 'other', author: 'test', visibility: 'private', owner_id: ids.userA,
  }))[0].id
  ids.badDoc = (await rest('POST', '/rest/v1/documents', {
    exam_id: ids.exam, kind: 'other', title: 'test traversée', local_path: '../outside.pdf', source: 'other', author: 'test',
  }))[0].id
  ids.linkDoc = (await rest('POST', '/rest/v1/documents', {
    exam_id: ids.exam, kind: 'other', title: 'test lien', local_path: rel('test/lien.pdf'), source: 'other', author: 'test',
  }))[0].id
  ids.userFile = (await rest('POST', '/rest/v1/user_files', {
    owner_id: ids.userA, local_path: rel('test/perso.pdf'), title: 'test perso',
  }))[0].id

  if (PUBLIC) return
  server = spawn(process.execPath, [new URL('./index.mjs', import.meta.url).pathname], {
    env: { ...process.env, FILES_ROOT: root, FILES_PORT: String(PORT), FILES_PUBLIC_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stderr.on('data', (d) => process.env.DEBUG && process.stderr.write(d))
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(BASE + '/health')).ok) break } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100))
  }
})

after(async () => {
  server?.kill()
  if (ids.exam) await rest('DELETE', `/rest/v1/exams?id=eq.${ids.exam}`)   // cascades to documents
  if (ids.userFile) await rest('DELETE', `/rest/v1/user_files?id=eq.${ids.userFile}`)
  for (const u of [ids.userA, ids.userB].filter(Boolean)) await rest('DELETE', `/auth/v1/admin/users/${u}`)
  fs.rmSync(root, { recursive: true, force: true })
  // Uploads land in the real tree when testing through the public URL (test year 1990 only).
  const served = PUBLIC ? realRoot : root
  fs.rmSync(path.join(served, 'ccinp', '1990', `test-${tag}`), { recursive: true, force: true })
  for (const u of [ids.userA, ids.userB].filter(Boolean)) fs.rmSync(path.join(served, 'private', u), { recursive: true, force: true })
  fs.rmSync(outside, { force: true })
})

test('health is public and CORS is limited to the site', async () => {
  const ok = await get('/health')
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('access-control-allow-origin'), ORIGIN)
  const evil = await fetch(BASE + '/health', { headers: { Origin: 'https://evil.example' } })
  assert.equal(evil.headers.get('access-control-allow-origin'), null)
})

test('files need a valid token', async () => {
  assert.equal((await get(`/files/exam/${ids.exam}/subject`)).status, 401)
  assert.equal((await get(`/files/exam/${ids.exam}/subject`, 'not-a-jwt')).status, 401)
  const forged = tokens.a.split('.').slice(0, 2).join('.') + '.AAAA'
  assert.equal((await get(`/files/exam/${ids.exam}/subject`, forged)).status, 401)
})

test('signed-in user gets an official paper, with range support', async () => {
  const r = await get(`/files/exam/${ids.exam}/subject`, tokens.b)
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'application/pdf')
  assert.equal(r.headers.get('cache-control'), 'no-store')
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), PDF)
  const part = await get(`/files/exam/${ids.exam}/subject`, tokens.b, { Range: 'bytes=0-7' })
  assert.equal(part.status, 206)
  assert.equal(await part.text(), '%PDF-1.4')
})

test('missing report and unknown exam give 404', async () => {
  assert.equal((await get(`/files/exam/${ids.exam}/report`, tokens.a)).status, 404)
  assert.equal((await get('/files/exam/999999999/subject', tokens.a)).status, 404)
})

test('private document: owner yes, other user no', async () => {
  assert.equal((await get(`/files/document/${ids.privateDoc}`, tokens.a)).status, 200)
  assert.equal((await get(`/files/document/${ids.privateDoc}`, tokens.b)).status, 404)
})

test('private user file: owner yes, other user no', async () => {
  assert.equal((await get(`/files/user-file/${ids.userFile}`, tokens.a)).status, 200)
  assert.equal((await get(`/files/user-file/${ids.userFile}`, tokens.b)).status, 404)
})

test('paths outside the root are refused, even through a symlink', async () => {
  assert.equal((await get(`/files/document/${ids.badDoc}`, tokens.a)).status, 400)
  // 400 normally; 404 when the service runs with PrivateTmp and cannot even see the target.
  assert.ok([400, 404].includes((await get(`/files/document/${ids.linkDoc}`, tokens.a)).status))
})

test('only GET and HEAD are accepted', async () => {
  const r = await fetch(`${BASE}/files/exam/${ids.exam}/subject`, { method: 'POST', headers: { Authorization: `Bearer ${tokens.a}` } })
  assert.equal(r.status, 405)
})

const upload = (token, params, body = PDF) => fetch(`${BASE}/upload/document?${new URLSearchParams(params)}`, {
  method: 'POST', body, headers: { Origin: ORIGIN, Authorization: `Bearer ${token}`, 'Content-Type': 'application/pdf' },
})
const UPS = { kind: 'solution', title: 'Corrigé UPS', source: 'ups', author: 'UPS' }

test('admin uploads a shared solution; everybody can read it', async () => {
  const r = await upload(tokens.a, { exam_id: ids.exam, ...UPS })
  assert.equal(r.status, 201, await r.clone().text())
  const doc = await r.json()
  assert.equal(doc.visibility, 'shared')
  assert.match(doc.local_path, new RegExp(`^ccinp/1990/test-${tag}/documents/corrige-ups-[0-9a-f]{8}\\.pdf$`))
  const got = await get(`/files/document/${doc.id}`, tokens.b)
  assert.equal(got.status, 200)
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), PDF)
  const again = await upload(tokens.a, { exam_id: ids.exam, ...UPS })
  assert.equal(again.status, 409, 'same file twice is refused')
})

test('non-admin cannot upload a shared document', async () => {
  const other = Buffer.concat([PDF, Buffer.from('b')])
  const dir = path.join(PUBLIC ? realRoot : root, 'ccinp', '1990', `test-${tag}`, 'documents')
  const before = fs.readdirSync(dir).length
  const r = await upload(tokens.b, { exam_id: ids.exam, ...UPS }, other)
  assert.equal(r.status, 403)
  assert.equal(fs.readdirSync(dir).length, before, 'refused upload leaves no file behind')
  assert.deepEqual(fs.readdirSync(path.join(PUBLIC ? realRoot : root, '.uploads')), [], 'no temporary file left')
})

test('private upload: owner only, not even the admin', async () => {
  const mine = Buffer.concat([PDF, Buffer.from('private')])
  const r = await upload(tokens.b, { exam_id: ids.exam, kind: 'solution', title: 'Mon corrigé', source: 'me', author: 'moi', visibility: 'private' }, mine)
  assert.equal(r.status, 201, await r.clone().text())
  const doc = await r.json()
  assert.ok(doc.local_path.startsWith(`private/${ids.userB}/`))
  assert.equal((await get(`/files/document/${doc.id}`, tokens.b)).status, 200)
  assert.equal((await get(`/files/document/${doc.id}`, tokens.a)).status, 404)
})

test('paid source is forced private', async () => {
  const paid = Buffer.concat([PDF, Buffer.from('paid')])
  const r = await upload(tokens.a, { exam_id: ids.exam, kind: 'solution', title: 'Doc Solus', source: 'doc_solus', author: 'Doc Solus' }, paid)
  assert.equal(r.status, 201)
  assert.equal((await r.json()).visibility, 'private')
})

test('upload checks: source required, PDF only, token required', async () => {
  assert.equal((await upload(tokens.a, { exam_id: ids.exam, kind: 'solution', title: 'x' })).status, 400)
  assert.equal((await upload(tokens.a, { exam_id: ids.exam, kind: 'solution', title: 'x', source: 'ups' })).status, 400)
  assert.equal((await upload(tokens.a, { exam_id: ids.exam, ...UPS }, Buffer.from('<html>not a pdf</html>'))).status, 400)
  const anon = await fetch(`${BASE}/upload/document?exam_id=${ids.exam}`, { method: 'POST', body: PDF })
  assert.equal(anon.status, 401)
})

test('query embedding: token required, 1024 dimensions', async () => {
  const anon = await fetch(`${BASE}/embed`, { method: 'POST', body: JSON.stringify({ text: 'x' }) })
  assert.equal(anon.status, 401)
  const t0 = Date.now()
  const r = await fetch(`${BASE}/embed`, { method: 'POST', headers: { Authorization: `Bearer ${tokens.b}`, Origin: ORIGIN }, body: JSON.stringify({ text: 'matrice diagonalisable' }) })
  if (r.status === 503) return   // Ollama not running in this environment
  assert.equal(r.status, 200)
  const body = await r.json()
  assert.equal(body.embedding.length, 1024)
  console.log(`# embed latency ${Date.now() - t0} ms (${body.model})`)
})
