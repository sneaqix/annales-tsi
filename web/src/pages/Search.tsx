import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useEntryState } from '../lib/scrollMemory'
import { MathText } from '../components/MathText'
import { useAuth } from '../lib/auth'
import { previewText, searchExercises, STATUS_LABELS, type SearchFilters, type SearchHit, type SemanticState } from '../lib/search'
import { supabase } from '../lib/supabase'
import type { Bank, Chapter } from '../lib/types'

// Search page: filters live in the URL (shareable, back button works).

const num = (v: string | null) => (v && !Number.isNaN(Number(v)) ? Number(v) : null)

function readFilters(p: URLSearchParams): SearchFilters {
  return {
    q: p.get('q') ?? '',
    banks: p.getAll('banque'),
    yearMin: num(p.get('de')),
    yearMax: num(p.get('a')),
    subject: p.get('matiere'),
    chapter: num(p.get('chapitre')),
    notion: p.get('notion'),
    diffMin: num(p.get('dmin')),
    diffMax: num(p.get('dmax')),
    kind: p.get('type'),
    myStatus: p.getAll('statut'),
    drafts: p.get('brouillons') === '1',
  }
}

function writeFilters(f: SearchFilters): URLSearchParams {
  const p = new URLSearchParams()
  if (f.q.trim()) p.set('q', f.q.trim())
  f.banks.forEach((b) => p.append('banque', b))
  if (f.yearMin) p.set('de', String(f.yearMin))
  if (f.yearMax) p.set('a', String(f.yearMax))
  if (f.subject) p.set('matiere', f.subject)
  if (f.chapter) p.set('chapitre', String(f.chapter))
  if (f.notion) p.set('notion', f.notion)
  if (f.diffMin) p.set('dmin', String(f.diffMin))
  if (f.diffMax) p.set('dmax', String(f.diffMax))
  if (f.kind) p.set('type', f.kind)
  f.myStatus.forEach((s) => p.append('statut', s))
  if (f.drafts) p.set('brouillons', '1')
  return p
}

function Difficulty({ value }: { value: number | null }) {
  if (!value) return null
  return <span className="difficulty" title={`Difficulté ${value} / 5`} aria-label={`Difficulté ${value} sur 5`}>{'●'.repeat(value)}<span>{'●'.repeat(5 - value)}</span></span>
}

function Hit({ hit, banks, chapters, onNotion }: { hit: SearchHit; banks: Bank[]; chapters: Chapter[]; onNotion: (n: string) => void }) {
  const chapter = chapters.find((c) => c.id === hit.chapter_id)
  const how = hit.text_rank !== null && hit.semantic_distance !== null ? 'texte et sens'
    : hit.text_rank !== null ? 'texte' : hit.semantic_distance !== null ? 'sens' : null
  return (
    <li className="panel hit">
      <div className="hit-head">
        <Link to={`/exercice/${hit.id}`} className="hit-title">{hit.title || `Exercice ${hit.number}`}</Link>
        <Difficulty value={hit.difficulty} />
      </div>
      <p className="legend">
        {banks.find((b) => b.code === hit.bank_code)?.name ?? hit.bank_code} {hit.year} · {hit.epreuve_label}
        {hit.exam_kind === 'oral' ? ' · oral' : ''} · exercice {hit.number}
        {chapter && <> · {chapter.title}</>}
      </p>
      <MathText className="hit-preview">{previewText(hit.preview)}</MathText>
      <div className="hit-tags">
        {hit.notions.map((n) => <button key={n} type="button" className="tag notion" onClick={() => onNotion(n)}>{n}</button>)}
        {hit.my_status && <span className={`tag status-${hit.my_status}`}>{STATUS_LABELS[hit.my_status]}</span>}
        {hit.status === 'draft' && <span className="tag missing">brouillon</span>}
        {how && <span className="tag how" title="Ce qui a fait remonter cet exercice">trouvé par {how}</span>}
      </div>
    </li>
  )
}

