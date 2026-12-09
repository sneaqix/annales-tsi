// @ts-check
// Finds the figures of a PDF page (diagrams, graphs, circuits, photos) and crops them as PNG,
// with poppler only (no Python, no GPU):
//   1. render the page in gray at 72 dpi (1 pixel = 1 point) and take the dark pixels;
//   2. erase the words of the text layer (pdftotext -bbox) and the long rules (header lines):
//      what is left is drawn ink: diagrams, curves, pictures, but also fraction bars, frames, tables;
//   3. group that ink into blocks (gaps under ~12 pt are bridged), keep blocks big enough;
//   4. add the short words touching a block (labels R, C, u(t), axis graduations...);
//   5. crop each block from a 200 dpi render -> fig-pNN-K.png.
// Tables and framed text also come out as blocks: Claude, who looks at each crop, leaves them out.
// Scanned pages (no text layer) are skipped: everything would be one block.
import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** @typedef {{ x0: number, y0: number, x1: number, y1: number }} Box  (points, origin top left) */
/** @typedef {Box & { text: string }} Word */
/** @typedef {{ file: string, page: number, box: Box, above: string, below: string }} Figure */

export const FIGURE_DEFAULTS = { cropDpi: 200, minWidth: 45, minHeight: 30, maxPerPage: 8, maxTotal: 80 }

const decode = (/** @type {string} */ s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')

/** Parses `pdftotext -bbox` output for one page. */
export function parseBbox(/** @type {string} */ html) {
  const page = /<page width="([\d.]+)" height="([\d.]+)"/.exec(html)
  if (!page) throw new Error('pdftotext -bbox : page introuvable')
  /** @type {Word[]} */
  const words = []
  const re = /<word xMin="([\d.-]+)" yMin="([\d.-]+)" xMax="([\d.-]+)" yMax="([\d.-]+)">([^<]*)<\/word>/g
  for (let m; (m = re.exec(html));) words.push({ x0: +m[1], y0: +m[2], x1: +m[3], y1: +m[4], text: decode(m[5]) })
  return { width: Number(page[1]), height: Number(page[2]), words }
}

/** Parses a binary PGM (P5) image. */
export function parsePgm(/** @type {Buffer} */ buf) {
  const h = /^P5\s+(\d+)\s+(\d+)\s+(\d+)\s/.exec(buf.subarray(0, 60).toString('latin1'))
  if (!h) throw new Error('image PGM illisible')
  const w = Number(h[1])
  const hh = Number(h[2])
  return { w, h: hh, px: buf.subarray(h[0].length, h[0].length + w * hh) }
}

const overlaps = (/** @type {Box} */ a, /** @type {Box} */ b, m = 0) =>
  a.x0 - m <= b.x1 && b.x0 - m <= a.x1 && a.y0 - m <= b.y1 && b.y0 - m <= a.y1
const union = (/** @type {Box} */ a, /** @type {Box} */ b) =>
  ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) })

/** Merges boxes that overlap (with a margin) until none do. */
function mergeBoxes(/** @type {Box[]} */ boxes, /** @type {number} */ margin) {
  const out = boxes.map((b) => ({ ...b }))
  for (let changed = true; changed;) {
    changed = false
    for (let i = 0; i < out.length && !changed; i++) {
      for (let j = i + 1; j < out.length; j++) {
        if (overlaps(out[i], out[j], margin)) { out[i] = union(out[i], out[j]); out.splice(j, 1); changed = true; break }
      }
    }
  }
  return out
}

/** Text of the words just above or below a box (a caption, usually). */
function nearText(/** @type {Word[]} */ words, /** @type {Box} */ b, /** @type {'above' | 'below'} */ side) {
  const inBand = words.filter((w) => w.x1 > b.x0 - 40 && w.x0 < b.x1 + 40 && (side === 'below'
    ? w.y0 >= b.y1 - 1 && w.y0 <= b.y1 + 28
    : w.y1 <= b.y0 + 1 && w.y1 >= b.y0 - 28))
  if (!inBand.length) return ''
  // The line nearest to the box only.
  const ref = side === 'below' ? Math.min(...inBand.map((w) => w.y0)) : Math.max(...inBand.map((w) => w.y1))
  return inBand.filter((w) => side === 'below' ? w.y0 - ref < 5 : ref - w.y1 < 5)
    .sort((a, c) => a.x0 - c.x0).map((w) => w.text).join(' ').slice(0, 160)
}

const CAPTION_RE = /^(fig(ure)?\.?|document|sch[ée]ma|tableau|graphe)\b/i

