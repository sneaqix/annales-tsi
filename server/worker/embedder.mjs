// @ts-check
// Background indexing: computes missing embeddings (validated exercises first), and redoes
// those made by another model. Text changes clear the embedding in the database (trigger).
import { embed, embeddingConfig, embeddingTag, exerciseText, msSinceLastQuery, toPgVector } from '../shared/embed.mjs'
import { log } from '../shared/env.mjs'

let running = false
// The CPU has 2 cores and Ollama finishes a text once started (about 5 s here): index only
// after 10 minutes without search queries, one exercise at a time.
const QUIET_MS = 10 * 60_000

/** Embeds a few exercises; returns how many were done (0 = nothing left or Ollama down, -1 = gave way to a search). */
export async function embedSome(/** @type {import('@supabase/supabase-js').SupabaseClient} */ db, batch = 1) {
  if (running) return 0
  running = true
  try {
    const cfg = embeddingConfig()
    const { data: rows, error } = await db.from('exercises')
      .select('id, title, notions, statement_latex, status, chapters(title)')
      .or(`embedding.is.null,embedding_model.neq."${embeddingTag()}"`)
      .order('status', { ascending: false })    // 'validated' before 'draft'
      .order('id').limit(batch)
    if (error) throw new Error(error.message)
    if (!rows?.length) return 0
    if (msSinceLastQuery() < QUIET_MS) return -1
    const t0 = Date.now()
    const texts = rows.map((r) => exerciseText(r, /** @type {any} */ (r).chapters?.title ?? null, cfg.maxStatementChars))
    if (msSinceLastQuery() < QUIET_MS) { log.info('indexing paused for search queries'); return -1 }
    const { vectors } = await embed(texts)
    const model = embeddingTag()
    for (const [i, r] of rows.entries()) {
      const { error: e } = await db.from('exercises')
        .update({ embedding: toPgVector(vectors[i]), embedding_model: model, embedded_at: new Date().toISOString() })
        .eq('id', r.id)
      if (e) log.error(`embedding ${r.id}: ${e.message}`)
    }
    log.info(`embedded ${rows.length} exercise(s) in ${Math.round((Date.now() - t0) / 1000)} s: ${rows.map((r) => r.id).join(', ')}`)
    return rows.length
  } catch (e) {
    log.warn('embedding paused:', /** @type {Error} */ (e).message)
    return 0
  } finally {
    running = false
  }
}

/** Keeps indexing while there is work, then checks again every `idleMs`. */
export function startEmbedder(/** @type {import('@supabase/supabase-js').SupabaseClient} */ db, idleMs = 60_000) {
  const loop = async () => {
    const n = await embedSome(db)
    setTimeout(loop, n > 0 ? 1000 : n < 0 ? 15_000 : idleMs)
  }
  setTimeout(loop, 5000)
}
