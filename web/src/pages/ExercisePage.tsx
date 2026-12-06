import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { MathText } from '../components/MathText'
import { useAuth } from '../lib/auth'
import { openPdf, useFileServerState, OFFLINE_MESSAGE } from '../lib/fileServer'
import { createJob, useJob, useWorkerOnline } from '../lib/jobs'
import { STATUS_LABELS } from '../lib/search'
import { supabase } from '../lib/supabase'
import { SOURCE_LABELS, type Bank, type Chapter, type DocumentRow, type Exam, type Exercise, type Solution } from '../lib/types'

// Exercise page: statement, original PDF, hints revealed one by one, solution hidden by
// default, source, personal status. "Générer un corrigé" only acts on an explicit request.

const CHECK_MARK = /<!--\s*à vérifier\s*-->/g
interface Attempt { status: string; notes: string | null; hints_seen: number }
interface Hint { level: number; hint_latex: string }

function JobProgress({ label, state }: { label: string; state: ReturnType<typeof useJob> }) {
  if (!state) return null
  if (state.status === 'error') return <p className="status error">Échec : {state.error}</p>
  if (state.status === 'done') return null
  return <p className="status busy">{label} {state.status === 'running' ? '(en cours, une à deux minutes)' : '(en file)'}…</p>
}

function StatusBox({ exerciseId }: { exerciseId: number }) {
  const [attempt, setAttempt] = useState<Attempt | null>(null)
  const [notes, setNotes] = useState('')
  const [saved, setSaved] = useState<string | null>(null)
  const typed = useRef(false)
  useEffect(() => {
    supabase.from('attempts').select('status, notes, hints_seen').eq('exercise_id', exerciseId).maybeSingle()
      .then(({ data }) => {
        setAttempt(data as Attempt | null)
        // Never overwrite what the user started typing while this was loading.
        if (!typed.current) setNotes(data?.notes ?? '')
      })
  }, [exerciseId])
  async function save(patch: Partial<Attempt>) {
    const { data, error } = await supabase.from('attempts').upsert({ exercise_id: exerciseId, ...patch }, { onConflict: 'user_id,exercise_id' })
      .select('status, notes, hints_seen').single()
    if (error) setSaved(error.message)
    else { setAttempt(data as Attempt); setSaved('Enregistré.') }
  }
  return (
    <section className="panel">
      <h3>Mon suivi</h3>
      <div className="seg status-seg" role="radiogroup" aria-label="Statut">
        {(['todo', 'success', 'fail', 'review'] as const).map((s) => (
          <button key={s} type="button" role="radio" aria-checked={attempt?.status === s}
            className={attempt?.status === s ? 'on' : ''} onClick={() => save({ status: s })}>{STATUS_LABELS[s]}</button>
        ))}
      </div>
      <label htmlFor="notes" className="legend">Mes notes (visibles par moi seul)</label>
      <textarea id="notes" rows={3} value={notes} onChange={(e) => { typed.current = true; setNotes(e.target.value) }}
        onBlur={() => notes !== (attempt?.notes ?? '') && save({ notes, status: attempt?.status ?? 'todo' })} />
      <p className="legend">{saved}</p>
    </section>
  )
}

