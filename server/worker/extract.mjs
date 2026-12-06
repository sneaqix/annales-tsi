// @ts-check
// "extract" jobs: turn an exam paper (payload.exam_id) or an imported solution document
// (payload.document_id) into draft exercises / draft solutions.
// The PDF text layer is extracted locally (pdf.mjs); Claude only rebuilds the LaTeX,
// splits and tags. Results always arrive as drafts for the admin to validate.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runClaude } from './claude.mjs'
import { preparePdf, renderPages } from './pdf.mjs'

const PROMPTS = new URL('./prompts/', import.meta.url).pathname
const ROOT = path.resolve(process.env.FILES_ROOT || '/srv/annales')

/** Fills {{name}} placeholders. */
export function fill(/** @type {string} */ template, /** @type {Record<string, string | number>} */ vars) {
  return template.replace(/\{\{(\w+)\}\}/g, (_, k) => {
    if (!(k in vars)) throw new Error(`prompt variable missing: ${k}`)
    return String(vars[k])
  })
}

function imagesLine(/** @type {Array<{ page: number, image: string | null, reason: string | null }>} */ report) {
  const imgs = report.filter((r) => r.image)
  if (!imgs.length) return 'aucune (tout est en texte).'
  return 'seulement pour ces pages, où la couche texte manque ou est abîmée : '
    + imgs.map((r) => `\`${r.image}\` (${r.reason})`).join(', ') + '.'
}

class OutputError extends Error {}

/**
 * Checks Claude's out/meta.json for an exam extraction and loads the statements.
 * @param {any} meta
 * @param {string} outDir
 * @param {{ chapterIds: Set<number>, pages: number, split: boolean }} ctx
 */
export function readExamOutput(meta, outDir, ctx) {
  if (!meta || !Array.isArray(meta.exercises) || !meta.exercises.length) throw new OutputError('meta.json : aucun exercice')
  const seen = new Set()
  const exercises = meta.exercises.map((/** @type {any} */ e, /** @type {number} */ i) => {
    const where = `exercice n°${i + 1}`
    const number = Number(e.number)
    const min = ctx.split ? 1 : 0
    if (!Number.isInteger(number) || number < min || number > 99) throw new OutputError(`${where} : numéro invalide (${e.number})`)
    if (seen.has(number)) throw new OutputError(`${where} : numéro ${number} en double`)
    seen.add(number)
    const file = String(e.file || '')
    if (!/^[\w.-]+\.md$/.test(file)) throw new OutputError(`${where} : nom de fichier invalide`)
    const full = path.join(outDir, file)
    if (!fs.existsSync(full)) throw new OutputError(`${where} : fichier ${file} absent`)
    const statement = fs.readFileSync(full, 'utf8').trim()
    if (statement.length < 40) throw new OutputError(`${where} : énoncé vide ou trop court`)
    const chapter = e.chapter_id === null || e.chapter_id === undefined ? null : Number(e.chapter_id)
    const chapterId = chapter !== null && ctx.chapterIds.has(chapter) ? chapter : null
    const difficulty = Number(e.difficulty)
    const ps = Number(e.page_start)
    const pe = Number(e.page_end)
    const pagesOk = Number.isInteger(ps) && Number.isInteger(pe) && ps >= 1 && pe >= ps && pe <= ctx.pages
    return {
      number,
      title: String(e.title || '').trim().slice(0, 200) || null,
      statement_latex: statement,
      page_range: pagesOk ? (ps === pe ? String(ps) : `${ps}-${pe}`) : null,
      chapter_id: chapterId,
      notions: Array.isArray(e.notions)
        ? [...new Set(e.notions.map((/** @type {any} */ n) => String(n).trim().toLowerCase()).filter((/** @type {string} */ n) => n && n.length <= 60))].slice(0, 8)
        : [],
      difficulty: Number.isInteger(difficulty) && difficulty >= 1 && difficulty <= 5 ? difficulty : null,
      unknownChapter: chapter !== null && chapterId === null,
    }
  })
  return { exercises: exercises.sort((a, b) => a.number - b.number), notes: String(meta.notes || '').slice(0, 4000) }
}

