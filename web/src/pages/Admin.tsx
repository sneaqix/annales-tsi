import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { openPdf, uploadDocument, useFileServerState, type UploadParams } from '../lib/fileServer'
import { supabase } from '../lib/supabase'
import { OldPapersImport } from './OldPapersImport'
import { cellLabel, epreuveColumns } from '../lib/epreuveColumns'
import { KIND_LABELS, SOURCE_LABELS, type Bank, type DocumentRow, type Exam, type Job } from '../lib/types'

// Admin page: collected papers (bank x year x paper) and manual import of documents.

type ExStats = Record<number, { total: number; validated: number }>

const activeJob = (jobs: Job[], key: 'exam_id' | 'document_id', id: number) =>
  jobs.find((j) => Number(j.payload[key]) === id && (j.status === 'queued' || j.status === 'running'))

async function queueExtract(payload: Record<string, unknown>): Promise<string | null> {
  const { error } = await supabase.from('jobs').insert({ type: 'extract', payload })
  if (!error) return null
  return /duplicate|unique/i.test(error.message) ? 'Déjà en file.' : error.message
}

// Placeholder line left where a figure goes by extractions made before figures were cropped.
const FIGURE_PLACEHOLDER = /^>[ \t]*\*\*\[[^\]\n]+\]\*\*/m
// First worker version that crops figures and runs {"figures_only": true} jobs.
const FIGURES_WORKER_VERSION = 4
// First worker version that reads app_settings.extract_now (papers to extract right away).
const NOW_WORKER_VERSION = 6

type Window = { start_hour: number; end_hour: number; per_night: number; timezone?: string }
// Older workers (before v6) only follow the night window. To extract N queued papers right away for
// them, the window is opened from the current hour, and put back once N papers have been taken.
type Boost = { window: Window; target: number; since: string }

