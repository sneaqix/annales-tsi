// @ts-check
// Résumé de l'activité du worker pour le tableau de bord du Dell (dell-dashboard) :
// des comptages seulement (aucun contenu de sujet), écrits dans un fichier local (chmod 600).
// Le tableau de bord lit ce fichier : aucun accès à Supabase de son côté.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const DASHBOARD_FILE = process.env.ANNALES_DASHBOARD_FILE || path.join(os.homedir(), '.cache/annales-worker/dashboard.json')

/** Nombre de jobs correspondant aux filtres (requête « head », sans lire les lignes). */
async function count(db, build) {
  const { count: n, error } = await build(db.from('jobs').select('id', { count: 'exact', head: true }))
  if (error) throw new Error(error.message)
  return n ?? 0
}

/**
 * @param {any} db client Supabase du worker
 * @param {{ worker: object, window: object, now?: number }} o
 */
export async function buildDashboard(db, { worker, window, now = Date.now() }) {
  const since = new Date(now - 24 * 3600_000).toISOString()
  const [queued, running, done24, errors24, lastDone] = await Promise.all([
    count(db, (q) => q.eq('type', 'extract').eq('status', 'queued')),
    count(db, (q) => q.eq('status', 'running')),
    count(db, (q) => q.eq('type', 'extract').eq('status', 'done').gte('updated_at', since)),
    count(db, (q) => q.eq('type', 'extract').eq('status', 'error').gte('updated_at', since)),
    db.from('jobs').select('updated_at').eq('type', 'extract').eq('status', 'done').order('updated_at', { ascending: false }).limit(1),
  ])
  return {
    at: new Date(now).toISOString(),
    worker,
    window,
    extract: { queued, running, done24, errors24, lastDoneAt: lastDone.data?.[0]?.updated_at ?? null },
  }
}

export function writeDashboard(data, file = DASHBOARD_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 })
  fs.renameSync(tmp, file)
}
