// @ts-check
// Annales TSI file server: serves the raw PDFs stored on the home server.
//
// Every file request carries the user's Supabase access token (Authorization: Bearer ...).
// The token is verified locally against the project's public signing keys, then the row
// that points to the file is fetched from Supabase *with the user's own token*, so the
// database's row level security decides who can read what: the file server applies
// exactly the same visibility rules as the site.
//
// Routes
//   GET /health                       public, used by the site to know if the PC is online
//   GET /files/exam/:id/subject       official paper of an exam
//   GET /files/exam/:id/report        jury report of an exam
//   GET /files/document/:id           shared or private document (e.g. imported solutions)
//   GET /files/user-file/:id          private file of the signed-in user
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { loadEnv, log, required } from '../shared/env.mjs'

loadEnv()
const PROJECT_URL = `https://${required('SUPABASE_PROJECT_REF')}.supabase.co`
const PUBLISHABLE_KEY = required('SUPABASE_PUBLISHABLE_KEY')
const SECRET_KEY = required('SUPABASE_SECRET_KEY')
export const ROOT = path.resolve(process.env.FILES_ROOT || '/srv/annales')
const PORT = Number(process.env.FILES_PORT || 8787)
const HOST = process.env.FILES_HOST || '127.0.0.1'
const PUBLIC_URL = process.env.FILES_PUBLIC_URL || ''
const ALLOWED_ORIGINS = new Set(
  (process.env.FILES_ALLOWED_ORIGINS || 'https://sneaqix.github.io,http://localhost:5173,http://localhost:4173')
    .split(',').map((s) => s.trim()).filter(Boolean))
const VERSION = '1'

const jwks = createRemoteJWKSet(new URL(`${PROJECT_URL}/auth/v1/.well-known/jwks.json`))

class HttpError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) { super(message); this.status = status }
}

/** Returns the user id if the bearer token is a valid, unexpired Supabase access token. */
async function verifyToken(/** @type {http.IncomingMessage} */ req) {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '')
  if (!m) throw new HttpError(401, 'connexion requise')
  try {
    const { payload } = await jwtVerify(m[1], jwks, { issuer: `${PROJECT_URL}/auth/v1`, audience: 'authenticated' })
    if (!payload.sub) throw new Error('no sub')
    return { userId: payload.sub, token: m[1] }
  } catch {
    throw new HttpError(401, 'session invalide ou expirée')
  }
}