// fr-FR formats the hour as "14 h": read the hour part only.
const hourIn = (tz: string) => Number(new Intl.DateTimeFormat('fr-FR', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' })
  .formatToParts(new Date()).find((p) => p.type === 'hour')?.value)
/** The night window opened from the current hour until its usual end. */
const openWindow = (night: Window): Window => {
  const h = hourIn(night.timezone ?? 'Europe/Paris')
  return { ...night, start_hour: h, end_hour: h === night.end_hour ? (h + 1) % 24 : night.end_hour }
}

const IMPORT_SOURCES = ['ups', 'upsti', 'prof', 'cahier_de_prepa', 'doc_solus', 'me', 'other'] as const

// Supabase returns at most 1000 rows per request: read the exercises page by page so the
// per-exam counts stay right once the base grows past that.
async function fetchAllExerciseStatuses() {
  const page = 1000
  const rows: { exam_id: number; status: string }[] = []
  for (let from = 0; ; from += page) {
    const r = await supabase.from('exercises').select('exam_id, status').order('id').range(from, from + page - 1)
    if (r.error) return { data: null, error: r.error }
    rows.push(...(r.data as typeof rows))
    if (r.data.length < page) return { data: rows, error: null }
  }
}

function useAdminData() {
  const [banks, setBanks] = useState<Bank[]>([])
  const [exams, setExams] = useState<Exam[]>([])
  const [docs, setDocs] = useState<DocumentRow[]>([])
  const [exStats, setExStats] = useState<ExStats>({})
  const [jobs, setJobs] = useState<Job[]>([])
  const [error, setError] = useState<string | null>(null)
  const reload = useCallback(async () => {
    const [b, e, d, x, j] = await Promise.all([
      supabase.from('banks').select('*').order('code'),
      supabase.from('exams').select('*').order('year', { ascending: false }).order('epreuve_key'),
      supabase.from('documents').select('*').order('created_at', { ascending: false }),
      fetchAllExerciseStatuses(),
      supabase.from('jobs').select('*').eq('type', 'extract').order('id', { ascending: false }).limit(200),
    ])
    const err = b.error || e.error || d.error || x.error || j.error
    if (err) { setError(err.message); return }
    const stats: ExStats = {}
    for (const r of x.data as { exam_id: number; status: string }[]) {
      stats[r.exam_id] ??= { total: 0, validated: 0 }
      stats[r.exam_id].total++
      if (r.status === 'validated') stats[r.exam_id].validated++
    }
    setBanks(b.data as Bank[]); setExams(e.data as Exam[]); setDocs(d.data as DocumentRow[]); setExStats(stats); setJobs(j.data as Job[])
  }, [])
  useEffect(() => {
    reload()
    const t = setInterval(reload, 20_000)   // follow the worker while the page is open
    return () => clearInterval(t)
  }, [reload])
  return { banks, exams, docs, exStats, jobs, error, reload }
}

function PdfButton({ path, label, disabled }: { path: string; label: string; disabled?: boolean }) {
  const [err, setErr] = useState<string | null>(null)
  return (
    <button type="button" className="ghost small" disabled={disabled} title={err ?? undefined}
      onClick={() => { setErr(null); openPdf(path).catch((e) => { setErr(e.message); alert(e.message) }) }}>
      {label}
    </button>
  )
}

function Coverage({ banks, exams, docs, pcOnline, exStats, jobs, onChange }: { banks: Bank[]; exams: Exam[]; docs: DocumentRow[]; pcOnline: boolean; exStats: ExStats; jobs: Job[]; onChange: () => void }) {
  return (
    <>
      {banks.map((bank) => {
        const list = exams.filter((e) => e.bank_code === bank.code)
        const { columns, find } = epreuveColumns(list)
        const years = [...new Set(list.map((e) => e.year))].sort((a, b) => b - a)
        if (!list.length) return null
        return (
          <section className="panel" key={bank.code}>
            <h2>{bank.name}</h2>
            <p className="legend">Utilisé par : {bank.default_used_by.join(', ')}</p>
            <div className="table-wrap">
              <table className="coverage">
                <thead>
                  <tr><th>Année</th>{columns.map((c) => <th key={c.id}>{c.label}</th>)}</tr>
                </thead>
                <tbody>
                  {years.map((y) => (
                    <tr key={y}>
                      <th>{y}</th>
                      {columns.map((c) => {
                        const ex = find(y, c.id)
                        if (!ex) return <td key={c.id} className="missing">—</td>
                        const name = cellLabel(ex, c)
                        const n = docs.filter((d) => d.exam_id === ex.id && d.kind === 'solution').length
                        return (
                          <td key={c.id}>
                            <div className="cell">
                              {name && <span className="tag name">{name}</span>}
                              {ex.local_pdf_path
                                ? <PdfButton path={`/files/exam/${ex.id}/subject`} label="Sujet" disabled={!pcOnline} />
                                : <span className="tag missing">pas de sujet</span>}
                              {ex.local_report_path
                                ? <PdfButton path={`/files/exam/${ex.id}/report`} label="Rapport" disabled={!pcOnline} />
                                : <span className="tag missing">pas de rapport</span>}
                              <span className={'tag ' + (n ? 'ok' : 'missing')}>{n ? `${n} corrigé${n > 1 ? 's' : ''}` : 'pas de corrigé'}</span>
                              <ExtractState exam={ex} stats={exStats[ex.id]} job={activeJob(jobs, 'exam_id', ex.id)} onChange={onChange} />
                              {ex.duration_minutes && <span className="tag">{Math.floor(ex.duration_minutes / 60)} h{ex.duration_minutes % 60 ? String(ex.duration_minutes % 60).padStart(2, '0') : ''}</span>}
                            </div>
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

function ExtractState({ exam, stats, job, onChange }: { exam: Exam; stats?: { total: number; validated: number }; job?: Job; onChange: () => void }) {
  if (stats?.total && job?.payload.figures_only) return <span className="tag">{job.status === 'running' ? 'schémas en cours…' : 'schémas en file'}</span>
  if (stats?.total) {
    const done = stats.validated === stats.total
    return <Link className={'tag link ' + (done ? 'ok' : 'warn')} to={`/admin/valider/${exam.id}`}>{done ? `${stats.total} exos validés` : `valider ${stats.total - stats.validated}/${stats.total}`}</Link>
  }
  if (job) return <span className="tag">{job.status === 'running' ? 'extraction en cours…' : (job.payload.now ? 'en file (maintenant)' : 'en file (nuit)')}</span>
  if (!exam.local_pdf_path) return null
  return (
    <button type="button" className="ghost small" title="Extraire ce sujet sans attendre la nuit"
      onClick={async () => { const e = await queueExtract({ exam_id: exam.id, now: true }); if (e) alert(e); onChange() }}>
      Extraire
    </button>
  )
}

function ExtractionPanel({ exams, exStats, jobs, onChange }: { exams: Exam[]; exStats: ExStats; jobs: Job[]; onChange: () => void }) {
  const [hb, setHb] = useState<{ at: string; model: string; busy: boolean; paused_until: string | null; version?: string } | null>(null)
  const [withPlaceholders, setWithPlaceholders] = useState<Set<number>>(new Set())
  const [win, setWin] = useState<Window | null>(null)
  const [boost, setBoost] = useState<Boost | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [nowLeft, setNowLeft] = useState(0)
  const [nowCount, setNowCount] = useState('3')
  const [nowBusy, setNowBusy] = useState(false)
  useEffect(() => {
    supabase.from('app_settings').select('key, value').in('key', ['worker_heartbeat', 'extract_window', 'extract_now', 'extract_boost']).then(({ data }) => {
      setBoost(null)
      for (const r of data ?? []) {
        if (r.key === 'extract_boost' && r.value?.window) setBoost(r.value)
        if (r.key === 'worker_heartbeat') setHb(r.value)
        if (r.key === 'extract_window') setWin(r.value)
        if (r.key === 'extract_now') setNowLeft(Math.max(0, Number(r.value?.remaining) || 0))
      }
    })
  }, [jobs])
  // Exams whose exercises still have figure placeholder lines (extracted before figures existed).
  const figureJobsDone = jobs.filter((j) => j.payload.figures_only && j.status === 'done').length
  useEffect(() => {
    supabase.from('exercises').select('exam_id, statement_latex').then(({ data }) => {
      setWithPlaceholders(new Set((data ?? []).filter((r) => FIGURE_PLACEHOLDER.test(r.statement_latex)).map((r) => r.exam_id as number)))
    })
  }, [figureJobsDone])
  const alive = hb && Date.now() - new Date(hb.at).getTime() < 3 * 60_000
  const figuresReady = Number(hb?.version ?? 0) >= FIGURES_WORKER_VERSION
  // An exam already tried once is not offered again (its leftover lines had no matching drawing).
  const figuresTried = new Set(jobs.filter((j) => j.payload.figures_only && j.status === 'done').map((j) => Number(j.payload.exam_id)))
  const figurePending = exams.filter((e) => e.local_pdf_path && withPlaceholders.has(e.id) && !figuresTried.has(e.id) && !activeJob(jobs, 'exam_id', e.id))
  const pending = exams.filter((e) => e.local_pdf_path && !exStats[e.id]?.total && !activeJob(jobs, 'exam_id', e.id))
  const queued = jobs.filter((j) => j.status === 'queued').length
  // Papers that can be extracted right away: night jobs already queued (worker v6 reads the request),
  // then papers not queued yet (a {"now": true} job, any worker version).
  const nowReady = Number(hb?.version ?? 0) >= NOW_WORKER_VERSION
  const nightQueued = jobs.filter((j) => j.status === 'queued' && !j.payload.now).length
  // Papers taken by the worker since the window was opened for an older worker.
  const boostTaken = boost ? jobs.filter((j) => j.type === 'extract' && !j.payload.now && j.status !== 'queued' && Date.parse(j.updated_at) >= Date.parse(boost.since)).length : 0
  const boostLeft = boost ? Math.max(0, boost.target - boostTaken) : 0
  const nowAvailable = Math.max(0, nightQueued - (nowReady ? nowLeft : boostLeft)) + pending.length
  const shownWin = boost?.window ?? win

  // Put the night window back once the worker has taken the papers asked for (or on cancel). The
  // N-th paper is claimed before it is extracted, so the worker stops right after it.
  async function endBoost() {
    if (!boost) return
    await supabase.from('app_settings').upsert({ key: 'extract_window', value: boost.window })
    await supabase.from('app_settings').delete().eq('key', 'extract_boost')
    setBoost(null)
  }
  // A window saved without a start hour (first version of this page) is opened again.
  useEffect(() => {
    if (boost && win && !Number.isFinite(win.start_hour)) {
      supabase.from('app_settings').upsert({ key: 'extract_window', value: openWindow(boost.window) }).then(onChange)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boost, win])
  useEffect(() => {
    if (boost && jobs.length && (boostLeft === 0 || nightQueued === 0)) endBoost().then(onChange)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boost, boostLeft, nightQueued, jobs.length])
  const recent = jobs.filter((j) => j.status !== 'queued').slice(0, 12)
  const label = (j: Job) => {
    const e = exams.find((x) => x.id === Number(j.payload.exam_id ?? j.result?.exam_id))
    const base = e ? `${e.bank_code === 'ccinp' ? 'CCINP' : 'Centrale'} ${e.year} · ${e.epreuve_label}` : `tâche ${j.id}`
    if (j.payload.figures_only) return `Schémas · ${base}`
    return j.payload.document_id ? `Corrigé · ${base}` : base
  }

  async function queueFigures() {
    if (!confirm(`Ajouter les schémas à ${figurePending.length} sujet(s) déjà extrait(s) ? Ils seront traités la nuit. Seules les lignes « [Figure …] » des énoncés changent, même pour les exercices validés.`)) return
    let n = 0
    for (const e of figurePending) if (!(await queueExtract({ exam_id: e.id, figures_only: true }))) n++
    setMsg(`${n} sujet(s) mis en file pour les schémas.`)
    onChange()
  }

  async function extractNow() {
    const n = Math.min(Math.max(1, Math.floor(Number(nowCount) || 0)), nowAvailable)
    if (!n) return
    if (!confirm(`Extraire ${n} sujet(s) tout de suite, sans attendre la nuit ? Chaque sujet prend quelques minutes sur l’abonnement Claude.`)) return
    setNowBusy(true)
    let left = n
    // 1. Night jobs already queued: the worker takes them now, oldest first.
    const fromQueue = Math.min(left, Math.max(0, nightQueued - (nowReady ? nowLeft : boostLeft)))
    if (fromQueue && nowReady) {
      const { error } = await supabase.from('app_settings').upsert({ key: 'extract_now', value: { remaining: nowLeft + fromQueue, at: new Date().toISOString() } })
      if (error) { alert(error.message); setNowBusy(false); return }
    } else if (fromQueue && win) {
      // Older worker: open the night window from this hour until its usual end.
      const night = boost?.window ?? win
      const value: Boost = boost ? { ...boost, target: boost.target + fromQueue } : { window: night, target: fromQueue, since: new Date().toISOString() }
      const b = await supabase.from('app_settings').upsert({ key: 'extract_boost', value })
      const w = b.error ? b : await supabase.from('app_settings').upsert({ key: 'extract_window', value: openWindow(night) })
      if (w.error) { alert(w.error.message); setNowBusy(false); return }
    }
    left -= fromQueue
    // 2. Papers not queued yet: queued with {"now": true}.
    let added = 0
    for (const e of pending.slice(0, left)) if (!(await queueExtract({ exam_id: e.id, now: true }))) added++
    setNowBusy(false)
    setMsg(`${fromQueue + added} sujet(s) à extraire tout de suite.`)
    onChange()
  }

  async function cancelNow() {
    if (boost) await endBoost()
    const { error } = await supabase.from('app_settings').upsert({ key: 'extract_now', value: { remaining: 0, at: new Date().toISOString() } })
    if (error) alert(error.message)
    onChange()
  }

  async function queueAll() {
    if (!confirm(`Mettre en file ${pending.length} sujet(s) ? Ils seront traités la nuit, ${win?.per_night ?? 6} par nuit.`)) return
    let n = 0
    for (const e of pending) if (!(await queueExtract({ exam_id: e.id }))) n++
    setMsg(`${n} sujet(s) mis en file.`)
    onChange()
  }

  return (
    <section className="panel">
      <h2>Extraction</h2>
      <p className="sub">
        Worker : {alive ? <strong className="ok-text">en ligne</strong> : <strong className="error-text">hors ligne</strong>}
        {hb && <> · modèle {hb.model}{hb.busy ? ' · au travail' : ''}{hb.paused_until ? ` · en pause (limite d’abonnement) jusqu’à ${new Date(hb.paused_until).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}` : ''}</>}
      </p>
      {shownWin && <p className="legend">La nuit de {shownWin.start_hour} h à {shownWin.end_hour} h, {shownWin.per_night} sujets au plus. Le bouton « Extraire » d’un sujet passe tout de suite.</p>}
      <div className="row-actions">
        <button type="button" className="primary small" disabled={!pending.length} onClick={queueAll}>
          Mettre en file les sujets non extraits ({pending.length})
        </button>
        <span className="legend">{queued} en file{msg ? ` · ${msg}` : ''}</span>
      </div>
      <div className="row-actions extract-now">
        <label className="legend" htmlFor="extract-now-count">Extraire tout de suite</label>
        <input id="extract-now-count" type="number" inputMode="numeric" min={1} max={Math.max(1, nowAvailable)}
          value={nowCount} onChange={(e) => setNowCount(e.target.value)} disabled={!nowAvailable || nowBusy} />
        <span className="legend">sujet(s)</span>
        <button type="button" className="primary small" disabled={!nowAvailable || nowBusy || !(Number(nowCount) >= 1)} onClick={extractNow}>
          {nowBusy ? 'Envoi…' : 'Lancer'}
        </button>
        <span className="legend">
          {nowAvailable ? `${nowAvailable} disponible(s)` : 'aucun sujet en attente'}
          {(nowReady ? nowLeft : boostLeft) > 0 && <> · {nowReady ? nowLeft : boostLeft} en attente du PC{!nowReady && ' (garde cette page ouverte jusqu’à ce que le dernier démarre)'} · <button type="button" className="link-button" onClick={cancelNow}>annuler</button></>}
        </span>
      </div>
      {(figurePending.length > 0 || !figuresReady) && (
        <div className="row-actions">
          <button type="button" className="ghost small" disabled={!figurePending.length || !figuresReady} onClick={queueFigures}>
            Ajouter les schémas aux sujets déjà extraits ({figurePending.length})
          </button>
          {!figuresReady && hb && <span className="legend">Le PC n’a pas encore la mise à jour des schémas (worker v{hb.version ?? '?'}, il faut la v{FIGURES_WORKER_VERSION}).</span>}
        </div>
      )}
      {recent.length > 0 && <p className="legend">Les {recent.length} dernières extractions. Tous les sujets à valider sont dans « À valider » plus bas.</p>}
      {recent.length > 0 && (
        <ul className="job-list">
          {recent.map((j) => {
            const r = j.result ?? {}
            return (
              <li key={j.id} className={j.status}>
                <div>
                  <strong>{label(j)}</strong>
                  <span className="legend">
                    {j.status === 'done' && r.kind === 'figures' && `${r.figures} schéma(s) placé(s) pour ${r.placeholders} emplacement(s)${r.model ? ` · ${Math.round(Number(r.duration_ms) / 1000)} s · ${r.model}` : ''}`}
                    {j.status === 'done' && r.kind !== 'figures' && `${r.exercises ?? r.solutions} ${r.kind === 'solution' ? 'corrigé(s)' : 'exercice(s)'} · ${Math.round(Number(r.duration_ms) / 1000)} s · ${r.model} · ≈ ${Number(r.cost_usd ?? 0).toFixed(2)} $ équivalent API${Number(r.images) ? ` · ${r.images} image(s)` : ''}${Number(r.figures) ? ` · ${r.figures} schéma(s)` : ''}`}
                    {j.status === 'running' && 'en cours…'}
                    {j.status === 'error' && `échec : ${j.error}`}
                    {' · '}{new Date(j.updated_at).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                  </span>
                  {j.status === 'done' && typeof r.notes === 'string' && r.notes.trim() && (
                    <details className="notes"><summary>Remarques de Claude</summary><p>{r.notes}</p></details>
                  )}
                </div>
                {j.status === 'done' && r.exam_id ? <ValidateLink examId={Number(r.exam_id)} stats={exStats[Number(r.exam_id)]} /> : null}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

// Every exam that still has draft exercises, whatever the age of its extraction job.
function ToValidate({ exams, exStats }: { exams: Exam[]; exStats: ExStats }) {
  const todo = exams.filter((e) => { const s = exStats[e.id]; return s && s.validated < s.total })
  if (!todo.length) return null
  const drafts = todo.reduce((n, e) => n + exStats[e.id].total - exStats[e.id].validated, 0)
  return (
    <details className="panel fold">
      <summary><h2>À valider ({todo.length} sujets · {drafts} exercices)</h2></summary>
      <ul className="job-list">
        {todo.map((e) => (
          <li key={e.id}>
            <div><strong>{e.bank_code === 'ccinp' ? 'CCINP' : 'Centrale'} {e.year} · {e.epreuve_label}</strong></div>
            <ValidateLink examId={e.id} stats={exStats[e.id]} />
          </li>
        ))}
      </ul>
    </details>
  )
}

// Job history entry: only offer « Valider » while some exercises of that exam are still drafts.
function ValidateLink({ examId, stats }: { examId: number; stats?: { total: number; validated: number } }) {
  const to = `/admin/valider/${examId}`
  if (!stats?.total) return <Link className="button ghost small" to={to}>Voir</Link>
  if (stats.validated === stats.total) return <Link className="tag link ok" to={to}>validé ✓</Link>
  return <Link className="button ghost small" to={to}>Valider {stats.total - stats.validated}/{stats.total}</Link>
}

function ImportForm({ banks, exams, onDone, pcOnline }: { banks: Bank[]; exams: Exam[]; onDone: () => void; pcOnline: boolean }) {
  const [bank, setBank] = useState('')
  const [year, setYear] = useState('')
  const [examId, setExamId] = useState('')
  const [kind, setKind] = useState<UploadParams['kind']>('solution')
  const [source, setSource] = useState('')
  const [author, setAuthor] = useState('')
  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')
  const [visibility, setVisibility] = useState<'shared' | 'private'>('shared')
  const [file, setFile] = useState<File | null>(null)
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)

  const years = useMemo(() => [...new Set(exams.filter((e) => e.bank_code === bank).map((e) => e.year))].sort((a, b) => b - a), [exams, bank])
  const papers = exams.filter((e) => e.bank_code === bank && String(e.year) === year)
  const paid = source === 'doc_solus'
  const effectiveVisibility = paid ? 'private' : visibility
  const autoTitle = `${KIND_LABELS[kind]}${source ? ' ' + (SOURCE_LABELS[source] ?? source).replace(' (payant)', '') : ''}${author ? ' — ' + author : ''}`

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!file) return setStatus({ text: 'Choisis un fichier PDF.', error: true })
    if (!author.trim() && !url.trim()) return setStatus({ text: 'Indique l’auteur ou l’adresse de la source.', error: true })
    setBusy(true)
    setStatus({ text: `Envoi de ${(file.size / 1e6).toFixed(1)} Mo…` })
    try {
      const doc = await uploadDocument({
        exam_id: Number(examId), kind, title: title.trim() || autoTitle, source,
        author: author.trim() || undefined, source_url: url.trim() || undefined, visibility: effectiveVisibility,
      }, file)
      setStatus({ text: `Importé (${doc.visibility === 'private' ? 'privé' : 'partagé'}).` })
      setFile(null); setTitle('')
      ;(document.getElementById('imp-file') as HTMLInputElement).value = ''
      onDone()
    } catch (err) {
      setStatus({ text: (err as Error).message, error: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="panel form" onSubmit={submit}>
      <h2>Importer un document</h2>
      <p className="legend">Corrigé trouvé ailleurs (UPS, UPSTI, cahier-de-prepa…). La source est affichée sous chaque exercice.</p>
      <div className="grid3">
        <div>
          <label htmlFor="imp-bank">Banque</label>
          <select id="imp-bank" value={bank} onChange={(e) => { setBank(e.target.value); setYear(''); setExamId('') }} required>
            <option value="">—</option>
            {banks.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="imp-year">Année</label>
          <select id="imp-year" value={year} onChange={(e) => { setYear(e.target.value); setExamId('') }} required disabled={!bank}>
            <option value="">—</option>
            {years.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="imp-exam">Épreuve</label>
          <select id="imp-exam" value={examId} onChange={(e) => setExamId(e.target.value)} required disabled={!year}>
            <option value="">—</option>
            {papers.map((p) => <option key={p.id} value={p.id}>{p.epreuve_label}</option>)}
          </select>
        </div>
      </div>
      <div className="grid3">
        <div>
          <label htmlFor="imp-kind">Type</label>
          <select id="imp-kind" value={kind} onChange={(e) => setKind(e.target.value as UploadParams['kind'])}>
            {(Object.keys(KIND_LABELS) as UploadParams['kind'][]).map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="imp-source">Source</label>
          <select id="imp-source" value={source} onChange={(e) => setSource(e.target.value)} required>
            <option value="">—</option>
            {IMPORT_SOURCES.map((s) => <option key={s} value={s}>{SOURCE_LABELS[s]}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="imp-vis">Visibilité</label>
          <select id="imp-vis" value={effectiveVisibility} disabled={paid}
            onChange={(e) => setVisibility(e.target.value as 'shared' | 'private')}>
            <option value="shared">Partagé avec tous</option>
            <option value="private">Privé (moi seul)</option>
          </select>
        </div>
      </div>
      {paid && <p className="legend warn">Document payant : il reste privé, visible par toi seul.</p>}
      <label htmlFor="imp-author">Auteur</label>
      <input id="imp-author" type="text" value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="ex. M. Dupont, lycée Eiffel" />
      <label htmlFor="imp-url">Adresse de la source</label>
      <input id="imp-url" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" />
      <label htmlFor="imp-title">Titre</label>
      <input id="imp-title" type="text" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={autoTitle} />
      <label htmlFor="imp-file">Fichier PDF</label>
      <input id="imp-file" type="file" accept="application/pdf,.pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} required />
      <p className={'status' + (status?.error ? ' error' : status ? ' ok' : '')} role="status">{status?.text}</p>
      <button className="primary" type="submit" disabled={busy || !pcOnline}>
        {pcOnline ? 'Importer' : 'PC hors ligne, réessaie plus tard'}
      </button>
    </form>
  )
}

function DocumentList({ exams, docs, pcOnline, jobs, onChange }: { exams: Exam[]; docs: DocumentRow[]; pcOnline: boolean; jobs: Job[]; onChange: () => void }) {
  if (!docs.length) return null
  const examLabel = (id: number | null) => {
    const e = exams.find((x) => x.id === id)
    return e ? `${e.bank_code === 'ccinp' ? 'CCINP' : 'Centrale'} ${e.year} · ${e.epreuve_label}` : '—'
  }
  return (
    <details className="panel fold">
      <summary><h2>Documents rattachés ({docs.length})</h2></summary>
      <ul className="doc-list">
        {docs.map((d) => (
          <li key={d.id}>
            <div>
              <strong>{d.title}</strong>
              <span className="legend">
                {examLabel(d.exam_id)} · {SOURCE_LABELS[d.source] ?? d.source}{d.author ? ` · ${d.author}` : ''}
                {d.visibility === 'private' ? ' · privé' : ''}
                {d.source_url && <> · <a href={d.source_url} target="_blank" rel="noreferrer">source</a></>}
              </span>
            </div>
            <div className="row-actions">
              {d.kind === 'solution' && (activeJob(jobs, 'document_id', d.id)
                ? <span className="tag">extraction en file</span>
                : <button type="button" className="ghost small" title="Découper ce corrigé et le rattacher aux exercices"
                    onClick={async () => { const e = await queueExtract({ document_id: d.id, now: true }); if (e) alert(e); onChange() }}>Extraire</button>)}
              <PdfButton path={`/files/document/${d.id}`} label="Ouvrir" disabled={!pcOnline} />
            </div>
          </li>
        ))}
      </ul>
    </details>
  )
}

export function Admin() {
  const { banks, exams, docs, exStats, jobs, error, reload } = useAdminData()
  const pc = useFileServerState()
  const pcOnline = pc === 'online'
  const withPdf = exams.filter((e) => e.local_pdf_path).length
  return (
    <>
      <section className="summary">
        <div>
          <p className="date">Administration</p>
          <p className="big"><strong>{withPdf}</strong> sujets · <strong>{exams.filter((e) => e.local_report_path).length}</strong> rapports · <strong>{docs.length}</strong> documents</p>
        </div>
        <span className={'chip ' + (pcOnline ? 'ok' : pc === 'offline' ? 'error' : '')}>{pcOnline ? 'PC en ligne' : pc === 'offline' ? 'PC hors ligne' : 'PC : vérification…'}</span>
      </section>
      {error && <p className="status error">{error}</p>}
      <ExtractionPanel exams={exams} exStats={exStats} jobs={jobs} onChange={reload} />
      <ToValidate exams={exams} exStats={exStats} />
      <ImportForm banks={banks} exams={exams} onDone={reload} pcOnline={pcOnline} />
      <OldPapersImport banks={banks} exams={exams} pcOnline={pcOnline} onDone={reload} />
      <DocumentList exams={exams} docs={docs} pcOnline={pcOnline} jobs={jobs} onChange={reload} />
      <Coverage banks={banks} exams={exams} docs={docs} pcOnline={pcOnline} exStats={exStats} jobs={jobs} onChange={reload} />
    </>
  )
}
