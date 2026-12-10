import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { MathText } from '../components/MathText'
import { PdfPages } from '../components/PdfPages'
import { fetchPdfUrl } from '../lib/fileServer'
import { supabase } from '../lib/supabase'
import { SOURCE_LABELS, type Chapter, type Exam, type Exercise, type Solution } from '../lib/types'

// Admin validation page: the original PDF on the left, the extracted exercises on the right,
// editable with a live KaTeX preview. Extracted content always arrives as drafts.

const CHECK_MARK = /<!--\s*à vérifier\s*-->/g

/** Downloads the subject PDF once for the whole page. */
function useExamPdf(examId: number | undefined) {
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!examId) return
    let revoke: string | null = null
    let alive = true
    fetchPdfUrl(`/files/exam/${examId}/subject`)
      .then((u) => { revoke = u; if (alive) setUrl(u) })
      .catch((e) => alive && setError(e.message))
    return () => { alive = false; if (revoke) URL.revokeObjectURL(revoke) }
  }, [examId])
  return { url, error }
}

// Same breakpoint as the CSS: below it the PDF pane no longer sits beside the exercises.
const NARROW = '(max-width: 1000px)'
function useNarrow() {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW).matches)
  useEffect(() => {
    const mq = window.matchMedia(NARROW)
    const on = () => setNarrow(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  return narrow
}

function PdfPane({ url, error, page }: { url: string | null; error: string | null; page: number }) {
  if (error) return <div className="pdf-pane"><p className="status error">{error}</p></div>
  if (!url) return <div className="pdf-pane"><p className="status">Chargement du PDF…</p></div>
  // Changing the key reloads the viewer at the requested page.
  return <div className="pdf-pane"><iframe key={page} title="Sujet original" src={`${url}#page=${page}`} /></div>
}

/** Phone view: the requested pages drawn full screen, over the editor. */
function PdfSheet({ url, error, range, onClose }: {
  url: string | null; error: string | null; range: PageRange; onClose: () => void
}) {
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])
  return (
    <div className="pdf-sheet" role="dialog" aria-label="Sujet original">
      <header>
        <strong>Sujet · p. {range.from === range.to ? range.from : `${range.from}-${range.to}`}</strong>
        <button type="button" className="ghost small" onClick={onClose}>Fermer</button>
      </header>
      <div className="pdf-sheet-body">
        {error ? <p className="status error">{error}</p>
          : !url ? <p className="status">Chargement du PDF…</p>
          : <PdfPages url={url} from={range.from} to={range.to} />}
      </div>
    </div>
  )
}

interface PageRange { from: number; to: number }

function parseRange(text: string | null | undefined): PageRange {
  const [a, b] = (text || '').split('-').map((x) => parseInt(x, 10))
  const from = a > 0 ? a : 1
  return { from, to: b >= from ? b : from }
}

function SolutionEditor({ solution, onSaved }: { solution: Solution; onSaved: () => void }) {
  const [text, setText] = useState(solution.solution_latex)
  const [status, setStatus] = useState<string | null>(null)
  const dirty = text !== solution.solution_latex
  async function save(validate?: boolean) {
    const patch: Partial<Solution> = { solution_latex: text }
    if (validate !== undefined) patch.status = validate ? 'validated' : 'draft'
    const { error } = await supabase.from('solutions').update(patch).eq('id', solution.id)
    setStatus(error ? error.message : 'Enregistré.')
    if (!error) onSaved()
  }
  return (
    <details className="solution-edit">
      <summary>
        Corrigé · {SOURCE_LABELS[solution.source] ?? solution.source}{solution.author ? ` · ${solution.author}` : ''}
        <span className={'tag ' + (solution.status === 'validated' ? 'ok' : 'missing')}>{solution.status === 'validated' ? 'validé' : 'brouillon'}</span>
      </summary>
      <div className="split-edit">
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={12} spellCheck={false} />
        <MathText className="preview">{text.replace(CHECK_MARK, '⚠️ *à vérifier*')}</MathText>
      </div>
      <div className="row-actions">
        <button type="button" className="ghost small" disabled={!dirty} onClick={() => save()}>Enregistrer</button>
        {solution.status === 'draft'
          ? <button type="button" className="primary small" onClick={() => save(true)}>Valider le corrigé</button>
          : <button type="button" className="ghost small" onClick={() => save(false)}>Repasser en brouillon</button>}
        <span className="legend">{status}</span>
      </div>
    </details>
  )
}