/** Checks Claude's out/meta.json for a solution extraction. */
export function readSolutionOutput(/** @type {any} */ meta, /** @type {string} */ outDir, /** @type {Set<number>} */ numbers) {
  if (!meta || !Array.isArray(meta.solutions) || !meta.solutions.length) throw new OutputError('meta.json : aucun corrigé rattaché')
  const seen = new Set()
  const solutions = meta.solutions.map((/** @type {any} */ s) => {
    const n = Number(s.exercise_number)
    if (!numbers.has(n)) throw new OutputError(`corrigé rattaché à un exercice inconnu (${s.exercise_number})`)
    if (seen.has(n)) throw new OutputError(`deux corrigés pour l'exercice ${n}`)
    seen.add(n)
    const file = String(s.file || '')
    if (!/^[\w.-]+\.md$/.test(file) || !fs.existsSync(path.join(outDir, file))) throw new OutputError(`exercice ${n} : fichier ${file} absent`)
    const text = fs.readFileSync(path.join(outDir, file), 'utf8').trim()
    if (text.length < 20) throw new OutputError(`exercice ${n} : corrigé vide`)
    return { number: n, solution_latex: text }
  })
  return { solutions, notes: String(meta.notes || '').slice(0, 4000) }
}

function readMeta(/** @type {string} */ outDir) {
  const p = path.join(outDir, 'meta.json')
  if (!fs.existsSync(p)) throw new OutputError('meta.json absent : Claude n’a pas terminé')
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'))
  } catch {
    throw new OutputError('meta.json illisible')
  }
}

/** Throws on a Supabase error. */
function ok(/** @type {{ data: any, error: any }} */ r, /** @type {string} */ what) {
  if (r.error) throw new Error(`${what} : ${r.error.message}`)
  return r.data
}

/**
 * @param {import('@supabase/supabase-js').SupabaseClient} db
 * @param {any} job
 * @param {{ model: string, timeoutMinutes: number, pdf: any }} cfg
 * @param {(msg: string) => void} say
 */
