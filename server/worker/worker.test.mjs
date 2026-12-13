// Unit tests of the worker's pure parts (no network, no Claude). Run: npm test
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fill, readExamOutput, readSolutionOutput } from './extract.mjs'
import { garbledCount } from './pdf.mjs'
import { exerciseText } from '../shared/embed.mjs'
import { windowState } from './schedule.mjs'
import { readHints, readSolution } from './train.mjs'
import { parseReset, isUsageLimit } from './claude.mjs'
import { pickRequeue } from './requeue.mjs'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-test-'))
const LONG = 'Soit $f$ la fonction définie sur $\\mathbb{R}$ par $f(x) = e^{-x^2}$. **Q 1.** Montrer que…'
fs.writeFileSync(path.join(dir, 'ex01.md'), LONG)
fs.writeFileSync(path.join(dir, 'ex02.md'), LONG)
fs.writeFileSync(path.join(dir, 'court.md'), 'trop court')
const ctx = { chapterIds: new Set([10, 11]), pages: 8, split: true }
const ex = (o) => ({ number: 1, file: 'ex01.md', title: 'T', page_start: 1, page_end: 3, chapter_id: 10, notions: ['A', 'a', 'b'], difficulty: 3, ...o })

test('valid output is loaded and cleaned', () => {
  const r = readExamOutput({ exercises: [ex({ number: 2, file: 'ex02.md', chapter_id: 99 }), ex()], notes: 'n' }, dir, ctx)
  assert.deepEqual(r.exercises.map((e) => e.number), [1, 2])
  assert.equal(r.exercises[0].page_range, '1-3')
  assert.deepEqual(r.exercises[0].notions, ['a', 'b'])
  assert.equal(r.exercises[1].chapter_id, null, 'unknown chapter dropped')
  assert.equal(r.exercises[1].unknownChapter, true)
})

test('bad outputs are refused', () => {
  assert.throws(() => readExamOutput({ exercises: [] }, dir, ctx), /aucun exercice/)
  assert.throws(() => readExamOutput({ exercises: [ex(), ex()] }, dir, ctx), /double/)
  assert.throws(() => readExamOutput({ exercises: [ex({ file: '../x.md' })] }, dir, ctx), /nom de fichier/)
  assert.throws(() => readExamOutput({ exercises: [ex({ file: 'absent.md' })] }, dir, ctx), /absent/)
  assert.throws(() => readExamOutput({ exercises: [ex({ file: 'court.md' })] }, dir, ctx), /trop court/)
  assert.throws(() => readExamOutput({ exercises: [ex({ number: 0 })] }, dir, ctx), /numéro invalide/)
})

test('invalid labels become null instead of failing', () => {
  const r = readExamOutput({ exercises: [ex({ difficulty: 9, page_start: 5, page_end: 2 })] }, dir, ctx)
  assert.equal(r.exercises[0].difficulty, null)
  assert.equal(r.exercises[0].page_range, null)
})

test('whole paper (split = false) uses number 0', () => {
  const r = readExamOutput({ exercises: [ex({ number: 0 })] }, dir, { ...ctx, split: false })
  assert.equal(r.exercises[0].number, 0)
})

test('solutions must match known exercises', () => {
  assert.equal(readSolutionOutput({ solutions: [{ exercise_number: 1, file: 'ex01.md' }] }, dir, new Set([1, 2])).solutions.length, 1)
  assert.throws(() => readSolutionOutput({ solutions: [{ exercise_number: 3, file: 'ex01.md' }] }, dir, new Set([1, 2])), /inconnu/)
})

test('prompt template needs every variable', () => {
  assert.equal(fill('a {{x}} b', { x: 1 }), 'a 1 b')
  assert.throws(() => fill('{{y}}', {}), /missing/)
})

test('garbled text detection ignores bracket pieces', () => {
  assert.equal(garbledCount(' matrice  puce'), 0)
  assert.equal(garbledCount('x � y '), 2)
})

test('night window, winter and summer time', () => {
  const w = { start_hour: 1, end_hour: 7, timezone: 'Europe/Paris' }
  assert.equal(windowState(new Date('2026-12-07T00:30:00Z'), w).inside, true)
  assert.equal(windowState(new Date('2026-12-07T06:00:00Z'), w).inside, false)
  assert.equal(windowState(new Date('2026-07-06T23:30:00Z'), w).inside, true)
})

test('indexed text: title, chapter, notions, then the start of the statement', () => {
  const t = exerciseText({ title: 'Titre', notions: ['a', 'b'], statement_latex: 'x'.repeat(2000) }, 'Chapitre', 500)
  assert.equal(t, 'Titre\nChapitre\na, b\n\n' + 'x'.repeat(500))
})

