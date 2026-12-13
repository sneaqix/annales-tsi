// @ts-check
// Annales TSI worker: takes jobs from public.jobs (Realtime + periodic poll) and runs them
// with Claude Code headless on the user's subscription.
//
// Extraction jobs run in the night window (app_settings.extract_window, Europe/Paris),
// at most `per_night` per night, unless the job says {"now": true} (admin button), or the
// admin asked for N papers right away (app_settings.extract_now = {"remaining": N}): the next N
// queued extraction jobs then run at once, whatever the hour.
// When the subscription limit is reached, the job goes back to the queue and the worker
// pauses until the limit resets.
import fs from 'node:fs'
import { createClient } from '@supabase/supabase-js'
import WebSocket from 'ws'
import { loadEnv, log, required } from '../shared/env.mjs'
import { UsageLimitError } from './claude.mjs'
import { LIMIT_ERROR_PATTERN, pickRequeue } from './requeue.mjs'
import { startEmbedder } from './embedder.mjs'
import { handleExtract } from './extract.mjs'
import { handleHint, handleSolution } from './train.mjs'
import { windowState } from './schedule.mjs'
import { buildDashboard, writeDashboard } from './dashboard.mjs'

loadEnv()
const CONFIG_FILE = process.env.WORKER_CONFIG || new URL('./config.json', import.meta.url)
const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'))
const db = createClient(`https://${required('SUPABASE_PROJECT_REF')}.supabase.co`, required('SUPABASE_SECRET_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
  // Node 20 has no built-in WebSocket.
  realtime: { transport: /** @type {any} */ (WebSocket) },
})
const HANDLERS = { extract: handleExtract, hint: handleHint, solution: handleSolution }
// Users wait for these: they go first and run at any hour.
const INTERACTIVE = ['hint', 'solution']
const VERSION = '7' // 4: figures cropped from the PDF (figures_only jobs); 5: nightly quota counts finished jobs; 6: app_settings.extract_now; 7: « You've hit your … limit » reconnu comme limite d'abonnement

let busy = false
let pausedUntil = 0
/** @type {any} */
let current = null

async function settings() {
  const { data } = await db.from('app_settings').select('value').eq('key', 'extract_window').maybeSingle()
  return { start_hour: 1, end_hour: 7, per_night: 6, timezone: 'Europe/Paris', ...(data?.value ?? {}) }
}

/** Decides which extraction jobs may start now. */
async function extractMode() {
  const w = await settings()
  const { inside, startedAt } = windowState(new Date(), w)
  if (!inside) return { onlyNow: true, why: 'hors de la plage de nuit' }
  // locked_at keeps the time a job was claimed once it is done or failed (see finish), so this
  // counts every night job started since the window opened. A missing "now" key is NULL in SQL:
  // `not eq true` alone would leave out every night job.
  const { count, error } = await db.from('jobs').select('id', { count: 'exact', head: true })
    .eq('type', 'extract').gte('locked_at', startedAt.toISOString())
    .or('payload->>now.is.null,payload->>now.neq.true')
  if (error) { log.error('extract quota:', error.message); return { onlyNow: true, why: 'quota illisible' } }
  if ((count ?? 0) >= w.per_night) return { onlyNow: true, why: `quota de la nuit atteint (${count}/${w.per_night})` }
  return { onlyNow: false, why: `nuit, ${count ?? 0}/${w.per_night}` }
}

/** Papers the admin asked to extract right away (app_settings.extract_now.remaining). */
async function nowRequest() {
  const { data } = await db.from('app_settings').select('value').eq('key', 'extract_now').maybeSingle()
  return Math.max(0, Number(data?.value?.remaining) || 0)
}

async function setNowRequest(/** @type {number} */ remaining) {
  const { error } = await db.from('app_settings').upsert({ key: 'extract_now', value: { remaining: Math.max(0, remaining), at: new Date().toISOString() } })
  if (error) log.warn('extract_now:', error.message)
}

async function finish(/** @type {any} */ job, /** @type {{ status: string } & Record<string, unknown>} */ patch) {
  // A job going back to the queue is no longer claimed; a finished one keeps locked_at, which the
  // nightly quota counts.
  const clear = patch.status === 'queued' ? { locked_at: null } : {}
  const { error } = await db.from('jobs').update({ ...clear, ...patch }).eq('id', job.id)
  if (error) log.error(`job ${job.id}: could not save result: ${error.message}`)
}

async function runJob(/** @type {any} */ job) {
  const handler = HANDLERS[/** @type {keyof typeof HANDLERS} */ (job.type)]
  const t0 = Date.now()
  log.info(`job ${job.id} ${job.type} start (try ${job.tries}) ${JSON.stringify(job.payload)}`)
  try {
    const result = await handler(db, job, cfg, (m) => log.info(`job ${job.id}: ${m}`))
    await finish(job, { status: 'done', result, error: null })
    log.info(`job ${job.id} done in ${Math.round((Date.now() - t0) / 1000)} s: ${JSON.stringify({ ...result, titles: undefined, notes: undefined })}`)
  } catch (e) {
    const err = /** @type {Error} */ (e)
    if (err instanceof UsageLimitError) {
      // The paper was not extracted: give its place back to the admin's request.
      if (job.boosted) await setNowRequest((await nowRequest()) + 1)
      const until = err.resetAt && err.resetAt.getTime() > Date.now() ? err.resetAt : new Date(Date.now() + 60 * 60_000)
      pausedUntil = until.getTime()
      await finish(job, { status: 'queued', tries: Math.max(0, job.tries - 1), run_after: until.toISOString(), error: `limite d’abonnement atteinte, reprise vers ${until.toISOString()}` })
      log.warn(`job ${job.id}: usage limit reached, paused until ${until.toISOString()}`)
    } else if (job.tries < 3) {
      const retry = new Date(Date.now() + 15 * 60_000 * job.tries)
      await finish(job, { status: 'queued', run_after: retry.toISOString(), error: err.message.slice(0, 2000) })
      log.warn(`job ${job.id} failed (try ${job.tries}), retry at ${retry.toISOString()}: ${err.message}`)
    } else {
      await finish(job, { status: 'error', error: err.message.slice(0, 2000) })
      log.error(`job ${job.id} failed for good: ${err.message}`)
    }
  }
}