export async function handleExtract(db, job, cfg, say) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), `annales-job-${job.id}-`))
  try {
    if (job.payload?.exam_id) return await extractExam(db, job, cfg, say, work)
    if (job.payload?.document_id) return await extractSolution(db, job, cfg, say, work)
    throw new Error('tâche extract sans exam_id ni document_id')
  } catch (e) {
    // Keep the last failed working folder for diagnosis.
    const keep = path.join(os.homedir(), '.cache/annales-worker/failed', String(job.id))
    fs.rmSync(keep, { recursive: true, force: true })
    fs.mkdirSync(path.dirname(keep), { recursive: true })
    fs.cpSync(work, keep, { recursive: true })
    throw e
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

async function examContext(/** @type {import('@supabase/supabase-js').SupabaseClient} */ db, /** @type {number} */ examId) {
  const exam = ok(await db.from('exams').select('*, banks(name), subjects(label)').eq('id', examId).single(), 'épreuve')
  return { exam, bankName: exam.banks?.name ?? exam.bank_code, subjectLabel: exam.subjects?.label ?? exam.subject_code }
}

async function extractExam(/** @type {any} */ db, /** @type {any} */ job, /** @type {any} */ cfg, /** @type {(m: string) => void} */ say, /** @type {string} */ work) {
  const { exam, bankName, subjectLabel } = await examContext(db, Number(job.payload.exam_id))
  if (!exam.local_pdf_path) throw new Error('pas de PDF de sujet pour cette épreuve')
  const validated = ok(await db.from('exercises').select('id').eq('exam_id', exam.id).eq('status', 'validated'), 'exercices')
  if (validated.length) throw new Error(`${validated.length} exercice(s) déjà validé(s) : rien n’est remplacé`)
  const chapters = ok(await db.from('chapters').select('id, year, theme, title').eq('subject_code', exam.subject_code).order('year').order('position'), 'chapitres')

  const pdf = path.join(ROOT, exam.local_pdf_path)
  const { pages, report } = await preparePdf(pdf, work, cfg.pdf)
  const images = report.filter((r) => r.image).length
  say(`exam ${exam.id} (${bankName} ${exam.year} ${exam.epreuve_key}): ${pages} pages, ${images} image(s)`)

  const chapterList = chapters.length
    ? chapters.map((/** @type {any} */ c) => `- ${c.id} : ${c.year === 1 ? '1re' : '2e'} année${c.theme ? ` · ${c.theme}` : ''} · ${c.title}`).join('\n')
    : '(aucun chapitre pour cette matière : mets chapter_id à null)'
  const makePrompt = () => fill(fs.readFileSync(path.join(PROMPTS, 'extract-exam.md'), 'utf8'), {
    bank_name: bankName,
    year: exam.year,
    epreuve_label: exam.epreuve_label,
    subject_label: subjectLabel,
    pages,
    last_page: String(pages).padStart(Math.max(2, String(pages).length), '0'),
    images: imagesLine(report),
    split_rule: exam.split
      ? 'découpe le sujet en exercices (voir plus bas).'
      : 'ne découpe pas : tout le sujet forme un seul exercice, numéro 0.',
    number_rule: exam.split ? '' : ' (ici un seul exercice, numéro 0)',
    chapters: chapterList,
  })
  const outDir = path.join(work, 'out')
  const runs = [await runClaude({ cwd: work, prompt: makePrompt(), model: cfg.model, timeoutMs: cfg.timeoutMinutes * 60_000 })]
  let meta = readMeta(outDir)

  // Second pass, once: images of the pages Claude could not read from the text layer.
  const asked = Array.isArray(meta.unreadable_pages) ? meta.unreadable_pages.map(Number) : []
  const missing = [...new Set(asked)].filter((p) => Number.isInteger(p) && p >= 1 && p <= pages && !report[p - 1].image).slice(0, 20)
  if (missing.length) {
    say(`second pass with images of pages ${missing.join(', ')}`)
    const files = await renderPages(pdf, work, missing, pages, cfg.pdf.imageDpi)
    missing.forEach((p, i) => { report[p - 1].image = files[i]; report[p - 1].reason = 'texte inutilisable signalé à la première lecture' })
    fs.rmSync(outDir, { recursive: true, force: true })
    runs.push(await runClaude({ cwd: work, prompt: makePrompt(), model: cfg.model, timeoutMs: cfg.timeoutMinutes * 60_000 }))
    meta = readMeta(outDir)
  }
  const run = {
    costUsd: runs.reduce((a, r) => a + (r.costUsd ?? 0), 0),
    durationMs: runs.reduce((a, r) => a + r.durationMs, 0),
    turns: runs.reduce((a, r) => a + r.turns, 0),
    usage: Object.fromEntries(['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens']
      .map((k) => [k, runs.reduce((a, r) => a + (Number(/** @type {any} */ (r.usage)[k]) || 0), 0)])),
  }
  const stillUnreadable = Array.isArray(meta.unreadable_pages) ? meta.unreadable_pages.filter((/** @type {number} */ p) => !report[p - 1]?.image) : []
  const out = readExamOutput(meta, outDir, {
    chapterIds: new Set(chapters.map((/** @type {any} */ c) => c.id)), pages, split: exam.split,
  })

  // Replace previous drafts of this exam (validated exercises were checked above).
  ok(await db.from('exercises').delete().eq('exam_id', exam.id).eq('status', 'draft'), 'suppression des brouillons')
  const rows = out.exercises.map((e) => ({
    exam_id: exam.id, number: e.number, title: e.title, statement_latex: e.statement_latex, page_range: e.page_range,
    subject_code: exam.subject_code, chapter_id: e.chapter_id, notions: e.notions, difficulty: e.difficulty, status: 'draft',
  }))
  ok(await db.from('exercises').insert(rows), 'insertion des exercices')
  const unknown = out.exercises.filter((e) => e.unknownChapter).map((e) => e.number)
  return {
    kind: 'exam', exam_id: exam.id, exercises: rows.length, titles: rows.map((r) => r.title),
    notes: out.notes + (unknown.length ? `\nChapitre inconnu ignoré pour l'exercice ${unknown.join(', ')}.` : ''),
    pages, images: report.filter((r) => r.image).length, passes: runs.length, unreadable_pages: stillUnreadable,
    model: cfg.model, cost_usd: run.costUsd, duration_ms: run.durationMs, turns: run.turns,
    tokens: { input: run.usage.input_tokens, cache_read: run.usage.cache_read_input_tokens, cache_write: run.usage.cache_creation_input_tokens, output: run.usage.output_tokens },
  }
}

async function extractSolution(/** @type {any} */ db, /** @type {any} */ job, /** @type {any} */ cfg, /** @type {(m: string) => void} */ say, /** @type {string} */ work) {
  const doc = ok(await db.from('documents').select('*').eq('id', Number(job.payload.document_id)).single(), 'document')
  if (doc.kind !== 'solution') throw new Error('ce document n’est pas un corrigé')
  if (!doc.exam_id) throw new Error('corrigé sans épreuve')
  const { exam, bankName, subjectLabel } = await examContext(db, doc.exam_id)
  const exercises = ok(await db.from('exercises').select('id, number, title, page_range, statement_latex').eq('exam_id', exam.id).order('number'), 'exercices')
  if (!exercises.length) throw new Error('le sujet n’est pas encore découpé : extrais d’abord le sujet')

  const { pages, report } = await preparePdf(path.join(ROOT, doc.local_path), work, cfg.pdf)
  say(`document ${doc.id} for exam ${exam.id}: ${pages} pages, ${report.filter((r) => r.image).length} image(s)`)
  const source = [doc.source, doc.author, doc.source_url].filter(Boolean).join(', ')
  const prompt = fill(fs.readFileSync(path.join(PROMPTS, 'extract-solution.md'), 'utf8'), {
    bank_name: bankName, year: exam.year, epreuve_label: exam.epreuve_label, subject_label: subjectLabel,
    pages, last_page: String(pages).padStart(Math.max(2, String(pages).length), '0'), images: imagesLine(report), source,
    exercises: exercises.map((/** @type {any} */ e) => {
      const start = e.statement_latex.replace(/\s+/g, ' ').slice(0, 300)
      return `- Exercice ${e.number} : ${e.title ?? '(sans titre)'}${e.page_range ? ` (pages ${e.page_range} du sujet)` : ''}\n  Début : ${start}…`
    }).join('\n'),
  })
  const run = await runClaude({ cwd: work, prompt, model: cfg.model, timeoutMs: cfg.timeoutMinutes * 60_000 })
  const out = readSolutionOutput(readMeta(path.join(work, 'out')), path.join(work, 'out'), new Set(exercises.map((/** @type {any} */ e) => e.number)))

  // Replace previous drafts coming from this document.
  ok(await db.from('solutions').delete().eq('document_id', doc.id).eq('status', 'draft'), 'suppression des brouillons')
  const byNumber = new Map(exercises.map((/** @type {any} */ e) => [e.number, e.id]))
  const rows = out.solutions.map((s) => ({
    exercise_id: byNumber.get(s.number), solution_latex: s.solution_latex, source: doc.source, author: doc.author,
    source_url: doc.source_url, visibility: doc.visibility, owner_id: doc.owner_id, status: 'draft', document_id: doc.id,
  }))
  ok(await db.from('solutions').insert(rows), 'insertion des corrigés')
  return {
    kind: 'solution', document_id: doc.id, exam_id: exam.id, solutions: rows.length, notes: out.notes, pages,
    model: cfg.model, cost_usd: run.costUsd, duration_ms: run.durationMs, turns: run.turns,
    tokens: { input: run.usage.input_tokens, cache_read: run.usage.cache_read_input_tokens, cache_write: run.usage.cache_creation_input_tokens, output: run.usage.output_tokens },
  }
}