test('hints: exactly three, non-empty', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hints-'))
  fs.writeFileSync(path.join(d, 'hints.json'), JSON.stringify({ hints: ['piste '.repeat(5), 'méthode '.repeat(5), 'coup de pouce '.repeat(3)] }))
  assert.equal(readHints(d).length, 3)
  fs.writeFileSync(path.join(d, 'hints.json'), JSON.stringify({ hints: ['a', 'b'] }))
  assert.throws(() => readHints(d), /3 indices/)
})

test('solution parts are joined in numeric order', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sol-'))
  fs.writeFileSync(path.join(d, 'solution-10.md'), 'C'.repeat(60))
  fs.writeFileSync(path.join(d, 'solution-2.md'), 'B'.repeat(60))
  fs.writeFileSync(path.join(d, 'solution-1.md'), 'A'.repeat(60))
  assert.equal(readSolution(d), ['A', 'B', 'C'].map((c) => c.repeat(60)).join('\n\n'))
  assert.throws(() => readSolution(fs.mkdtempSync(path.join(os.tmpdir(), 'sol-'))), /absent/)
})

// --- Figures -------------------------------------------------------------------------------
import { execFileSync } from 'node:child_process'
import { cropFigures, figureMarkdown, findPlaceholders, linkFigures, readFigureMatches, storedPaths } from './figures.mjs'
import { figureRule } from './extract.mjs'

const hasPoppler = (() => { try { execFileSync('pdftoppm', ['-v'], { stdio: 'ignore' }); return true } catch { return false } })()

test('figures are found and cropped, formulas and header rules are not', { skip: !hasPoppler && 'poppler absent' }, async () => {
  // fixtures/figures.pdf: page 1 = header rule, a fraction, an RC circuit with labels, a table, a framed line;
  // page 2 = a graph with axis labels, then two diagrams side by side.
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'figs-'))
  const figs = await cropFigures(new URL('./fixtures/figures.pdf', import.meta.url).pathname, out, [1, 2], 2)
  const circuit = figs.find((f) => f.below.startsWith('Figure 1'))
  assert.ok(circuit, 'circuit found')
  assert.equal(circuit.page, 1)
  // Labels R, C, e(t), u(t) are inside the crop: about 305 x 131 points.
  assert.ok(circuit.box.x1 - circuit.box.x0 > 280 && circuit.box.y1 - circuit.box.y0 > 120)
  assert.ok(figs.find((f) => f.below.startsWith('Figure 2')), 'graph found')
  assert.ok(figs.find((f) => f.below.startsWith('Figure 3')) && figs.find((f) => f.below.startsWith('Figure 4')), 'side by side diagrams kept apart')
  assert.ok(figs.every((f) => f.box.y1 - f.box.y0 > 25), 'no fraction bar or header rule')
  for (const f of figs) assert.ok(fs.statSync(path.join(out, f.file)).size > 500, `${f.file} written`)
  assert.match(figureRule(figs), /fig-p01-1\.png/)
})

test('crops placed by Claude are uploaded and linked', async () => {
  const md = 'Texte.\n\n![Figure 1 : Circuit](fig-p01-1.png)\n\n![Figure 9 : inventée](fig-p09-9.png)\n'
  const r = await linkFigures(md, async (f) => (f === 'fig-p01-1.png' ? 'exam-3/abc.png' : null))
  assert.equal(r.markdown, 'Texte.\n\n![Figure 1 : Circuit](figures/exam-3/abc.png)\n\n> **[Figure]** Figure 9 : inventée\n')
  assert.deepEqual(r.used, ['fig-p01-1.png'])
  assert.deepEqual([...storedPaths([r.markdown, '![x](figures/exam-3/def.png)'])], ['exam-3/abc.png', 'exam-3/def.png'])
})

test('placeholders of old extractions are found and replaced', () => {
  const ex1 = { id: 7, number: 1, statement_latex: 'On étudie le montage.\n\n> **[Figure 3, page 7]** Circuit étudié\n\n**Q 1.** Calculer.' }
  const ex2 = { id: 8, number: 2, statement_latex: '> **[Document réponse, page 12]**\nFin.' }
  const ph = findPlaceholders([ex1, ex2])
  assert.equal(ph.length, 2)
  assert.deepEqual({ ...ph[0], line: undefined }, { id: 'P1', exercise_id: 7, number: 1, line: undefined, label: 'Figure 3', legend: 'Circuit étudié', page: 7, before: 'On étudie le montage.', after: '**Q 1.** Calculer.' })
  assert.equal(ph[1].page, 12)
  assert.equal(figureMarkdown(ph[0], ['exam-1/a.png', 'exam-1/b.png']), '![Figure 3 : Circuit étudié](figures/exam-1/a.png)\n\n![Figure 3 : Circuit étudié](figures/exam-1/b.png)')
  const m = readFigureMatches({ matches: [
    { placeholder: 'P1', images: ['fig-p07-1.png', 'nope.png'] },
    { placeholder: 'P2', images: ['fig-p07-1.png'] },   // already used
    { placeholder: 'P9', images: ['fig-p12-1.png'] },   // unknown placeholder
  ], notes: 'ok' }, new Set(['P1', 'P2']), new Set(['fig-p07-1.png', 'fig-p12-1.png']))
  assert.deepEqual([...m.matches], [['P1', ['fig-p07-1.png']]])
  assert.throws(() => readFigureMatches({}, new Set(), new Set()), /matches/)
})