function ExerciseEditor({ ex, chapters, solutions, onShowPage, onSaved }: {
  ex: Exercise; chapters: Chapter[]; solutions: Solution[]; onShowPage: (r: PageRange) => void; onSaved: () => void
}) {
  const [draft, setDraft] = useState(ex)
  const [notions, setNotions] = useState(ex.notions.join(', '))
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null)
  useEffect(() => { setDraft(ex); setNotions(ex.notions.join(', ')) }, [ex])
  const checks = (draft.statement_latex.match(CHECK_MARK) || []).length
  const dirty = JSON.stringify({ ...draft, notions: notions.split(',').map((n) => n.trim().toLowerCase()).filter(Boolean) })
    !== JSON.stringify(ex)

  async function save(nextStatus?: Exercise['status']) {
    const patch = {
      title: draft.title?.trim() || null,
      statement_latex: draft.statement_latex,
      page_range: draft.page_range?.trim() || null,
      chapter_id: draft.chapter_id,
      notions: [...new Set(notions.split(',').map((n) => n.trim().toLowerCase()).filter(Boolean))],
      difficulty: draft.difficulty,
      ...(nextStatus ? { status: nextStatus } : {}),
    }
    if (nextStatus === 'validated' && checks) {
      if (!confirm(`Il reste ${checks} passage(s) marqué(s) « à vérifier ». Valider quand même ?`)) return
    }
    const { error } = await supabase.from('exercises').update(patch).eq('id', ex.id)
    setStatus(error ? { text: error.message, error: true } : { text: nextStatus === 'validated' ? 'Validé.' : 'Enregistré.' })
    if (!error) onSaved()
  }

  async function remove() {
    if (!confirm(`Supprimer l’exercice ${ex.number} ?`)) return
    const { error } = await supabase.from('exercises').delete().eq('id', ex.id)
    if (error) setStatus({ text: error.message, error: true })
    else onSaved()
  }

  const byYear = [1, 2].map((y) => ({ y, list: chapters.filter((c) => c.year === y) }))
  return (
    <article className={'panel exercise-edit ' + ex.status} id={`ex-${ex.number}`}>
      <header className="ex-head">
        <h3>Exercice {ex.number}</h3>
        <span className={'tag ' + (ex.status === 'validated' ? 'ok' : 'missing')}>{ex.status === 'validated' ? 'validé' : 'brouillon'}</span>
        {checks > 0 && <span className="tag warn">{checks} à vérifier</span>}
        <button type="button" className="ghost small" onClick={() => onShowPage(parseRange(draft.page_range))}>Voir p. {draft.page_range || '?'}</button>
      </header>
      <div className="grid3">
        <div className="span2">
          <label>Titre</label>
          <input type="text" value={draft.title ?? ''} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
        </div>
        <div>
          <label>Pages</label>
          <input type="text" value={draft.page_range ?? ''} onChange={(e) => setDraft({ ...draft, page_range: e.target.value })} />
        </div>
        <div className="span2">
          <label>Chapitre</label>
          <select value={draft.chapter_id ?? ''} onChange={(e) => setDraft({ ...draft, chapter_id: e.target.value ? Number(e.target.value) : null })}>
            <option value="">— aucun —</option>
            {byYear.map(({ y, list }) => (
              <optgroup key={y} label={y === 1 ? 'Première année' : 'Deuxième année'}>
                {list.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
              </optgroup>
            ))}
          </select>
        </div>
        <div>
          <label>Difficulté</label>
          <select value={draft.difficulty ?? ''} onChange={(e) => setDraft({ ...draft, difficulty: e.target.value ? Number(e.target.value) : null })}>
            <option value="">—</option>
            {[1, 2, 3, 4, 5].map((d) => <option key={d} value={d}>{d} / 5</option>)}
          </select>
        </div>
      </div>
      <label>Notions (séparées par des virgules)</label>
      <input type="text" value={notions} onChange={(e) => setNotions(e.target.value)} />
      <label>Énoncé (Markdown + LaTeX)</label>
      <div className="split-edit">
        <textarea value={draft.statement_latex} rows={18} spellCheck={false}
          onChange={(e) => setDraft({ ...draft, statement_latex: e.target.value })} />
        <MathText className="preview">{draft.statement_latex.replace(CHECK_MARK, '⚠️ *à vérifier*')}</MathText>
      </div>
      <div className="row-actions">
        <button type="button" className="ghost small" disabled={!dirty} onClick={() => save()}>Enregistrer</button>
        {ex.status === 'draft'
          ? <button type="button" className="primary small" onClick={() => save('validated')}>Valider</button>
          : <button type="button" className="ghost small" onClick={() => save('draft')}>Repasser en brouillon</button>}
        <button type="button" className="again small" onClick={remove}>Supprimer</button>
        <span className={'legend' + (status?.error ? ' error' : '')}>{status?.text}</span>
      </div>
      {solutions.map((s) => <SolutionEditor key={s.id} solution={s} onSaved={onSaved} />)}
    </article>
  )
}

