import { fileServerUrl } from './fileServer'
import { supabase } from './supabase'

// Hybrid search: the home server turns the query into a bge-m3 vector, then the SQL function
// search_exercises combines French full text and semantic similarity. Without the PC,
// the same function runs with full text only.

export interface SearchFilters {
  q: string
  banks: string[]
  yearMin: number | null
  yearMax: number | null
  subject: string | null
  chapter: number | null
  notion: string | null
  diffMin: number | null
  diffMax: number | null
  kind: string | null
  myStatus: string[]
  drafts: boolean
}

export interface SearchHit {
  id: number
  exam_id: number
  number: number
  title: string | null
  preview: string
  page_range: string | null
  subject_code: string
  chapter_id: number | null
  notions: string[]
  difficulty: number | null
  status: 'draft' | 'validated'
  bank_code: string
  year: number
  epreuve_label: string
  exam_kind: string
  my_status: string | null
  score: number | null
  text_rank: number | null
  semantic_distance: number | null
  total_count: number
}

export type SemanticState = 'on' | 'offline' | 'off'

async function queryVector(q: string): Promise<number[] | null> {
  const base = await fileServerUrl()
  if (!base) return null
  const { data } = await supabase.auth.getSession()
  if (!data.session) return null
  try {
    const r = await fetch(`${base}/embed`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: q }),
      signal: AbortSignal.timeout(8000),
    })
    if (!r.ok) return null
    return (await r.json()).embedding
  } catch {
    return null
  }
}

const vectorCache = new Map<string, number[]>()

export async function searchExercises(f: SearchFilters, offset = 0, limit = 30): Promise<{ hits: SearchHit[]; total: number; semantic: SemanticState }> {
  const q = f.q.trim()
  let vector: number[] | null = null
  let semantic: SemanticState = 'off'
  if (q) {
    vector = vectorCache.get(q) ?? await queryVector(q)
    if (vector) vectorCache.set(q, vector)
    semantic = vector ? 'on' : 'offline'
  }
  const { data, error } = await supabase.rpc('search_exercises', {
    p_query: q || null,
    p_embedding: vector ? `[${vector.join(',')}]` : null,
    p_banks: f.banks.length ? f.banks : null,
    p_year_min: f.yearMin,
    p_year_max: f.yearMax,
    p_subjects: f.subject ? [f.subject] : null,
    p_chapters: f.chapter ? [f.chapter] : null,
    p_notions: f.notion ? [f.notion] : null,
    p_difficulty_min: f.diffMin,
    p_difficulty_max: f.diffMax,
    p_kinds: f.kind ? [f.kind] : null,
    p_my_status: f.myStatus.length ? f.myStatus : null,
    p_include_drafts: f.drafts,
    p_limit: limit,
    p_offset: offset,
  })
  if (error) throw new Error(error.message)
  const hits = (data ?? []) as SearchHit[]
  return { hits, total: hits[0]?.total_count ?? 0, semantic }
}

/** Short Markdown preview that does not cut a formula in half. */
export function previewText(md: string, max = 380): string {
  const lines = md.split('\n').filter((l) => !/^\s*(#|>|\||!\[)/.test(l))
  let t = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  if (t.length > max) {
    t = t.slice(0, max)
    const para = t.lastIndexOf('\n\n')
    if (para > max / 2) t = t.slice(0, para)
    // Drop an unfinished display or inline formula.
    const display = t.split('$$').length - 1
    if (display % 2) t = t.slice(0, t.lastIndexOf('$$'))
    const inline = (t.replace(/\$\$/g, '').match(/(?<!\\)\$/g) || []).length
    if (inline % 2) t = t.slice(0, t.lastIndexOf('$'))
    t = t.trimEnd() + ' …'
  }
  return t
}

export const STATUS_LABELS: Record<string, string> = {
  none: 'Jamais vu',
  todo: 'À faire',
  success: 'Réussi',
  fail: 'Raté',
  review: 'À revoir',
}
