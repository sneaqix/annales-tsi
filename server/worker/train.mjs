// @ts-check
// "hint" and "solution" jobs, created from the exercise page. They run at any hour (users wait
// for them), with the same sandboxed claude -p as the extraction.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runClaude } from './claude.mjs'
import { fill } from './extract.mjs'
import { storedPaths } from './figures.mjs'

const PROMPTS = new URL('./prompts/', import.meta.url).pathname

function ok(/** @type {{ data: any, error: any }} */ r, /** @type {string} */ what) {
  if (r.error) throw new Error(`${what} : ${r.error.message}`)
  return r.data
}

/** Loads the exercise and writes exercise.md into a fresh working folder. */
async function prepare(/** @type {any} */ db, /** @type {any} */ job) {
  const id = Number(job.payload?.exercise_id)
  if (!Number.isInteger(id)) throw new Error('exercise_id manquant')
  const ex = ok(await db.from('exercises').select('*, exams(year, epreuve_label, banks(name))').eq('id', id).single(), 'exercice')
  const work = fs.mkdtempSync(path.join(os.tmpdir(), `annales-job-${job.id}-`))
  // Figures: copied next to exercice.md so that Claude can look at them.
  const figures = []
  let statement = ex.statement_latex
  for (const key of storedPaths([ex.statement_latex])) {
    const { data, error } = await db.storage.from('figures').download(key)
    if (error || !data) continue
    const file = `figure-${figures.length + 1}.png`
    fs.writeFileSync(path.join(work, file), Buffer.from(await data.arrayBuffer()))
    statement = statement.split(`figures/${key}`).join(file)
    figures.push(file)
  }
  fs.writeFileSync(path.join(work, 'exercice.md'), statement)
  const vars = {
    bank_name: ex.exams?.banks?.name ?? '', year: ex.exams?.year ?? '', epreuve_label: ex.exams?.epreuve_label ?? '',
    number: ex.number, title: ex.title ?? '(sans titre)',
  }
  const figuresNote = figures.length
    ? `\n\n## Figures\n\nL'énoncé contient ${figures.length} figure(s) : ${figures.map((f) => `\`${f}\``).join(', ')}, dans le dossier courant et citées dans \`exercice.md\`. Ouvre-les avec l'outil Read : elles font partie de l'énoncé. Ne mets pas d'image dans ta réponse.`
    : ''
  return { ex, work, vars, figuresNote }
}

const usageOf = (/** @type {any} */ run, /** @type {string} */ model) => ({
  model, cost_usd: run.costUsd, duration_ms: run.durationMs, turns: run.turns,
  tokens: { input: run.usage.input_tokens, cache_read: run.usage.cache_read_input_tokens, cache_write: run.usage.cache_creation_input_tokens, output: run.usage.output_tokens },
})

/** Reads out/hints.json: exactly three non-empty Markdown strings. */
export function readHints(/** @type {string} */ outDir) {
  const p = path.join(outDir, 'hints.json')
  if (!fs.existsSync(p)) throw new Error('hints.json absent')
  let data
  try { data = JSON.parse(fs.readFileSync(p, 'utf8')) } catch { throw new Error('hints.json illisible') }
  const hints = Array.isArray(data?.hints) ? data.hints.map((h) => String(h).trim()) : []
  if (hints.length !== 3 || hints.some((h) => h.length < 20)) throw new Error('il faut exactement 3 indices non vides')
  return hints
}

/** Reads out/solution.md or out/solution-1.md, -2.md... in order. */
export function readSolution(/** @type {string} */ outDir) {
  const single = path.join(outDir, 'solution.md')
  const parts = fs.existsSync(outDir)
    ? fs.readdirSync(outDir).filter((f) => /^solution-\d+\.md$/.test(f)).sort((a, b) => Number(a.match(/\d+/)?.[0]) - Number(b.match(/\d+/)?.[0]))
    : []
  const text = [...(fs.existsSync(single) ? [single] : []), ...parts.map((f) => path.join(outDir, f))]
    .map((f) => fs.readFileSync(f, 'utf8').trim()).join('\n\n').trim()
  if (text.length < 100) throw new Error('corrigé absent ou trop court')
  return text
}

/**
 * @param {any} db
 * @param {any} job
 * @param {{ model: string, timeoutMinutes: number }} cfg
 * @param {(m: string) => void} say
 */
export async function handleHint(db, job, cfg, say) {
  const existing = ok(await db.from('hints').select('level').eq('exercise_id', Number(job.payload.exercise_id)), 'indices')
  if (existing.length >= 3) return { kind: 'hint', exercise_id: Number(job.payload.exercise_id), skipped: 'déjà disponibles' }
  const { ex, work, vars, figuresNote } = await prepare(db, job)
  try {
    // A validated solution, if any, helps Claude give hints that lead the right way.
    const sol = ok(await db.from('solutions').select('solution_latex').eq('exercise_id', ex.id).eq('visibility', 'shared')
      .eq('status', 'validated').limit(1), 'corrigé')
    let solutionLine = '- Corrigé de référence : aucun.'
    if (sol.length) {
      fs.writeFileSync(path.join(work, 'corrige.md'), sol[0].solution_latex)
      solutionLine = '- Corrigé de référence : fichier `corrige.md` (pour toi seulement : ne le recopie pas, sers-t\'en pour orienter les indices).'
    }
    say(`hints for exercise ${ex.id}`)
    const prompt = fill(fs.readFileSync(path.join(PROMPTS, 'hints.md'), 'utf8'), { ...vars, solution_line: solutionLine }) + figuresNote
    const run = await runClaude({ cwd: work, prompt, model: cfg.model, timeoutMs: cfg.timeoutMinutes * 60_000 })
    const hints = readHints(path.join(work, 'out'))
    ok(await db.from('hints').upsert(hints.map((h, i) => ({ exercise_id: ex.id, level: i + 1, hint_latex: h, source: 'claude' })),
      { onConflict: 'exercise_id,level' }), 'enregistrement des indices')
    return { kind: 'hint', exercise_id: ex.id, hints: 3, ...usageOf(run, cfg.model) }
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

/**
 * @param {any} db
 * @param {any} job
 * @param {{ model: string, timeoutMinutes: number }} cfg
 * @param {(m: string) => void} say
 */
export async function handleSolution(db, job, cfg, say) {
  const exId = Number(job.payload.exercise_id)
  const existing = ok(await db.from('solutions').select('id').eq('exercise_id', exId).eq('visibility', 'shared')
    .or('status.eq.validated,source.eq.claude').limit(1), 'corrigés')
  if (existing.length) return { kind: 'solution', exercise_id: exId, skipped: 'un corrigé existe déjà', solution_id: existing[0].id }
  const { ex, work, vars, figuresNote } = await prepare(db, job)
  try {
    say(`solution for exercise ${ex.id}`)
    const prompt = fill(fs.readFileSync(path.join(PROMPTS, 'solution.md'), 'utf8'), vars) + figuresNote
    const run = await runClaude({ cwd: work, prompt, model: cfg.model, timeoutMs: cfg.timeoutMinutes * 60_000 })
    const text = readSolution(path.join(work, 'out'))
    const row = ok(await db.from('solutions').insert({
      exercise_id: ex.id, solution_latex: text, source: 'claude', author: `Claude (${cfg.model})`,
      visibility: 'shared', status: 'draft', requested_by: job.created_by,
    }).select('id').single(), 'enregistrement du corrigé')
    return { kind: 'solution', exercise_id: ex.id, solution_id: row.id, checks: (text.match(/<!--\s*à vérifier\s*-->/g) || []).length, ...usageOf(run, cfg.model) }
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}