export function Validate() {
  const { examId } = useParams()
  const id = Number(examId)
  const [exam, setExam] = useState<Exam | null>(null)
  const [exercises, setExercises] = useState<Exercise[]>([])
  const [solutions, setSolutions] = useState<Solution[]>([])
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [range, setRange] = useState<PageRange | null>(null)
  const pdf = useExamPdf(exam?.id)
  const narrow = useNarrow()
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(async () => {
    const e = await supabase.from('exams').select('*').eq('id', id).single()
    if (e.error) { setError(e.error.message); return }
    const [x, c] = await Promise.all([
      supabase.from('exercises').select('*').eq('exam_id', id).order('number'),
      supabase.from('chapters').select('*').eq('subject_code', e.data.subject_code).order('year').order('position'),
    ])
    const ids = (x.data ?? []).map((r) => r.id)
    const s = ids.length ? await supabase.from('solutions').select('*').in('exercise_id', ids) : { data: [], error: null }
    const err = x.error || c.error || s.error
    if (err) { setError(err.message); return }
    setExam(e.data as Exam); setExercises(x.data as Exercise[]); setChapters(c.data as Chapter[]); setSolutions(s.data as Solution[])
  }, [id])
  useEffect(() => { reload() }, [reload])

  const drafts = useMemo(() => exercises.filter((e) => e.status === 'draft'), [exercises])

  async function validateAll() {
    if (!confirm(`Valider les ${drafts.length} exercice(s) en brouillon tels quels ?`)) return
    const { error } = await supabase.from('exercises').update({ status: 'validated' }).in('id', drafts.map((d) => d.id))
    if (error) setError(error.message)
    reload()
  }

  if (error) return <p className="status error">{error}</p>
  if (!exam) return <p className="status">Chargement…</p>
  return (
    <div className="validate">
      <header className="validate-head">
        <Link to="/admin" className="legend">← Admin</Link>
        <h2>{exam.bank_code === 'ccinp' ? 'CCINP' : 'Centrale-Supélec'} {exam.year} · {exam.epreuve_label}</h2>
        <span className="legend">{exercises.length} exercice(s) · {drafts.length} brouillon(s)</span>
        {drafts.length > 0 && <button type="button" className="ghost small" onClick={validateAll}>Tout valider</button>}
      </header>
      <div className="validate-grid">
        {!narrow && <PdfPane url={pdf.url} error={pdf.error} page={range?.from ?? 1} />}
        <div className="validate-list">
          {!exercises.length && <p className="status">Aucun exercice : lance l’extraction depuis la page Admin.</p>}
          {exercises.map((ex) => (
            <ExerciseEditor key={ex.id} ex={ex} chapters={chapters} onShowPage={setRange} onSaved={reload}
              solutions={solutions.filter((s) => s.exercise_id === ex.id)} />
          ))}
        </div>
      </div>
      {narrow && range && <PdfSheet url={pdf.url} error={pdf.error} range={range} onClose={() => setRange(null)} />}
    </div>
  )
}
