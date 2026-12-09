// @ts-check
// bge-m3 embeddings through the local Ollama (CPU). The same model indexes the exercises and
// encodes the search queries; it is set in server/worker/config.json ("embedding").
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const CONFIG = new URL('../worker/config.json', import.meta.url)

export function embeddingConfig() {
  const c = JSON.parse(fs.readFileSync(process.env.WORKER_CONFIG || CONFIG, 'utf8')).embedding
  if (!c?.model) throw new Error('embedding.model missing in worker/config.json')
  return /** @type {{ model: string, url: string, maxStatementChars: number, maxQueryChars: number, strategy: string }} */ (c)
}

// Search queries have priority over background indexing (the CPU has only 2 cores): the
// file server touches this file for each query and the indexer backs off for a while.
const QUERY_MARK = path.join(os.homedir(), '.cache/annales/last-query')
export function markQuery() {
  fs.mkdirSync(path.dirname(QUERY_MARK), { recursive: true })
  fs.writeFileSync(QUERY_MARK, String(Date.now()))
}
export function msSinceLastQuery() {
  try { return Date.now() - fs.statSync(QUERY_MARK).mtimeMs } catch { return Infinity }
}

/** Returns one 1024-dimension vector per input text. */
export async function embed(/** @type {string[]} */ texts, timeoutMs = 600_000, /** @type {AbortSignal | undefined} */ signal = undefined) {
  const c = embeddingConfig()
  const r = await fetch(`${c.url}/api/embed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: c.model, input: texts, truncate: true }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
  })
  if (!r.ok) throw new Error(`ollama ${r.status}: ${(await r.text()).slice(0, 200)}`)
  const data = await r.json()
  const vectors = /** @type {number[][]} */ (data.embeddings)
  if (!Array.isArray(vectors) || vectors.length !== texts.length || vectors.some((v) => v.length !== 1024)) {
    throw new Error('ollama: unexpected embedding shape')
  }
  return { vectors, model: c.model }
}

/** pgvector literal accepted by PostgREST. */
export const toPgVector = (/** @type {number[]} */ v) => `[${v.map((x) => x.toFixed(7)).join(',')}]`

/**
 * Text indexed for an exercise: title, chapter and notions, then the start of the statement.
 * Chosen by measurement on real exercises (11/11 expected answers ranked first, against 9/11
 * for the mean of 500-character chunks of the whole statement and 10/11 for the best chunk).
 */
export function exerciseText(/** @type {{ title?: string | null, notions?: string[], statement_latex: string }} */ e, /** @type {string | null} */ chapter, /** @type {number} */ maxChars) {
  const head = [e.title, chapter, (e.notions ?? []).join(', ')].filter(Boolean).join('\n')
  // Figures count by their caption only.
  const statement = e.statement_latex.replace(/!\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
  return `${head}\n\n${statement.slice(0, maxChars)}`
}

/** Stored in exercises.embedding_model: changing the model or the strategy re-indexes everything. */
export const embeddingTag = () => { const c = embeddingConfig(); return `${c.model}|${c.strategy}` }