/** Groups the words into pieces of line: same line, less than 8 points apart. */
export function textSegments(/** @type {Word[]} */ words) {
  const sorted = [...words].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)
  /** @type {Word[]} */
  const segs = []
  for (const wd of sorted) {
    const mid = (wd.y0 + wd.y1) / 2
    const seg = segs.find((g) => mid > g.y0 && mid < g.y1 && wd.x0 - g.x1 < 8 && wd.x0 - g.x1 > -2)
    if (seg) { Object.assign(seg, union(seg, wd)); seg.text += ` ${wd.text}` } else segs.push({ ...wd })
  }
  return segs
}

/**
 * Finds figure blocks on one page from its gray render (1 px per point) and its words.
 * Pure function, tested on its own.
 * @param {{ w: number, h: number, px: Buffer | Uint8Array }} img  gray render, `scale` pixels per point
 * @param {{ width: number, height: number, words: Word[] }} page
 * @param {{ minWidth: number, minHeight: number, maxPerPage: number }} opts
 * @returns {Array<{ box: Box, above: string, below: string }>}
 */
export function findFigureBoxes(img, page, opts) {
  const { w, h } = img
  const sx = w / page.width
  const sy = h / page.height
  const ink = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i++) ink[i] = img.px[i] < 200 ? 1 : 0
  // Erase the words.
  for (const wd of page.words) {
    const x0 = Math.max(0, Math.floor(wd.x0 * sx) - 1); const x1 = Math.min(w - 1, Math.ceil(wd.x1 * sx) + 1)
    const y0 = Math.max(0, Math.floor(wd.y0 * sy) - 1); const y1 = Math.min(h - 1, Math.ceil(wd.y1 * sy) + 1)
    for (let y = y0; y <= y1; y++) ink.fill(0, y * w + x0, y * w + x1 + 1)
  }
  // Erase long thin horizontal rules (header and footer lines, page-wide separators).
  for (let y = 0; y < h; y++) {
    let start = -1
    for (let x = 0; x <= w; x++) {
      const on = x < w && ink[y * w + x]
      if (on && start < 0) start = x
      if (!on && start >= 0) {
        if (x - start > 0.6 * w) {
          const thin = [-3, 3].every((d) => y + d < 0 || y + d >= h || !ink[(y + d) * w + start + Math.floor((x - start) / 2)])
          if (thin) ink.fill(0, y * w + start, y * w + x)
        }
        start = -1
      }
    }
  }
  // Cells of 4 points, dilated by 2 cells: ink less than ~12 points apart joins the same block.
  const C = Math.max(1, Math.round(4 * sx))
  const cw = Math.ceil(w / C)
  const ch = Math.ceil(h / C)
  const cells = new Uint8Array(cw * ch)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (ink[y * w + x]) cells[Math.floor(y / C) * cw + Math.floor(x / C)] = 1
  const D = 2
  const grown = new Uint8Array(cw * ch)
  for (let cy = 0; cy < ch; cy++) for (let cx = 0; cx < cw; cx++) {
    if (!cells[cy * cw + cx]) continue
    for (let dy = -D; dy <= D; dy++) for (let dx = -D; dx <= D; dx++) {
      const yy = cy + dy; const xx = cx + dx
      if (yy >= 0 && yy < ch && xx >= 0 && xx < cw) grown[yy * cw + xx] = 1
    }
  }
  // Connected blocks; their box is taken on the real ink cells, not the dilated ones.
  const label = new Int32Array(cw * ch).fill(-1)
  /** @type {Array<Box & { n: number }>} */
  const blocks = []
  const stack = []
  for (let s = 0; s < cw * ch; s++) {
    if (!grown[s] || label[s] >= 0) continue
    const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, n: 0 }
    label[s] = blocks.length
    stack.push(s)
    while (stack.length) {
      const i = /** @type {number} */ (stack.pop())
      const cx = i % cw; const cy = (i - cx) / cw
      if (cells[i]) {
        b.n++
        b.x0 = Math.min(b.x0, cx); b.y0 = Math.min(b.y0, cy); b.x1 = Math.max(b.x1, cx + 1); b.y1 = Math.max(b.y1, cy + 1)
      }
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = cx + dx; const yy = cy + dy
        if (xx < 0 || yy < 0 || xx >= cw || yy >= ch) continue
        const j = yy * cw + xx
        if (grown[j] && label[j] < 0) { label[j] = blocks.length; stack.push(j) }
      }
    }
    blocks.push(b)
  }
  // Back to points.
  let boxes = blocks.filter((b) => b.n > 0).map((b) => ({ x0: (b.x0 * C) / sx, y0: (b.y0 * C) / sy, x1: Math.min(w, b.x1 * C) / sx, y1: Math.min(h, b.y1 * C) / sy, n: b.n }))
  // Fraction bars, underlines, radicals: thin or small. Figures are at least minWidth x minHeight.
  boxes = boxes.filter((b) => b.x1 - b.x0 >= opts.minWidth * 0.8 && b.y1 - b.y0 >= opts.minHeight * 0.6)
  // Labels: short pieces of text near a block (R, C, u(t), « t (ms) », graduations) belong to the
  // figure; lines of the statement and captions do not.
  const labels = textSegments(page.words).filter((g) => g.x1 - g.x0 <= 90 && !CAPTION_RE.test(g.text))
  /** @type {Box[]} */
  let grownBoxes = boxes
  for (let pass = 0; pass < 2; pass++) {
    grownBoxes = grownBoxes.map((b) => {
      let out = { ...b }
      for (const g of labels) if (overlaps(b, g, 14)) out = union(out, g)
      return out
    })
    grownBoxes = mergeBoxes(grownBoxes, 6)
  }
  const found = []
  for (const b of grownBoxes) {
    const bw = b.x1 - b.x0
    const bh = b.y1 - b.y0
    if (bw < opts.minWidth || bh < opts.minHeight) continue
    if (bw > 0.95 * page.width && bh > 0.9 * page.height) continue // page frame
    // Framed text (a box around a paragraph or a formula): ink only along the frame, words inside.
    const inside = page.words.filter((wd) => wd.x0 >= b.x0 - 1 && wd.x1 <= b.x1 + 1 && wd.y0 >= b.y0 - 1 && wd.y1 <= b.y1 + 1)
    const textArea = inside.reduce((a, wd) => a + (wd.x1 - wd.x0) * (wd.y1 - wd.y0), 0)
    let drawn = 0
    for (const o of boxes) if (overlaps(o, b)) drawn += /** @type {any} */ (o).n
    const perimeterCells = (2 * (bw + bh)) / 4
    if (textArea > 0.25 * bw * bh && drawn <= 1.5 * perimeterCells) continue
    found.push({ box: b, above: nearText(page.words, b, 'above'), below: nearText(page.words, b, 'below') })
  }
  found.sort((a, c) => a.box.y0 - c.box.y0 || a.box.x0 - c.box.x0)
  return found.slice(0, opts.maxPerPage)
}

