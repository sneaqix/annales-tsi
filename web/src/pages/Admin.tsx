import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { openPdf, uploadDocument, useFileServerState, type UploadParams } from '../lib/fileServer'
import { supabase } from '../lib/supabase'
import { KIND_LABELS, SOURCE_LABELS, type Bank, type DocumentRow, type Exam } from '../lib/types'

// Admin page: collected papers (bank x year x paper) and manual import of documents.

const IMPORT_SOURCES = ['ups', 'upsti', 'prof', 'cahier_de_prepa', 'doc_solus', 'me', 'other'] as const

function useAdminData() {
  const [banks, setBanks] = useState<Bank[]>([])
  const [exams, setExams] = useState<Exam[]>([])
  const [docs, setDocs] = useState<DocumentRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const reload = useCallback(async () => {
    const [b, e, d] = await Promise.all([
      supabase.from('banks').select('*').order('code'),
      supabase.from('exams').select('*').order('year', { ascending: false }).order('epreuve_key'),
      supabase.from('documents').select('*').order('created_at', { ascending: false }),
    ])
    const err = b.error || e.error || d.error
    if (err) { setError(err.message); return }
    setBanks(b.data as Bank[]); setExams(e.data as Exam[]); setDocs(d.data as DocumentRow[])
  }, [])
  useEffect(() => { reload() }, [reload])
  return { banks, exams, docs, error, reload }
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

function Coverage({ banks, exams, docs, pcOnline }: { banks: Bank[]; exams: Exam[]; docs: DocumentRow[]; pcOnline: boolean }) {
  return (
    <>
      {banks.map((bank) => {
        const list = exams.filter((e) => e.bank_code === bank.code)
        const keys = [...new Set(list.map((e) => e.epreuve_key))].sort()
        const years = [...new Set(list.map((e) => e.year))].sort((a, b) => b - a)
        if (!list.length) return null
        return (
          <section className="panel" key={bank.code}>
            <h2>{bank.name}</h2>
            <p className="legend">Utilisé par : {bank.default_used_by.join(', ')}</p>
            <div className="table-wrap">
              <table className="coverage">
                <thead>
                  <tr><th>Année</th>{keys.map((k) => <th key={k}>{list.find((e) => e.epreuve_key === k)?.epreuve_label ?? k}</th>)}</tr>
                </thead>
                <tbody>
                  {years.map((y) => (
                    <tr key={y}>
                      <th>{y}</th>
                      {keys.map((k) => {
                        const ex = list.find((e) => e.year === y && e.epreuve_key === k)
                        if (!ex) return <td key={k} className="missing">—</td>
                        const n = docs.filter((d) => d.exam_id === ex.id && d.kind === 'solution').length
                        return (
                          <td key={k}>
                            <div className="cell">
                              {ex.local_pdf_path
                                ? <PdfButton path={`/files/exam/${ex.id}/subject`} label="Sujet" disabled={!pcOnline} />
                                : <span className="tag missing">pas de sujet</span>}
                              {ex.local_report_path
                                ? <PdfButton path={`/files/exam/${ex.id}/report`} label="Rapport" disabled={!pcOnline} />
                                : <span className="tag missing">pas de rapport</span>}
                              <span className={'tag ' + (n ? 'ok' : 'missing')}>{n ? `${n} corrigé${n > 1 ? 's' : ''}` : 'pas de corrigé'}</span>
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

function DocumentList({ exams, docs, pcOnline }: { exams: Exam[]; docs: DocumentRow[]; pcOnline: boolean }) {
  if (!docs.length) return null
  const examLabel = (id: number | null) => {
    const e = exams.find((x) => x.id === id)
    return e ? `${e.bank_code === 'ccinp' ? 'CCINP' : 'Centrale'} ${e.year} · ${e.epreuve_label}` : '—'
  }
  return (
    <section className="panel">
      <h2>Documents rattachés ({docs.length})</h2>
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
            <PdfButton path={`/files/document/${d.id}`} label="Ouvrir" disabled={!pcOnline} />
          </li>
        ))}
      </ul>
    </section>
  )
}

export function Admin() {
  const { banks, exams, docs, error, reload } = useAdminData()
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
      <ImportForm banks={banks} exams={exams} onDone={reload} pcOnline={pcOnline} />
      <DocumentList exams={exams} docs={docs} pcOnline={pcOnline} />
      <Coverage banks={banks} exams={exams} docs={docs} pcOnline={pcOnline} />
    </>
  )
}