test('figures do not pollute the indexed text', () => {
  assert.equal(exerciseText({ statement_latex: 'A ![Figure 1 : Circuit](figures/exam-1/a.png) B' }, null, 500), '\n\nA Figure 1 : Circuit B')
})

test('limite d’abonnement : message actuel reconnu', () => {
  const msg = "You've hit your 5-hour limit · resets 3:40am (Europe/Paris)"
  assert.ok(isUsageLimit(`claude a échoué (code 1) : ${msg}`))
  assert.ok(isUsageLimit("You've hit your weekly limit · resets Dec 16, 3pm (Europe/Paris)"))
  assert.ok(isUsageLimit('Claude usage limit reached|1765000000'))
  assert.ok(!isUsageLimit('figures.json illisible'))
})

test('limite d’abonnement : heure de reprise', () => {
  // 13/12 à 02:34 à Paris (UTC+1) → reprise le jour même à 03:40 Paris = 02:40 UTC
  const now = new Date('2026-12-13T01:34:00Z')
  assert.equal(parseReset("You've hit your 5-hour limit · resets 3:40am (Europe/Paris)", now)?.toISOString(), '2026-12-13T02:40:00.000Z')
  // 22:10 → 1am le lendemain
  assert.equal(parseReset('resets 1am (Europe/Paris)', new Date('2026-12-13T21:10:00Z'))?.toISOString(), '2026-12-14T00:00:00.000Z')
  // midi, et heure d'été (UTC+2)
  assert.equal(parseReset('resets 12pm (Europe/Paris)', new Date('2026-07-01T06:00:00Z'))?.toISOString(), '2026-07-01T10:00:00.000Z')
  // avec une date
  assert.equal(parseReset("You've hit your weekly limit · resets Dec 16, 3pm (Europe/Paris)", now)?.toISOString(), '2026-12-16T14:00:00.000Z')
  // ancien format, et rien
  assert.equal(parseReset('limit|1765000000')?.getTime(), 1765000000000)
  assert.equal(parseReset('rien à voir'), null)
})

test('jobs abandonnés sur la limite : un par sujet, jamais un sujet déjà couvert', () => {
  const ex = (id, exam) => ({ id, type: 'extract', payload: { exam_id: exam } })
  const lost = [ex(5, 1), ex(3, 1), ex(7, 2), ex(9, 3), { id: 11, type: 'hint', payload: {} }, ex(12, null)]
  const live = [{ type: 'extract', payload: { exam_id: 2 } }, { type: 'hint', payload: { exam_id: 3 } }]
  assert.deepEqual(pickRequeue(lost, live), [3, 9, 11])
})

test('résumé pour dell-dashboard : comptages seulement, fichier en chmod 600', async () => {
  const { buildDashboard, writeDashboard } = await import('./dashboard.mjs')
  const calls = []
  // Faux client Supabase : chaque filtre est enregistré, le comptage dépend du statut demandé.
  const chain = (st) => {
    const q = { _f: {}, eq(k, v) { q._f[k] = v; return q }, gte(k, v) { q._f[k + '>='] = v; return q }, order() { return q }, limit() { return Promise.resolve({ data: [{ updated_at: '2026-12-14T03:00:00Z' }] }) },
      then(res) { calls.push(q._f); return Promise.resolve({ count: { queued: 109, running: 1, done: 12, error: 0 }[q._f.status] ?? 0, error: null }).then(res) } }
    return q
  }
  const db = { from: () => ({ select: () => chain() }) }
  const d = await buildDashboard(db, { worker: { version: '7' }, window: { start_hour: 1, end_hour: 7 }, now: Date.parse('2026-12-14T08:00:00Z') })
  assert.deepEqual(d.extract, { queued: 109, running: 1, done24: 12, errors24: 0, lastDoneAt: '2026-12-14T03:00:00Z' })
  assert.ok(calls.some((f) => f['updated_at>='] === '2026-12-13T08:00:00.000Z'))
  const file = path.join(dir, 'dash', 'dashboard.json')
  writeDashboard(d, file)
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).extract.queued, 109)
})