/**
 * Crops the figures of the given pages into `dir` as fig-pNN-K.png.
 * @param {string} pdf
 * @param {string} dir
 * @param {number[]} pages  1-based page numbers to look at
 * @param {number} total  number of pages of the PDF (for the file names)
 * @param {Partial<typeof FIGURE_DEFAULTS>} [options]
 * @returns {Promise<Figure[]>}
 */
export async function cropFigures(pdf, dir, pages, total, options = {}) {
  const opts = { ...FIGURE_DEFAULTS, ...options }
  const width = Math.max(2, String(total).length)
  /** @type {Figure[]} */
  const figures = []
  for (const p of pages) {
    if (figures.length >= opts.maxTotal) break
    const { stdout: html } = await run('pdftotext', ['-bbox', '-f', String(p), '-l', String(p), pdf, '-'], { maxBuffer: 32 << 20 })
    const page = parseBbox(html)
    if (page.words.length < 5) continue // scanned or blank page
    const { stdout } = await run('pdftoppm', ['-f', String(p), '-l', String(p), '-r', '72', '-gray', pdf], { encoding: 'buffer', maxBuffer: 32 << 20 })
    const found = findFigureBoxes(parsePgm(stdout), page, opts)
    const nn = String(p).padStart(width, '0')
    for (const [k, f] of found.entries()) {
      if (figures.length >= opts.maxTotal) break
      const pad = 5
      const b = { x0: Math.max(0, f.box.x0 - pad), y0: Math.max(0, f.box.y0 - pad), x1: Math.min(page.width, f.box.x1 + pad), y1: Math.min(page.height, f.box.y1 + pad) }
      const s = opts.cropDpi / 72
      const name = `fig-p${nn}-${k + 1}`
      await run('pdftoppm', ['-f', String(p), '-l', String(p), '-r', String(opts.cropDpi),
        '-x', String(Math.floor(b.x0 * s)), '-y', String(Math.floor(b.y0 * s)),
        '-W', String(Math.ceil((b.x1 - b.x0) * s)), '-H', String(Math.ceil((b.y1 - b.y0) * s)),
        '-png', '-singlefile', pdf, path.join(dir, name)])
      figures.push({ file: `${name}.png`, page: p, box: b, above: f.above, below: f.below })
    }
  }
  return figures
}