/** Reads one row through the REST API with the user's token, so RLS applies. */
async function fetchRowAsUser(/** @type {string} */ token, /** @type {string} */ table, /** @type {number} */ id, /** @type {string} */ columns) {
  const url = `${PROJECT_URL}/rest/v1/${table}?id=eq.${id}&select=${columns}`
  const r = await fetch(url, { headers: { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${token}` } })
  if (r.status === 401) throw new HttpError(401, 'session invalide ou expirée')
  if (!r.ok) throw new HttpError(502, 'base de données injoignable')
  const rows = await r.json()
  if (!rows.length) throw new HttpError(404, 'fichier introuvable ou non autorisé')
  return rows[0]
}

/** Maps a path stored in the database to a file inside ROOT; refuses anything outside. */
export function resolveInRoot(/** @type {string | null | undefined} */ rel, root = ROOT) {
  if (!rel) throw new HttpError(404, 'aucun fichier pour cet élément')
  if (path.isAbsolute(rel) || rel.includes('\0')) throw new HttpError(400, 'chemin invalide')
  const full = path.resolve(root, rel)
  if (full !== root && !full.startsWith(root + path.sep)) throw new HttpError(400, 'chemin invalide')
  if (path.extname(full).toLowerCase() !== '.pdf') throw new HttpError(400, 'seuls les PDF sont servis')
  return full
}

/** Streams a PDF with support for Range requests (used by PDF viewers). */
function sendPdf(/** @type {http.IncomingMessage} */ req, /** @type {http.ServerResponse} */ res, /** @type {string} */ file) {
  let stat
  try {
    // Refuse symlinks pointing outside the root.
    const real = fs.realpathSync(file)
    if (!real.startsWith(fs.realpathSync(ROOT) + path.sep)) throw new HttpError(400, 'chemin invalide')
    stat = fs.statSync(real)
    if (!stat.isFile()) throw new Error('not a file')
    file = real
  } catch (e) {
    if (e instanceof HttpError) throw e
    throw new HttpError(404, 'fichier absent du PC')
  }
  const headers = {
    'Content-Type': 'application/pdf',
    'Content-Disposition': `inline; filename="${path.basename(file).replace(/[^\w.-]/g, '_')}"`,
    'Accept-Ranges': 'bytes',
    // Never cache: a cached copy could be reopened later from the same browser without a token.
    'Cache-Control': 'no-store',
    Vary: 'Authorization, Origin',
    'Last-Modified': stat.mtime.toUTCString(),
  }
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''))
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : stat.size - Number(range[2])
    let end = range[1] && range[2] ? Number(range[2]) : stat.size - 1
    start = Math.max(0, start); end = Math.min(end, stat.size - 1)
    if (start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }).end()
      return
    }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1 })
    if (req.method === 'HEAD') return void res.end()
    fs.createReadStream(file, { start, end }).pipe(res)
    return
  }
  res.writeHead(200, { ...headers, 'Content-Length': stat.size })
  if (req.method === 'HEAD') return void res.end()
  fs.createReadStream(file).pipe(res)
}

function corsHeaders(/** @type {http.IncomingMessage} */ req) {
  const origin = req.headers.origin
  if (!origin || !ALLOWED_ORIGINS.has(origin)) return {}
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Range',
    'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Content-Disposition',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  }
}

/** @type {Array<[RegExp, (m: RegExpExecArray, token: string) => Promise<string>]>} */
const FILE_ROUTES = [
  [/^\/files\/exam\/(\d+)\/(subject|report)$/, async (m, token) => {
    const row = await fetchRowAsUser(token, 'exams', Number(m[1]), 'local_pdf_path,local_report_path')
    return m[2] === 'subject' ? row.local_pdf_path : row.local_report_path
  }],
  [/^\/files\/document\/(\d+)$/, async (m, token) => (await fetchRowAsUser(token, 'documents', Number(m[1]), 'local_path')).local_path],
  [/^\/files\/user-file\/(\d+)$/, async (m, token) => (await fetchRowAsUser(token, 'user_files', Number(m[1]), 'local_path')).local_path],
]

export async function handle(/** @type {http.IncomingMessage} */ req, /** @type {http.ServerResponse} */ res) {
  const cors = corsHeaders(req)
  for (const [k, v] of Object.entries(cors)) res.setHeader(k, v)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  // Browsers from other sites get no CORS headers, so they cannot read anything.
  if (req.method === 'OPTIONS') return void res.writeHead(204).end()

  const url = new URL(req.url || '/', 'http://localhost')
  const json = (/** @type {number} */ status, /** @type {object} */ body) =>
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify(body))

  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'méthode non autorisée')
    if (url.pathname === '/health') return json(200, { ok: true, service: 'annales-files', version: VERSION })
    for (const [re, lookup] of FILE_ROUTES) {
      const m = re.exec(url.pathname)
      if (!m) continue
      const { userId, token } = await verifyToken(req)
      const file = resolveInRoot(await lookup(m, token))
      log.info(`serve user=${userId.slice(0, 8)} ${url.pathname}`)
      return sendPdf(req, res, file)
    }
    throw new HttpError(404, 'adresse inconnue')
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500
    if (status >= 500) log.error(url.pathname, e)
    else if (status !== 404) log.warn(`${status} ${url.pathname}: ${/** @type {Error} */ (e).message}`)
    if (!res.headersSent) json(status, { error: e instanceof HttpError ? e.message : 'erreur interne' })
    else res.destroy()
  }
}

/** Publishes the public URL in app_settings so the site knows where to find the PC. */
async function publishUrl() {
  if (!PUBLIC_URL) return log.warn('FILES_PUBLIC_URL not set: the site will not find this server')
  const r = await fetch(`${PROJECT_URL}/rest/v1/app_settings?on_conflict=key`, {
    method: 'POST',
    headers: {
      apikey: SECRET_KEY, Authorization: `Bearer ${SECRET_KEY}`, 'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify({ key: 'file_server_url', value: PUBLIC_URL.replace(/\/+$/, '') }),
  })
  if (!r.ok) log.error('could not publish file_server_url:', r.status, await r.text())
  else log.info(`published file_server_url=${PUBLIC_URL}`)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (!fs.existsSync(ROOT)) log.warn(`files root ${ROOT} does not exist yet`)
  const server = http.createServer((req, res) => { handle(req, res) })
  server.requestTimeout = 30_000
  server.listen(PORT, HOST, () => log.info(`annales-files listening on http://${HOST}:${PORT}, root ${ROOT}`))
  publishUrl().catch((e) => log.error('publishUrl', e))
  const stop = () => { log.info('stopping'); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref() }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  process.on('unhandledRejection', (e) => log.error('unhandledRejection', e))
}