async function tick() {
  if (busy) return
  busy = true
  try {
    for (;;) {
      if (Date.now() < pausedUntil) return
      let { data, error } = await db.rpc('claim_job', { p_types: INTERACTIVE, p_only_now: false })
      if (!error && !data?.length) {
        const mode = await extractMode()
        const wanted = mode.onlyNow ? await nowRequest() : 0
        ;({ data, error } = await db.rpc('claim_job', { p_types: ['extract'], p_only_now: mode.onlyNow && !wanted }))
        if (!error && wanted) {
          const got = data?.[0]
          if (!got) { log.info('extract_now: nothing left in the queue, request cleared'); await setNowRequest(0) }
          else if (got.payload?.now !== true) {
            got.boosted = true
            await setNowRequest(wanted - 1)
            log.info(`extract_now: job ${got.id} runs now (${wanted - 1} left)`)
          }
        }
      }
      if (error) { log.error('claim_job:', error.message); return }
      const job = data?.[0]
      if (!job) return
      current = job
      await runJob(job)
      current = null
      dashboard(true)
    }
  } catch (e) {
    log.error('tick', e)
  } finally {
    busy = false
  }
}

// Résumé local pour le tableau de bord du Dell : toutes les 2 min et après chaque job.
let lastDashboard = 0
async function dashboard(force = false) {
  if (!force && Date.now() - lastDashboard < 2 * 60_000) return
  lastDashboard = Date.now()
  try {
    const w = await settings()
    const worker = { version: VERSION, model: cfg.model, busy: Boolean(current), paused_until: pausedUntil > Date.now() ? new Date(pausedUntil).toISOString() : null }
    writeDashboard(await buildDashboard(db, { worker, window: { start_hour: w.start_hour, end_hour: w.end_hour, per_night: w.per_night, timezone: w.timezone } }))
  } catch (e) {
    log.warn('dashboard:', /** @type {Error} */ (e).message)
  }
}

async function heartbeat() {
  dashboard()
  const value = { at: new Date().toISOString(), version: VERSION, model: cfg.model, busy: Boolean(current), job: current?.id ?? null, paused_until: pausedUntil > Date.now() ? new Date(pausedUntil).toISOString() : null }
  const { error } = await db.from('app_settings').upsert({ key: 'worker_heartbeat', value })
  if (error) log.warn('heartbeat:', error.message)
}

// Avant la v7, le message « You've hit your … limit » n'était pas reconnu : ces jobs ont été
// abandonnés après 3 essais au lieu d'attendre la reprise. On remet dans la file ceux dont le
// sujet n'a été ni extrait ni redemandé depuis (un par sujet). Les autres restent en erreur.
async function requeueLimitFailures() {
  const { data: lost, error } = await db.from('jobs').select('id,type,payload').eq('status', 'error').ilike('error', LIMIT_ERROR_PATTERN)
  if (error) return log.warn('requeue of limit-failed jobs:', error.message)
  if (!lost?.length) return
  const { data: live, error: e2 } = await db.from('jobs').select('type,payload').neq('status', 'error')
  if (e2) return log.warn('requeue of limit-failed jobs:', e2.message)
  const ids = pickRequeue(lost, live ?? [])
  const skipped = lost.filter((j) => !ids.includes(j.id)).map((j) => j.id)
  if (ids.length) {
    const { error: e3 } = await db.from('jobs')
      .update({ status: 'queued', tries: 0, error: null, run_after: new Date().toISOString() }).in('id', ids)
    if (e3) return log.warn('requeue of limit-failed jobs:', e3.message)
    log.warn(`${ids.length} job(s) failed on the usage limit put back in the queue: ${ids.join(', ')}`)
  }
  if (skipped.length) {
    // Sujet déjà couvert : on change le message pour ne plus les reconsidérer à chaque démarrage.
    await db.from('jobs').update({ error: 'limite d’abonnement (avant v7) ; sujet déjà extrait ou redemandé : non relancé' }).in('id', skipped)
    log.info(`${skipped.length} job(s) failed on the usage limit left as is (paper already covered): ${skipped.join(', ')}`)
  }
}

async function main() {
  log.info(`annales-worker v${VERSION} starting, model ${cfg.model}`)
  const { data: n } = await db.rpc('requeue_stale_jobs')
  if (n) log.warn(`${n} stale job(s) put back in the queue`)
  await requeueLimitFailures()
  db.channel('jobs-inserts')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'jobs' }, () => { tick() })
    .subscribe((status) => log.info(`realtime: ${status}`))
  setInterval(() => { tick(); heartbeat() }, cfg.pollSeconds * 1000)
  setInterval(() => { db.rpc('requeue_stale_jobs').then(() => {}) }, 10 * 60_000)
  heartbeat()
  tick()
  startEmbedder(db)
}

async function stop() {
  log.info('stopping')
  if (current) {
    // The job will run again; this try does not count.
    await finish(current, { status: 'queued', tries: Math.max(0, current.tries - 1), error: 'interrompu par un redémarrage du worker' })
    if (current.boosted) await setNowRequest((await nowRequest()) + 1)
  }
  process.exit(0)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  process.on('unhandledRejection', (e) => log.error('unhandledRejection', e))
  main()
}
