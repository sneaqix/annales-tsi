import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { MathText } from '../components/MathText'
import { openPdf, useFileServerState, OFFLINE_MESSAGE } from '../lib/fileServer'
import { supabase } from '../lib/supabase'
import type { Bank, Chapter, Exam, Exercise } from '../lib/types'

// Exercise page (first version, completed in step 6: hints, solution, personal status).
export function ExercisePage() {
  const { id } = useParams()
  const [ex, setEx] = useState<Exercise | null>(null)
  const [exam, setExam] = useState<Exam | null>(null)
  const [bank, setBank] = useState<Bank | null>(null)
  const [chapter, setChapter] = useState<Chapter | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pc = useFileServerState()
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
          {bank?.name} {exam.year} · {exam.epreuve_label} · exercice {ex.number}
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
            {pc === 'offline' ? OFFLINE_MESSAGE : `PDF original${ex.page_range ? ` (p. ${ex.page_range})` : ''}`}
          </button>
        </div>
      </header>
      <section className="panel statement">
        <MathText>{ex.statement_latex.replace(/<!--\s*à vérifier\s*-->/g, '')}</MathText>
      </section>
      <p className="legend source">
        Source : sujet officiel {bank?.name} {exam.year}
        {exam.source_url && <> — <a href={exam.source_url} target="_blank" rel="noreferrer">{new URL(exam.source_url).hostname}</a></>}
        . Transcription relue{ex.status === 'validated' ? '' : ' (pas encore validée)'}.
      </p>
    </article>
  )
}
