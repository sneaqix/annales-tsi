// @ts-check
// "extract" jobs: turn an exam paper (payload.exam_id) or an imported solution document
// (payload.document_id) into draft exercises / draft solutions.
// The PDF text layer is extracted locally (pdf.mjs); Claude only rebuilds the LaTeX,
// splits and tags. Results always arrive as drafts for the admin to validate.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runClaude } from './claude.mjs'
import { cropFigures, figureMarkdown, figuresList, findPlaceholders, linkFigures, readFigureMatches, storedPaths } from './figures.mjs'
import { pageCount, preparePdf, renderPages } from './pdf.mjs'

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

const NO_FIGURE_RULE = `Aucune figure n'a été découpée dans ce sujet. Tu ne vois pas les figures (sauf sur une image de page fournie) : mets une ligne à leur place exacte avec leur légende telle qu'elle apparaît dans le texte, sans rien inventer :
\`> **[Figure 3, page 7]** Circuit étudié\`
Si une image de la page est fournie, tu peux ajouter une phrase de description utile pour comprendre l'énoncé.
Document réponse à compléter : signale-le de la même manière (\`> **[Document réponse, page 12]** …\`).`

/** The figures section of the extraction prompt. */
export function figureRule(/** @type {import('./figures.mjs').Figure[]} */ figures) {
  if (!figures.length) return NO_FIGURE_RULE
  return `Le worker a découpé automatiquement les dessins du PDF en images (dans le dossier courant) :

${figuresList(figures)}

Ouvre chacune avec l'outil Read pour voir ce qu'elle montre. À la place exacte de chaque figure dans l'énoncé, mets son image sur une ligne à part, avec la légende du sujet :
\`![Figure 3 : Circuit étudié](fig-p07-1.png)\`

- Reprends la légende du sujet telle quelle (souvent le texte « en dessous » ou « au-dessus » de l'image dans la liste), sans rien inventer. S'il n'y en a pas, quelques mots neutres (« Schéma du montage »).
- Une figure coupée en plusieurs images (sous-figures a, b…, ou morceaux) : mets toutes ses images à la suite, chacune sur sa ligne, dans l'ordre de lecture.
- Une image qui n'est pas une figure (tableau, formule ou texte encadré, logo, en-tête, morceau de formule) : ne l'utilise pas. Les tableaux restent des tableaux Markdown, le texte reste du texte.
- N'utilise chaque image qu'une fois, dans l'exercice où se trouve la figure. Si des données communes avec une figure sont recopiées dans plusieurs exercices, mets l'image dans le premier et la ligne de remplacement ci-dessous dans les autres.
- Ne décris pas en texte ce que l'image montre déjà.
- Une figure du sujet sans image dans la liste (oubliée par le découpage) : mets une ligne à sa place avec sa légende, sans rien inventer : \`> **[Figure 3, page 7]** Circuit étudié\`.
- Document réponse à compléter : son image s'il y en a une, sinon \`> **[Document réponse, page 12]** …\`.`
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

// Figures go to the public Storage bucket `figures`, as exam-<exam id>/<content hash>.png:
// the papers are public documents, and a public bucket lets the site show them as plain images.
const BUCKET = 'figures'
let bucketReady = false

async function ensureBucket(/** @type {any} */ db) {
  if (bucketReady) return
  const { data } = await db.storage.getBucket(BUCKET)
  if (!data) {
    const { error } = await db.storage.createBucket(BUCKET, { public: true, fileSizeLimit: '5MB', allowedMimeTypes: ['image/png'] })
    if (error && !/already exists|duplicate/i.test(error.message)) throw new Error(`création du stockage des figures : ${error.message}`)
  }
  bucketReady = true
}

/** Uploads a crop of the working folder; returns its path in the bucket. */
function figureUploader(/** @type {any} */ db, /** @type {number} */ examId, /** @type {string} */ dir, /** @type {Set<string>} */ known) {
  /** @type {Map<string, string>} */
  const done = new Map()
  return async (/** @type {string} */ file) => {
    if (!known.has(file)) return null
    const cached = done.get(file)
    if (cached) return cached
    await ensureBucket(db)
    const buf = fs.readFileSync(path.join(dir, file))
    const key = `exam-${examId}/${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 20)}.png`
    const { error } = await db.storage.from(BUCKET).upload(key, buf, { contentType: 'image/png', upsert: true, cacheControl: '31536000' })
    if (error) throw new Error(`envoi de la figure ${file} : ${error.message}`)
    done.set(file, key)
    return key
  }
}

/** Removes the stored figures of an exam that no exercise uses any more. Never fails the job. */
async function cleanupFigures(/** @type {any} */ db, /** @type {number} */ examId, /** @type {(m: string) => void} */ say) {
  try {
    const { data: rows, error } = await db.from('exercises').select('statement_latex').eq('exam_id', examId)
    if (error) throw new Error(error.message)
    const keep = storedPaths(rows.map((/** @type {any} */ r) => r.statement_latex))
    const { data: files, error: e2 } = await db.storage.from(BUCKET).list(`exam-${examId}`, { limit: 1000 })
    if (e2) throw new Error(e2.message)
    const stale = (files ?? []).map((/** @type {any} */ f) => `exam-${examId}/${f.name}`).filter((/** @type {string} */ k) => !keep.has(k))
    if (stale.length) await db.storage.from(BUCKET).remove(stale)
  } catch (e) {
    say(`figure cleanup skipped: ${/** @type {Error} */ (e).message}`)
  }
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
    if (job.payload?.exam_id && job.payload?.figures_only) return await addFigures(db, job, cfg, say, work)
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
  const figures = cfg.figures?.enabled === false ? []
    : await cropFigures(pdf, work, report.filter((r) => r.reason !== 'page sans texte (scannée ?)').map((r) => r.page), pages, cfg.figures)
  say(`exam ${exam.id} (${bankName} ${exam.year} ${exam.epreuve_key}): ${pages} pages, ${images} image(s), ${figures.length} figure crop(s)`)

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
    figure_rule: figureRule(figures),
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

  // Upload the crops Claude placed and point the Markdown to them.
  const upload = figureUploader(db, exam.id, work, new Set(figures.map((f) => f.file)))
  let placed = 0
  for (const e of out.exercises) {
    const linked = await linkFigures(e.statement_latex, upload)
    e.statement_latex = linked.markdown
    placed += linked.used.length
  }

  // Replace previous drafts of this exam (validated exercises were checked above).
  ok(await db.from('exercises').delete().eq('exam_id', exam.id).eq('status', 'draft'), 'suppression des brouillons')
  const rows = out.exercises.map((e) => ({
    exam_id: exam.id, number: e.number, title: e.title, statement_latex: e.statement_latex, page_range: e.page_range,
    subject_code: exam.subject_code, chapter_id: e.chapter_id, notions: e.notions, difficulty: e.difficulty, status: 'draft',
  }))
  ok(await db.from('exercises').insert(rows), 'insertion des exercices')
  await cleanupFigures(db, exam.id, say)
  const unknown = out.exercises.filter((e) => e.unknownChapter).map((e) => e.number)
  return {
    kind: 'exam', exam_id: exam.id, exercises: rows.length, titles: rows.map((r) => r.title),
    notes: out.notes + (unknown.length ? `\nChapitre inconnu ignoré pour l'exercice ${unknown.join(', ')}.` : ''),
    pages, images: report.filter((r) => r.image).length, figures: placed, figure_crops: figures.length, passes: runs.length, unreadable_pages: stillUnreadable,
    model: cfg.model, cost_usd: run.costUsd, duration_ms: run.durationMs, turns: run.turns,
    tokens: { input: run.usage.input_tokens, cache_read: run.usage.cache_read_input_tokens, cache_write: run.usage.cache_creation_input_tokens, output: run.usage.output_tokens },
  }
}

/**
 * "figures_only" extraction: for an exam extracted before figures existed, puts the cropped figures
 * in place of the placeholder lines (`> **[Figure 3, page 7]** …`) of its exercises, drafts and
 * validated ones alike. Claude only says which crop goes where; nothing else of the text changes.
 */
async function addFigures(/** @type {any} */ db, /** @type {any} */ job, /** @type {any} */ cfg, /** @type {(m: string) => void} */ say, /** @type {string} */ work) {
  const { exam, bankName, subjectLabel } = await examContext(db, Number(job.payload.exam_id))
  if (!exam.local_pdf_path) throw new Error('pas de PDF de sujet pour cette épreuve')
  const exercises = ok(await db.from('exercises').select('id, number, statement_latex').eq('exam_id', exam.id).order('number'), 'exercices')
  const placeholders = findPlaceholders(exercises)
  const base = { kind: 'figures', exam_id: exam.id, placeholders: placeholders.length }
  if (!placeholders.length) return { ...base, figures: 0, exercises: 0, notes: 'Aucune ligne de figure à remplacer.' }

  const pdf = path.join(ROOT, exam.local_pdf_path)
  const pages = await pageCount(pdf)
  const wanted = new Set()
  for (const p of placeholders) {
    if (!p.page) { for (let i = 1; i <= pages; i++) wanted.add(i); break }
    for (const q of [p.page - 1, p.page, p.page + 1]) if (q >= 1 && q <= pages) wanted.add(q)
  }
  const figures = cfg.figures?.enabled === false ? [] : await cropFigures(pdf, work, [...wanted].sort((a, b) => a - b), pages, cfg.figures)
  say(`exam ${exam.id}: ${placeholders.length} placeholder(s), ${figures.length} figure crop(s)`)
  if (!figures.length) return { ...base, figures: 0, exercises: 0, figure_crops: 0, notes: 'Aucun dessin trouvé dans le PDF sur les pages concernées.' }

  const prompt = fill(fs.readFileSync(path.join(PROMPTS, 'figures.md'), 'utf8'), {
    bank_name: bankName, year: exam.year, epreuve_label: exam.epreuve_label, subject_label: subjectLabel,
    placeholders: placeholders.map((p) => `- **${p.id}** (exercice ${p.number}) : \`${p.line.trim()}\`\n  avant : ${p.before.trim().slice(0, 200) || '(début)'}\n  après : ${p.after.trim().slice(0, 200) || '(fin)'}`).join('\n'),
    figures: figuresList(figures),
  })
  const run = await runClaude({ cwd: work, prompt, model: cfg.model, timeoutMs: cfg.timeoutMinutes * 60_000 })
  const p = path.join(work, 'out', 'figures.json')
  if (!fs.existsSync(p)) throw new Error('figures.json absent : Claude n’a pas terminé')
  let data
  try { data = JSON.parse(fs.readFileSync(p, 'utf8')) } catch { throw new Error('figures.json illisible') }
  const { matches, notes } = readFigureMatches(data, new Set(placeholders.map((x) => x.id)), new Set(figures.map((f) => f.file)))

  // Read the statements again just before writing: an admin may have edited one meanwhile.
  const fresh = ok(await db.from('exercises').select('id, statement_latex').eq('exam_id', exam.id), 'exercices')
  const upload = figureUploader(db, exam.id, work, new Set(figures.map((f) => f.file)))
  let placed = 0
  let changed = 0
  for (const e of fresh) {
    let text = e.statement_latex
    for (const ph of placeholders.filter((x) => x.exercise_id === e.id && matches.has(x.id))) {
      if (!text.includes(ph.line)) continue
      const keys = []
      for (const f of /** @type {string[]} */ (matches.get(ph.id))) { const k = await upload(f); if (k) keys.push(k) }
      // Blank lines around: the image must be a paragraph of its own.
      text = text.replace(ph.line, `\n${figureMarkdown(ph, keys)}\n`)
      placed += keys.length
    }
    if (text !== e.statement_latex) {
      ok(await db.from('exercises').update({ statement_latex: text }).eq('id', e.id), 'mise à jour de l’énoncé')
      changed++
    }
  }
  await cleanupFigures(db, exam.id, say)
  return {
    ...base, figures: placed, exercises: changed, figure_crops: figures.length, notes,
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