/** Lines describing the crops, for the prompts. */
export function figuresList(/** @type {Figure[]} */ figures) {
  return figures.map((f) => {
    const pos = `page ${f.page}, ${Math.round(f.box.x1 - f.box.x0)} × ${Math.round(f.box.y1 - f.box.y0)} pt, à ${Math.round(f.box.y0)} pt du haut`
    const near = [f.above && `texte juste au-dessus : « ${f.above} »`, f.below && `texte juste en dessous : « ${f.below} »`].filter(Boolean).join(' ; ')
    return `- \`${f.file}\` (${pos})${near ? ` — ${near}` : ''}`
  }).join('\n')
}

// ---------------------------------------------------------------------------------------------
// Figures in the Markdown of an exercise.
//   - Claude writes `![Figure 3 : Circuit étudié](fig-p07-1.png)` (a crop of the working folder);
//   - the worker uploads the crop and writes `![Figure 3 : Circuit étudié](figures/exam-12/<hash>.png)`,
//     a path in the public Storage bucket `figures` that the site turns into a full URL;
//   - an older extraction left a placeholder line instead: `> **[Figure 3, page 7]** Circuit étudié`.

export const LOCAL_REF_RE = /!\[([^\]\n]*)\]\(\s*(fig-p\d+-\d+\.png)\s*\)/g
export const STORED_REF_RE = /!\[[^\]\n]*\]\(\s*figures\/([\w./-]+\.png)\s*\)/g
export const PLACEHOLDER_RE = /^>[ \t]*\*\*\[([^\]\n]+)\]\*\*[ \t]*(.*)$/gm

/**
 * Replaces the crops named in `markdown` by stored paths. Unknown crops become a placeholder line.
 * @param {string} markdown
 * @param {(file: string) => Promise<string | null>} store  returns the stored path (exam-12/abc.png) or null
 */
export async function linkFigures(markdown, store) {
  const refs = [...markdown.matchAll(LOCAL_REF_RE)]
  const used = []
  let out = markdown
  for (const m of refs) {
    const stored = await store(m[2])
    const alt = m[1].replace(/[[\]]/g, '').trim()
    if (stored) used.push(m[2])
    out = out.replace(m[0], stored ? `![${alt}](figures/${stored})` : `> **[Figure]** ${alt}`)
  }
  return { markdown: out, used }
}

/** Storage paths (exam-12/abc.png) used by some Markdown texts. */
export function storedPaths(/** @type {string[]} */ texts) {
  const set = new Set()
  for (const t of texts) for (const m of t.matchAll(STORED_REF_RE)) set.add(m[1])
  return set
}

/**
 * Placeholder lines left by an extraction without figures.
 * @param {Array<{ id: number, number: number, statement_latex: string }>} exercises
 */
export function findPlaceholders(exercises) {
  const out = []
  for (const e of exercises) {
    const lines = e.statement_latex.split('\n')
    for (const [i, line] of lines.entries()) {
      const m = new RegExp(PLACEHOLDER_RE.source).exec(line)
      if (!m) continue
      const page = /page\s+(\d+)/i.exec(m[1])
      out.push({
        id: `P${out.length + 1}`, exercise_id: e.id, number: e.number, line,
        label: m[1].replace(/,?\s*pages?\s+[\d\s,-]+$/i, '').trim(), legend: m[2].trim(),
        page: page ? Number(page[1]) : null,
        before: lines.slice(0, i).reverse().find((l) => l.trim()) ?? '',
        after: lines.slice(i + 1).find((l) => l.trim()) ?? '',
      })
    }
  }
  return out
}

/**
 * Checks Claude's out/figures.json: { matches: [{ placeholder: "P1", images: ["fig-p07-1.png"] }], notes }.
 * @param {any} data
 * @param {Set<string>} placeholderIds
 * @param {Set<string>} files
 */
export function readFigureMatches(data, placeholderIds, files) {
  if (!data || !Array.isArray(data.matches)) throw new Error('figures.json : liste « matches » absente')
  const usedImages = new Set()
  const seen = new Set()
  /** @type {Map<string, string[]>} */
  const matches = new Map()
  for (const m of data.matches) {
    const id = String(m?.placeholder ?? '')
    if (!placeholderIds.has(id) || seen.has(id)) continue
    const images = (Array.isArray(m.images) ? m.images : []).map(String).filter((f) => files.has(f) && !usedImages.has(f))
    if (!images.length) continue
    seen.add(id)
    images.forEach((f) => usedImages.add(f))
    matches.set(id, images.slice(0, 4))
  }
  return { matches, notes: String(data.notes ?? '').slice(0, 4000) }
}

/** Markdown that replaces a placeholder line. */
export function figureMarkdown(/** @type {{ label: string, legend: string }} */ p, /** @type {string[]} */ storedPathsList) {
  const alt = [p.label, p.legend].filter(Boolean).join(' : ').replace(/[[\]]/g, '')
  return storedPathsList.map((s) => `![${alt}](figures/${s})`).join('\n\n')
}
