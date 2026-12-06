// @ts-check
// Local PDF preparation, done on the CPU before calling Claude (no GPU, no OCR):
//   - the text layer of each page with pdftotext -layout  -> page-NN.txt
//   - an image only for pages that need one                -> page-NN.png
//       * no text layer (scanned page) but not blank
//       * text with broken glyphs (U+FFFD, private-use characters): formulas unreadable
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** @param {string} pdf */
export async function pageCount(pdf) {
  const { stdout } = await run('pdfinfo', [pdf])
  const m = /^Pages:\s+(\d+)/m.exec(stdout)
  if (!m) throw new Error('pdfinfo: nombre de pages introuvable')
  return Number(m[1])
}

/** Share of dark pixels on a tiny grayscale render: ~0 for a blank page. */
async function inkRatio(/** @type {string} */ pdf, /** @type {number} */ page) {
  const { stdout } = await run('pdftoppm', ['-f', String(page), '-l', String(page), '-r', '20', '-gray', pdf], { encoding: 'buffer', maxBuffer: 8 << 20 })
  // PGM (P5): header "P5\n<w> <h>\n<max>\n" then one byte per pixel.
  const header = /^P5\s+(\d+)\s+(\d+)\s+(\d+)\s/.exec(stdout.subarray(0, 50).toString('latin1'))
  if (!header) return 1
  const pixels = stdout.subarray(header[0].length)
  let dark = 0
  for (const v of pixels) if (v < 200) dark++
  return dark / Math.max(1, pixels.length)
}

/**
 * Counts characters that show a broken text layer: U+FFFD, private-use code points, and
 * letters from scripts that never appear in a French exam paper (Hebrew, Arabic, Syriac,
 * Indic scripts, Sinhala...): math fonts embedded without a Unicode map come out as those.
 * Harmless private-use glyphs are ignored: pieces of big brackets and braces from the
 * Symbol font (U+F8E5-U+F8FF, rebuilt from context) and the Symbol bullet (U+F0B7).
 */
export function garbledCount(/** @type {string} */ text) {
  let n = 0
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0
    if (c === 0xfffd) n++
    else if ((c >= 0x0590 && c <= 0x0dff) || (c >= 0xfb1d && c <= 0xfdff) || (c >= 0xfe70 && c <= 0xfeff)) n++
    else if (c >= 0xe000 && c <= 0xf8ff && !(c >= 0xf8e5 && c <= 0xf8ff) && c !== 0xf0b7) n++
  }
  return n
}

/**
 * Writes page-NN.txt (and page-NN.png when needed) into `dir`.
 * @param {string} pdf
 * @param {string} dir
 * @param {{ lowTextChars: number, garbledCharsPerPage: number, imageDpi: number }} opts
 */
export async function preparePdf(pdf, dir, opts) {
  fs.mkdirSync(dir, { recursive: true })
  const pages = await pageCount(pdf)
  const width = String(pages).length < 2 ? 2 : String(pages).length
  /** @type {Array<{ page: number, file: string, chars: number, image: string | null, reason: string | null }>} */
  const report = []
  for (let p = 1; p <= pages; p++) {
    const nn = String(p).padStart(width, '0')
    const { stdout: text } = await run('pdftotext', ['-layout', '-enc', 'UTF-8', '-f', String(p), '-l', String(p), pdf, '-'], { maxBuffer: 16 << 20 })
    const file = `page-${nn}.txt`
    fs.writeFileSync(path.join(dir, file), text)
    const chars = text.replace(/\s/g, '').length
    let reason = null
    if (chars < opts.lowTextChars) {
      if ((await inkRatio(pdf, p)) > 0.01) reason = 'page sans texte (scannée ?)'
    } else if (garbledCount(text) >= opts.garbledCharsPerPage) {
      reason = 'caractères illisibles dans la couche texte'
    }
    let image = null
    if (reason) {
      const base = path.join(dir, `page-${nn}`)
      await run('pdftoppm', ['-f', String(p), '-l', String(p), '-r', String(opts.imageDpi), '-png', '-singlefile', pdf, base])
      image = `page-${nn}.png`
    }
    report.push({ page: p, file, chars, image, reason })
  }
  return { pages, report }
}

/** Renders the given pages as page-NN.png (second pass, pages Claude could not read). */
export async function renderPages(/** @type {string} */ pdf, /** @type {string} */ dir, /** @type {number[]} */ pages, /** @type {number} */ total, /** @type {number} */ dpi) {
  const width = Math.max(2, String(total).length)
  const files = []
  for (const p of pages) {
    const nn = String(p).padStart(width, '0')
    await run('pdftoppm', ['-f', String(p), '-l', String(p), '-r', String(dpi), '-png', '-singlefile', pdf, path.join(dir, `page-${nn}`)])
    files.push(`page-${nn}.png`)
  }
  return files
}
