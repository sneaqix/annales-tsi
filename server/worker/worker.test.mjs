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