function Hints({ exerciseId, workerOnline }: { exerciseId: number; workerOnline: boolean | null }) {
  const [hints, setHints] = useState<Hint[]>([])
  const [seen, setSeen] = useState(0)
  const [jobId, setJobId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async () => {
    const [h, a] = await Promise.all([
      supabase.from('hints').select('level, hint_latex').eq('exercise_id', exerciseId).order('level'),
      supabase.from('attempts').select('hints_seen').eq('exercise_id', exerciseId).maybeSingle(),
    ])
    setHints((h.data ?? []) as Hint[])
    setSeen(a.data?.hints_seen ?? 0)
  }, [exerciseId])
  useEffect(() => { load() }, [load])
  const job = useJob(jobId, load)

  // Writes go one after the other, so quick clicks cannot store a smaller count last.
  const writes = useRef<Promise<unknown>>(Promise.resolve())
  function reveal() {
    const next = Math.min(seen + 1, hints.length)
    setSeen(next)
    writes.current = writes.current.then(async () => {
      const { data: cur } = await supabase.from('attempts').select('status, hints_seen').eq('exercise_id', exerciseId).maybeSingle()
      if ((cur?.hints_seen ?? 0) >= next) return
      await supabase.from('attempts').upsert({ exercise_id: exerciseId, hints_seen: next, status: cur?.status ?? 'todo' }, { onConflict: 'user_id,exercise_id' })
    })
  }
  async function ask() {
    setError(null)
    try { setJobId(await createJob('hint', { exercise_id: exerciseId })) } catch (e) { setError((e as Error).message) }
  }

  return (
    <section className="panel">
      <h3>Indices</h3>
      {hints.slice(0, seen).map((h) => (
        <div key={h.level} className="hint">
          <p className="legend">Indice {h.level} · {['la piste', 'la méthode', 'le coup de pouce'][h.level - 1]}</p>
          <MathText>{h.hint_latex}</MathText>
        </div>
      ))}
      {hints.length > 0 && seen < hints.length && (
        <button type="button" className="ghost" onClick={reveal}>
          {seen === 0 ? 'Voir le premier indice' : `Voir l’indice ${seen + 1}`}
        </button>
      )}
      {hints.length > 0 && seen >= hints.length && <p className="legend">Tous les indices sont affichés. Indices générés par Claude.</p>}
      {!hints.length && !jobId && (
        workerOnline === false
          ? <p className="legend warn">Pas encore d’indices pour cet exercice. {OFFLINE_MESSAGE}</p>
          : <button type="button" className="ghost" onClick={ask}>Demander des indices</button>
      )}
      <JobProgress label="Claude prépare les indices" state={job} />
      {error && <p className="status error">{error}</p>}
    </section>
  )
}

