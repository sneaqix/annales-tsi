import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { MathText } from '../components/MathText'
import { useFileServerState } from '../lib/fileServer'
import { supabase } from '../lib/supabase'

interface Chapter { id: number; subject_code: string; year: number; position: number; theme: string | null; title: string }
interface Subject { code: string; label: string; position: number }

const KATEX_SAMPLE = String.raw`Pour $x \in \left]-1, 1\right[$, on a $\displaystyle \frac{1}{1-x} = \sum_{n=0}^{+\infty} x^n$, et

$$\int_0^{+\infty} e^{-t^2}\,\mathrm{d}t = \frac{\sqrt{\pi}}{2}, \qquad \operatorname{rot}\vec{B} = \mu_0 \vec{\jmath} + \mu_0\varepsilon_0 \frac{\partial \vec{E}}{\partial t}.$$`

export function Home() {
  const [subjects, setSubjects] = useState<Subject[]>([])
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [counts, setCounts] = useState<{ exams: number; exercises: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pc = useFileServerState()
  const navigate = useNavigate()
  const [q, setQ] = useState('')
  const go = (e: FormEvent) => { e.preventDefault(); navigate(q.trim() ? `/recherche?q=${encodeURIComponent(q.trim())}` : '/recherche') }

  useEffect(() => {
    Promise.all([
      supabase.from('subjects').select('*').order('position'),
      supabase.from('chapters').select('*').order('subject_code').order('year').order('position'),
      supabase.from('exams').select('id', { count: 'exact', head: true }),
      supabase.from('exercises').select('id', { count: 'exact', head: true }),
    ]).then(([s, c, ex, exo]) => {
      const err = s.error || c.error || ex.error || exo.error
      if (err) { setError(err.message); return }
      setSubjects(s.data as Subject[])
      setChapters(c.data as Chapter[])
      setCounts({ exams: ex.count ?? 0, exercises: exo.count ?? 0 })
    })
  }, [])

  const withChapters = subjects.filter((s) => chapters.some((c) => c.subject_code === s.code))

  return (
    <>
      <section className="summary">
        <div>
          <p className="date">Base de données</p>
          {counts ? (
            <p className="big"><strong>{counts.exams}</strong> sujets · <strong>{counts.exercises}</strong> exercices</p>
          ) : (
            <p className="big">{error ? 'Lecture impossible' : 'Chargement…'}</p>
          )}
        </div>
        <span className={'chip ' + (pc === 'online' ? 'ok' : pc === 'offline' ? 'error' : '')}
          title="Le PC sert les PDF originaux, la recherche par sens et l’assistant.">
          {pc === 'online' ? 'PC en ligne' : pc === 'offline' ? 'PC hors ligne' : 'PC : vérification…'}
        </span>
      </section>
      <form className="search-bar" onSubmit={go} role="search">
        <input type="search" aria-label="Rechercher un exercice" placeholder="Rechercher un exercice…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="primary" type="submit">Rechercher</button>
      </form>
      {error && <p className="status error">{error}</p>}
      {counts?.exams === 0 && (
        <p className="sub">La base est encore vide : les sujets officiels arriveront avec la collecte (étape 3).</p>
      )}

      <section className="panel">
        <h2>Rendu des formules</h2>
        <MathText>{KATEX_SAMPLE}</MathText>
      </section>

      <section className="matieres">
        {withChapters.map((s) => (
          <div className="matiere" key={s.code}>
            <div className="matiere-head">
              <h2>{s.label}</h2>
              <span>{chapters.filter((c) => c.subject_code === s.code).length} chapitres</span>
            </div>
            {[1, 2].map((year) => (
              <details className="panel year" key={year}>
                <summary><h3>{year === 1 ? 'Première année' : 'Deuxième année'}</h3></summary>
                <ol className="chapter-list">
                  {chapters.filter((c) => c.subject_code === s.code && c.year === year).map((c, i, arr) => (
                    <li key={c.id}>
                      {c.theme && c.theme !== arr[i - 1]?.theme && <span className="theme">{c.theme}</span>}
                      {c.title}
                    </li>
                  ))}
                </ol>
              </details>
            ))}
          </div>
        ))}
      </section>
    </>
  )
}