export function Search() {
  const { profile } = useAuth()
  const [params, setParams] = useSearchParams()
  const filters = useMemo(() => readFilters(params), [params])
  const [draft, setDraft] = useState(filters)
  const [banks, setBanks] = useState<Bank[]>([])
  const [subjects, setSubjects] = useState<{ code: string; label: string }[]>([])
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [years, setYears] = useState<number[]>([])
  const [notions, setNotions] = useState<string[]>([])
  // Results are kept for this history entry, so Retour from an exercise shows the same list
  // (with every « Plus de résultats » page) and lands at the same place.
  const [saved, setSaved] = useEntryState<{ key: string; hits: SearchHit[]; total: number; semantic: SemanticState } | null>('results', null)
  const filtersKey = JSON.stringify(filters)
  const fresh = saved?.key === filtersKey ? saved : null
  const [hits, setHits] = useState<SearchHit[]>(fresh?.hits ?? [])
  const [total, setTotal] = useState(fresh?.total ?? 0)
  const [semantic, setSemantic] = useState<SemanticState>(fresh?.semantic ?? 'off')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    Promise.all([
      supabase.from('banks').select('*').order('code'),
      supabase.from('subjects').select('code,label').order('position'),
      supabase.from('chapters').select('*').order('year').order('position'),
      supabase.from('exams').select('year'),
    ]).then(([b, s, c, y]) => {
      setBanks((b.data ?? []) as Bank[])
      setSubjects(s.data ?? [])
      setChapters((c.data ?? []) as Chapter[])
      setYears([...new Set((y.data ?? []).map((r) => r.year as number))].sort((a, b) => b - a))
    })
  }, [])
  useEffect(() => {
    supabase.rpc('notion_counts', { p_subject: draft.subject }).then(({ data }) => setNotions((data ?? []).map((r: { notion: string }) => r.notion)))
  }, [draft.subject])

  useEffect(() => {
    setDraft(filters)
    if (saved?.key === filtersKey) {   // restored by Retour
      setHits(saved.hits); setTotal(saved.total); setSemantic(saved.semantic); setLoading(false)
      return
    }
    let alive = true
    setLoading(true); setError(null)
    searchExercises(filters)
      .then((r) => {
        if (!alive) return
        setHits(r.hits); setTotal(r.total); setSemantic(r.semantic)
        setSaved({ key: filtersKey, hits: r.hits, total: r.total, semantic: r.semantic })
      })
      .catch((e) => alive && setError(e.message))
      .finally(() => alive && setLoading(false))
    return () => { alive = false }
  }, [filters])

  const apply = (f: SearchFilters) => setParams(writeFilters(f))
  const submit = (e: FormEvent) => { e.preventDefault(); apply(draft) }
  const set = (patch: Partial<SearchFilters>) => apply({ ...draft, ...patch })
  async function more() {
    setLoading(true)
    try {
      const r = await searchExercises(filters, hits.length)
      const all = [...hits, ...r.hits]
      setHits(all)
      setSaved({ key: filtersKey, hits: all, total, semantic })
    } catch (e) { setError((e as Error).message) } finally { setLoading(false) }
  }
  const subjectChapters = chapters.filter((c) => !draft.subject || c.subject_code === draft.subject)
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v])

  return (
    <>
      <form className="panel form search-form" onSubmit={submit} role="search">
        <div className="search-bar">
          <input type="search" aria-label="Rechercher" placeholder="Rechercher : « valeurs propres », « filtre passe-bas », « loi binomiale »…"
            value={draft.q} onChange={(e) => setDraft({ ...draft, q: e.target.value })} />
          <button className="primary" type="submit">Rechercher</button>
        </div>
        <details className="filters" open={params.size > (filters.q ? 1 : 0)}>
          <summary>Filtres</summary>
          <div className="filter-grid">
            <fieldset>
              <legend>Banque</legend>
              {banks.map((b) => (
                <label key={b.code} className="check">
                  <input type="checkbox" checked={draft.banks.includes(b.code)} onChange={() => set({ banks: toggle(draft.banks, b.code) })} />
                  {b.name}
                </label>
              ))}
            </fieldset>
            <div>
              <label htmlFor="f-years">Années</label>
              <div className="pair" id="f-years">
                <select aria-label="De" value={draft.yearMin ?? ''} onChange={(e) => set({ yearMin: num(e.target.value) })}>
                  <option value="">depuis…</option>{years.map((y) => <option key={y} value={y}>{y}</option>)}
                </select>
                <select aria-label="Jusqu’à" value={draft.yearMax ?? ''} onChange={(e) => set({ yearMax: num(e.target.value) })}>
                  <option value="">jusqu’à…</option>{years.map((y) => <option key={y} value={y}>{y}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="f-subject">Matière</label>
              <select id="f-subject" value={draft.subject ?? ''} onChange={(e) => set({ subject: e.target.value || null, chapter: null })}>
                <option value="">Toutes</option>
                {subjects.map((s) => <option key={s.code} value={s.code}>{s.label}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="f-chapter">Chapitre</label>
              <select id="f-chapter" value={draft.chapter ?? ''} onChange={(e) => set({ chapter: num(e.target.value) })}>
                <option value="">Tous</option>
                {[1, 2].map((y) => (
                  <optgroup key={y} label={y === 1 ? 'Première année' : 'Deuxième année'}>
                    {subjectChapters.filter((c) => c.year === y).map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
                  </optgroup>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="f-notion">Notion</label>
              <input id="f-notion" type="text" list="notion-list" value={draft.notion ?? ''} placeholder="ex. diagonalisation"
                onChange={(e) => setDraft({ ...draft, notion: e.target.value || null })}
                onBlur={() => draft.notion !== filters.notion && apply(draft)} />
              <datalist id="notion-list">{notions.map((n) => <option key={n} value={n} />)}</datalist>
            </div>
            <div>
              <label htmlFor="f-diff">Difficulté</label>
              <div className="pair" id="f-diff">
                <select aria-label="Au moins" value={draft.diffMin ?? ''} onChange={(e) => set({ diffMin: num(e.target.value) })}>
                  <option value="">min</option>{[1, 2, 3, 4, 5].map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
                <select aria-label="Au plus" value={draft.diffMax ?? ''} onChange={(e) => set({ diffMax: num(e.target.value) })}>
                  <option value="">max</option>{[1, 2, 3, 4, 5].map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="f-kind">Épreuve</label>
              <select id="f-kind" value={draft.kind ?? ''} onChange={(e) => set({ kind: e.target.value || null })}>
                <option value="">Écrit et oral</option>
                <option value="written">Écrit</option>
                <option value="oral">Oral</option>
              </select>
            </div>
            <fieldset>
              <legend>Mon statut</legend>
              {Object.entries(STATUS_LABELS).map(([k, l]) => (
                <label key={k} className="check">
                  <input type="checkbox" checked={draft.myStatus.includes(k)} onChange={() => set({ myStatus: toggle(draft.myStatus, k) })} />
                  {l}
                </label>
              ))}
            </fieldset>
            {profile?.is_admin && (
              <label className="check">
                <input type="checkbox" checked={draft.drafts} onChange={() => set({ drafts: !draft.drafts })} />
                Inclure les brouillons (admin)
              </label>
            )}
          </div>
          {params.size > 0 && <button type="button" className="ghost small" onClick={() => setParams(new URLSearchParams())}>Effacer les filtres</button>}
        </details>
      </form>

      <div className="results-head">
        <p className="legend" role="status">
          {loading ? 'Recherche…' : `${total} exercice${total > 1 ? 's' : ''}`}
          {filters.q && semantic === 'on' && ' · texte et sens'}
          {filters.q && semantic === 'offline' && ' · plein texte seulement'}
        </p>
        {filters.q && semantic === 'offline' && <p className="legend warn">Recherche par sens : PC hors ligne, réessaie plus tard.</p>}
      </div>
      {error && <p className="status error">{error}</p>}
      {!loading && !error && !hits.length && (
        <p className="sub">Aucun exercice ne correspond{filters.q ? ' à cette recherche' : ''}. Les exercices apparaissent ici une fois validés.</p>
      )}
      <ul className="hits">
        {hits.map((h) => <Hit key={h.id} hit={h} banks={banks} chapters={chapters} onNotion={(n) => set({ notion: n })} />)}
      </ul>
      {hits.length < total && <button type="button" className="ghost" disabled={loading} onClick={more}>Plus de résultats</button>}
    </>
  )
}