function Solutions({ ex, exam, workerOnline, isAdmin }: { ex: Exercise; exam: Exam; workerOnline: boolean | null; isAdmin: boolean }) {
  const [solutions, setSolutions] = useState<Solution[]>([])
  const [docs, setDocs] = useState<DocumentRow[]>([])
  const [shown, setShown] = useState(false)
  const [jobId, setJobId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pc = useFileServerState()
  const load = useCallback(async () => {
    const [s, d] = await Promise.all([
      supabase.from('solutions').select('*').eq('exercise_id', ex.id).order('status', { ascending: false }).order('created_at'),
      supabase.from('documents').select('*').eq('exam_id', exam.id).eq('kind', 'solution'),
    ])
    setSolutions((s.data ?? []) as Solution[]); setDocs((d.data ?? []) as DocumentRow[])
  }, [ex.id, exam.id])
  useEffect(() => { load() }, [load])
  const job = useJob(jobId, () => { load(); setShown(true) })

  async function generate() {
    if (!confirm('Claude va rédiger un corrigé de cet exercice. Il sera visible par tous avec la mention « à vérifier ». Continuer ?')) return
    setError(null)
    try { setJobId(await createJob('solution', { exercise_id: ex.id })) } catch (e) { setError((e as Error).message) }
  }

  const hasShared = solutions.some((s) => s.visibility === 'shared')
  return (
    <section className="panel">
      <h3>Corrigé</h3>
      {solutions.length > 0 && !shown && (
        <button type="button" className="ghost" onClick={() => setShown(true)}>
          Afficher le corrigé{solutions.length > 1 ? `s (${solutions.length})` : ''}
        </button>
      )}
      {shown && solutions.map((s) => (
        <article key={s.id} className="solution">
          {s.source === 'claude' && <p className="banner">Généré par Claude, à vérifier.</p>}
          {s.status === 'draft' && s.source !== 'claude' && <p className="banner">Brouillon, pas encore relu.</p>}
          <MathText>{s.solution_latex.replace(CHECK_MARK, '⚠️ *à vérifier*')}</MathText>
          <p className="legend source">
            Source : {SOURCE_LABELS[s.source] ?? s.source}{s.author ? ` — ${s.author}` : ''}
            {s.source_url && <> — <a href={s.source_url} target="_blank" rel="noreferrer">{new URL(s.source_url).hostname}</a></>}
            {s.visibility === 'private' && ' · privé (visible par toi seul)'}
          </p>
        </article>
      ))}
      {docs.length > 0 && (
        <div className="doc-links">
          <p className="legend">Corrigés de l’épreuve en PDF :</p>
          {docs.map((d) => (
            <button key={d.id} type="button" className="ghost small" disabled={pc !== 'online'}
              onClick={() => openPdf(`/files/document/${d.id}`).catch((e) => alert(e.message))}>
              {d.title}{d.author ? ` (${d.author})` : ''}
            </button>
          ))}
          {pc === 'offline' && <p className="legend warn">{OFFLINE_MESSAGE}</p>}
        </div>
      )}
      {!hasShared && !jobId && (
        <div className="row-actions">
          <p className="legend">Pas encore de corrigé pour cet exercice.</p>
          {workerOnline === false
            ? <p className="legend warn">{OFFLINE_MESSAGE}</p>
            : <button type="button" className="ghost" onClick={generate}>Générer un corrigé</button>}
        </div>
      )}
      <JobProgress label="Claude rédige le corrigé" state={job} />
      {error && <p className="status error">{error}</p>}
      {isAdmin && solutions.some((s) => s.status === 'draft') && (
        <p className="legend"><Link to={`/admin/valider/${exam.id}`}>Relire et valider dans la page de validation</Link></p>
      )}
    </section>
  )
}

export function ExercisePage() {
  const { id } = useParams()
  const { profile } = useAuth()
  const [ex, setEx] = useState<Exercise | null>(null)
  const [exam, setExam] = useState<Exam | null>(null)
  const [bank, setBank] = useState<Bank | null>(null)
  const [chapter, setChapter] = useState<Chapter | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pc = useFileServerState()
  const workerOnline = useWorkerOnline()
  const navigate = useNavigate()

  useEffect(() => {
    (async () => {
      const r = await supabase.from('exercises').select('*').eq('id', Number(id)).maybeSingle()
      if (r.error || !r.data) { setError(r.error?.message ?? 'Exercice introuvable.'); return }
      const e = r.data as Exercise
      const [x, c] = await Promise.all([
        supabase.from('exams').select('*, banks(*)').eq('id', e.exam_id).single(),
        e.chapter_id ? supabase.from('chapters').select('*').eq('id', e.chapter_id).single() : Promise.resolve({ data: null }),
      ])
      setEx(e); setExam(x.data as Exam); setBank((x.data as { banks: Bank })?.banks ?? null); setChapter(c.data as Chapter | null)
    })()
  }, [id])

  if (error) return <p className="status error">{error}</p>
  if (!ex || !exam) return <p className="status">Chargement…</p>
  const page = Number((ex.page_range || '').split('-')[0]) || undefined
  return (
    <article className="exercise">
      <button type="button" className="ghost small back" onClick={() => navigate(-1)}>← Retour</button>
      <header className="panel">
        <h2>{ex.title || `Exercice ${ex.number}`}</h2>
        <p className="legend">
          <Link to={`/epreuve/${exam.id}`}>{bank?.name} {exam.year} · {exam.epreuve_label}</Link> · exercice {ex.number}
          {chapter && <> · {chapter.title}</>}
          {ex.difficulty && <> · difficulté {ex.difficulty}/5</>}
        </p>
        <div className="hit-tags">
          {ex.notions.map((n) => <Link key={n} className="tag notion" to={`/recherche?notion=${encodeURIComponent(n)}`}>{n}</Link>)}
          {ex.status === 'draft' && <span className="tag missing">brouillon</span>}
        </div>
        <div className="row-actions">
          <button type="button" className="ghost small" disabled={pc !== 'online'}
            onClick={() => openPdf(`/files/exam/${exam.id}/subject`, page).catch((e) => alert(e.message))}>
            {pc === 'offline' ? `PDF original : ${OFFLINE_MESSAGE}` : `PDF original${ex.page_range ? ` (p. ${ex.page_range})` : ''}`}
          </button>
        </div>
      </header>
      <section className="panel statement">
        <MathText>{ex.statement_latex.replace(CHECK_MARK, '')}</MathText>
      </section>
      <p className="legend source">
        Source : sujet officiel {bank?.name} {exam.year}
        {exam.source_url && <> — <a href={exam.source_url} target="_blank" rel="noreferrer">{new URL(exam.source_url).hostname}</a></>}
        . Transcription {ex.status === 'validated' ? 'relue' : 'pas encore relue'}.
      </p>
      <StatusBox exerciseId={ex.id} />
      <Hints exerciseId={ex.id} workerOnline={workerOnline} />
      <Solutions ex={ex} exam={exam} workerOnline={workerOnline} isAdmin={Boolean(profile?.is_admin)} />
    </article>
  )
}
