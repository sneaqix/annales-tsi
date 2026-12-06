import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { openPdf, useFileServerState, OFFLINE_MESSAGE } from '../lib/fileServer'
import { STATUS_LABELS } from '../lib/search'
import { supabase } from '../lib/supabase'
import type { Bank, DocumentRow, Exam, Exercise } from '../lib/types'

// One paper: original PDFs, solution documents and its exercises with my status.
export function ExamPage() {
  const { id } = useParams()
  const [exam, setExam] = useState<(Exam & { banks: Bank }) | null>(null)
  const [exercises, setExercises] = useState<Exercise[]>([])
  const [solved, setSolved] = useState<Set<number>>(new Set())
  const [mine, setMine] = useState<Record<number, string>>({})
  const [docs, setDocs] = useState<DocumentRow[]>([])
  const pc = useFileServerState()
  useEffect(() => {
    (async () => {
      const x = await supabase.from('exams').select('*, banks(*)').eq('id', Number(id)).single()
      setExam(x.data as Exam & { banks: Bank })
      const e = await supabase.from('exercises').select('*').eq('exam_id', Number(id)).order('number')
      const list = (e.data ?? []) as Exercise[]
      setExercises(list)
      const ids = list.map((r) => r.id)
      const [s, a, d] = await Promise.all([
        ids.length ? supabase.from('solutions').select('exercise_id').in('exercise_id', ids) : Promise.resolve({ data: [] }),
        ids.length ? supabase.from('attempts').select('exercise_id, status').in('exercise_id', ids) : Promise.resolve({ data: [] }),
        supabase.from('documents').select('*').eq('exam_id', Number(id)),
      ])
      setSolved(new Set((s.data ?? []).map((r: { exercise_id: number }) => r.exercise_id)))
      setMine(Object.fromEntries((a.data ?? []).map((r: { exercise_id: number; status: string }) => [r.exercise_id, r.status])))
      setDocs((d.data ?? []) as DocumentRow[])
    })()
  }, [id])
  if (!exam) return <p className="status">Chargement…</p>
  const pdf = (path: string, label: string) => (
    <button type="button" className="ghost small" disabled={pc !== 'online'} onClick={() => openPdf(path).catch((e) => alert(e.message))}>{label}</button>
  )
  return (
    <>
      <Link to="/couverture" className="legend">← Couverture</Link>
      <section className="panel">
        <h2>{exam.banks.name} {exam.year} · {exam.epreuve_label}</h2>
        <p className="legend">
          {exam.kind === 'oral' ? 'Oral' : 'Écrit'}{exam.duration_minutes ? ` · ${Math.floor(exam.duration_minutes / 60)} h${exam.duration_minutes % 60 ? exam.duration_minutes % 60 : ''}` : ''}
          {exam.used_by.length ? ` · utilisé par ${exam.used_by.join(', ')}` : ''}
        </p>
        <div className="row-actions">
          {exam.local_pdf_path && pdf(`/files/exam/${exam.id}/subject`, 'Sujet (PDF)')}
          {exam.local_report_path && pdf(`/files/exam/${exam.id}/report`, 'Rapport du jury (PDF)')}
          {docs.map((d) => pdf(`/files/document/${d.id}`, d.title + (d.visibility === 'private' ? ' (privé)' : '')))}
        </div>
        {pc === 'offline' && <p className="legend warn">PDF : {OFFLINE_MESSAGE}</p>}
        {exam.source_url && <p className="legend">Source : <a href={exam.source_url} target="_blank" rel="noreferrer">{new URL(exam.source_url).hostname}</a></p>}
      </section>
      <section className="panel">
        <h3>Exercices</h3>
        {!exercises.length && <p className="sub">Ce sujet n’est pas encore découpé en exercices.</p>}
        <ul className="doc-list">
          {exercises.map((e) => (
            <li key={e.id}>
              <div>
                <Link to={`/exercice/${e.id}`}><strong>Exercice {e.number} · {e.title}</strong></Link>
                <span className="legend">{e.notions.slice(0, 4).join(', ')}{e.difficulty ? ` · difficulté ${e.difficulty}/5` : ''}</span>
              </div>
              <div className="row-actions">
                <span className={'tag ' + (solved.has(e.id) ? 'ok' : 'missing')}>{solved.has(e.id) ? 'corrigé' : 'sans corrigé'}</span>
                {mine[e.id] && <span className={`tag status-${mine[e.id]}`}>{STATUS_LABELS[mine[e.id]]}</span>}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}
