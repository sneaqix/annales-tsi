import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { useFileServerState } from '../lib/fileServer'
import { supabase } from '../lib/supabase'

interface Chapter { id: number; subject_code: string; year: number; position: number; theme: string | null; title: string }
interface Subject { code: string; label: string; position: number }

// Consecutive chapters sharing a theme, so each theme is shown once above its chapters.
function byTheme(list: Chapter[]): { theme: string | null; chapters: Chapter[] }[] {
  const groups: { theme: string | null; chapters: Chapter[] }[] = []
  for (const c of list) {
    const last = groups[groups.length - 1]
    if (last && last.theme === c.theme) last.chapters.push(c)
    else groups.push({ theme: c.theme, chapters: [c] })
  }
  return groups
}

export function Home() {
  const [subjects, setSubjects] = useState<Subject[]>([])
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [counts, setCounts] = useState<{ exams: number; exercises: number } | null>(null)
  const [perChapter, setPerChapter] = useState<Map<number, number>>(new Map())
  const [error, setError] = useState<string | null>(null)
  const pc = useFileServerState()
  const { profile } = useAuth()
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
    // Validated exercises per chapter, shown next to each chapter (same scope as the search page).
    supabase.from('exercises').select('chapter_id').eq('status', 'validated').not('chapter_id', 'is', null)
      .then(({ data }) => {
        const m = new Map<number, number>()
        for (const r of (data ?? []) as { chapter_id: number }[]) m.set(r.chapter_id, (m.get(r.chapter_id) ?? 0) + 1)
        setPerChapter(m)
      })
  }, [])

  const withChapters = subjects.filter((s) => chapters.some((c) => c.subject_code === s.code))

  return (
    <>
      <section className="hero">
        <div className="hero-text">
          <h2>{profile ? `Bonjour ${profile.username}` : 'Bonjour'}</h2>
          <p className="sub">Retrouve un exercice de concours par thème, notion ou mot-clé.</p>
        </div>
        <form className="search-bar" onSubmit={go} role="search">
          <input type="search" aria-label="Rechercher un exercice" placeholder="Rechercher un exercice…" value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="primary" type="submit">Rechercher</button>
        </form>
        <div className="stats">
          <div className="stat">
            <strong>{counts ? counts.exams : '–'}</strong>
            <span>sujets</span>
          </div>
          <div className="stat">
            <strong>{counts ? counts.exercises : '–'}</strong>
            <span>exercices</span>
          </div>
          <span className={'chip ' + (pc === 'online' ? 'ok' : pc === 'offline' ? 'error' : '')}
            title="Le PC sert les PDF originaux, la recherche par sens et l’assistant.">
            {pc === 'online' ? 'PC en ligne' : pc === 'offline' ? 'PC hors ligne' : 'PC : vérification…'}
          </span>
        </div>
      </section>
      {error && <p className="status error">Lecture impossible : {error}</p>}
      {counts?.exams === 0 && (
        <p className="sub">La base est encore vide : les sujets officiels arriveront avec la collecte (étape 3).</p>
      )}

      <section className="matieres">
        {withChapters.map((s) => (
          <div className="matiere" key={s.code}>
            <div className="matiere-head">
              <h2>{s.label}</h2>
              <span>{chapters.filter((c) => c.subject_code === s.code).length} chapitres</span>
            </div>
            <div className="years">
              {[1, 2].map((year) => (
                <details className="panel year" key={year}>
                  <summary><h3>{year === 1 ? 'Première année' : 'Deuxième année'}</h3></summary>
                  <div className="chapter-groups">
                    {byTheme(chapters.filter((c) => c.subject_code === s.code && c.year === year)).map((g, gi) => (
                      <div className="chapter-group" key={gi}>
                        {g.theme && <p className="theme">{g.theme}</p>}
                        <ul className="chapter-list">
                          {g.chapters.map((c) => {
                            const n = perChapter.get(c.id) ?? 0
                            return (
                              <li key={c.id}>
                                <Link to={`/recherche?matiere=${encodeURIComponent(c.subject_code)}&chapitre=${c.id}`}
                                  className={n ? '' : 'empty'} title={`Voir les exercices du chapitre « ${c.title} »`}>
                                  <span>{c.title}</span>
                                  <span className="count" aria-label={`${n} exercice${n > 1 ? 's' : ''}`}>{n}</span>
                                </Link>
                              </li>
                            )
                          })}
                        </ul>
                      </div>
                    ))}
                  </div>
                </details>
              ))}
            </div>
          </div>
        ))}
      </section>
    </>
  )
}
