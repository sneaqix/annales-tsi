import { useEffect, useState } from 'react'
import { useEntryState } from '../lib/scrollMemory'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import type { Bank } from '../lib/types'
import { cellLabel, epreuveColumns } from '../lib/epreuveColumns'

// Coverage table, paper x year: what is available and what is missing (subjects, exercises, solutions).

interface Row {
  exam_id: number; bank_code: string; year: number; subject_code: string; epreuve_key: string; epreuve_label: string
  kind: string; has_subject: boolean; has_report: boolean; exercises: number; exercises_with_solution: number; solution_documents: number
}

function cellClass(r: Row) {
  if (!r.has_subject) return 'cov-none'
  if (!r.exercises) return 'cov-raw'
  if (r.exercises_with_solution >= r.exercises || r.solution_documents) return 'cov-full'
  return r.exercises_with_solution ? 'cov-part' : 'cov-nosol'
}

export function Coverage() {
  const [rows, setRows] = useState<Row[]>([])
  const [banks, setBanks] = useState<Bank[]>([])
  const [subject, setSubject] = useEntryState<string>('subject', '')
  const [subjects, setSubjects] = useState<{ code: string; label: string }[]>([])
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    Promise.all([
      supabase.rpc('exam_coverage'),
      supabase.from('banks').select('*').order('code'),
      supabase.from('subjects').select('code,label').order('position'),
    ]).then(([c, b, s]) => {
      if (c.error) { setError(c.error.message); return }
      setRows(c.data as Row[]); setBanks((b.data ?? []) as Bank[]); setSubjects(s.data ?? [])
    })
  }, [])
  const list = rows.filter((r) => !subject || r.subject_code === subject)
  const total = { papers: list.length, extracted: list.filter((r) => r.exercises).length,
    exercises: list.reduce((a, r) => a + Number(r.exercises), 0), solved: list.reduce((a, r) => a + Number(r.exercises_with_solution), 0) }

  return (
    <>
      <section className="summary">
        <div>
          <p className="date">Couverture</p>
          <p className="big"><strong>{total.extracted}</strong>/{total.papers} sujets découpés · <strong>{total.solved}</strong>/{total.exercises} exercices corrigés</p>
        </div>
        <select aria-label="Matière" value={subject} onChange={(e) => setSubject(e.target.value)}>
          <option value="">Toutes les matières</option>
          {subjects.filter((s) => rows.some((r) => r.subject_code === s.code)).map((s) => <option key={s.code} value={s.code}>{s.label}</option>)}
        </select>
      </section>
      {error && <p className="status error">{error}</p>}
      <p className="legend cov-legend">
        <span className="cov-full">corrigé</span> <span className="cov-part">corrigé en partie</span>
        <span className="cov-nosol">sans corrigé</span> <span className="cov-raw">pas encore découpé</span> <span className="cov-none">sujet manquant</span>
      </p>
      {banks.map((bank) => {
        const bl = list.filter((r) => r.bank_code === bank.code)
        if (!bl.length) return null
        const { columns, find } = epreuveColumns(bl)
        const years = [...new Set(bl.map((r) => r.year))].sort((a, b) => b - a)
        return (
          <section className="panel" key={bank.code}>
            <h2>{bank.name}</h2>
            <p className="legend">Sujets utilisés par : {bank.default_used_by.join(', ')}</p>
            <div className="table-wrap">
              <table className="coverage cov">
                <thead><tr><th>Année</th>{columns.map((c) => <th key={c.id}>{c.label}</th>)}</tr></thead>
                <tbody>
                  {years.map((y) => (
                    <tr key={y}>
                      <th>{y}</th>
                      {columns.map((c) => {
                        const r = find(y, c.id)
                        if (!r) return <td key={c.id} className="cov-none">—</td>
                        const name = cellLabel(r, c)
                        return (
                          <td key={c.id} className={cellClass(r)}>
                            <Link to={`/epreuve/${r.exam_id}`}>
                              {name && <small className="cov-name">{name}<br /></small>}
                              {!r.has_subject ? 'sujet manquant'
                                : !r.exercises ? 'à découper'
                                : `${r.exercises_with_solution}/${r.exercises} corrigés`}
                              {r.solution_documents > 0 && <small> · {r.solution_documents} PDF</small>}
                              {!r.has_report && r.has_subject && <small> · sans rapport</small>}
                            </Link>
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )
      })}
    </>
  )
}
