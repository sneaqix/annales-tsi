import { useState } from 'react'
import { uploadDocument } from '../lib/fileServer'
import { supabase } from '../lib/supabase'
import type { Bank, Exam } from '../lib/types'

// Admin panel: papers older than the official pages (CCINP before 2014, Centrale TSI before 2018),
// downloaded by hand from wikiprepa.fr and dropped here together. Works with the home server as it
// is: the PDF goes through POST /upload/document, then the exam points at the stored file, so the
// worker extracts it like an official paper.

const NAME_RE = /^(ccinp|centrale)_((maths|physique-chimie|physique|chimie)(?:-([12]))?)_tsi_(\d{4})(?:\s*\(\d+\))?\.pdf$/i
const LABELS: Record<string, string> = { maths: 'Mathématiques', physique: 'Physique', chimie: 'Chimie', 'physique-chimie': 'Physique-chimie' }

export interface OldPaper { bank: string; year: number; subject: string; key: string; label: string; url: string }

/** wikiprepa file name (e.g. centrale_maths-1_tsi_2015.pdf) -> paper, or null if not maths/physics. */
export function parseWikiprepaName(name: string): OldPaper | null {
  const m = NAME_RE.exec(name.trim())
  if (!m) return null
  const [, bank, key, base, num, year] = m
  const k = key.toLowerCase()
  return {
    bank: bank.toLowerCase(), year: Number(year), key: k,
    subject: base.toLowerCase() === 'maths' ? 'maths' : 'physique-chimie',
    label: LABELS[base.toLowerCase()] + (num ? ` ${num}` : ''),
    url: `https://wikiprepa.fr/concours/data/${bank.toLowerCase()}_${k}_tsi_${year}.pdf`,
  }
}

type Line = { name: string; text: string; error?: boolean }

export function OldPapersImport({ banks, exams, pcOnline, onDone }: { banks: Bank[]; exams: Exam[]; pcOnline: boolean; onDone: () => void }) {
  const [files, setFiles] = useState<File[]>([])
  const [lines, setLines] = useState<Line[]>([])
  const [busy, setBusy] = useState(false)

  async function importOne(file: File, p: OldPaper): Promise<string> {
    const existing = exams.find((e) => e.bank_code === p.bank && e.year === p.year && e.epreuve_key === p.key && e.kind === 'written')
    if (existing?.local_pdf_path) return 'déjà présent, ignoré'
    let exam = existing
    if (!exam) {
      const usedBy = banks.find((b) => b.code === p.bank)?.default_used_by ?? []
      const { data, error } = await supabase.from('exams').insert({
        bank_code: p.bank, year: p.year, subject_code: p.subject, epreuve_key: p.key, epreuve_label: p.label,
        kind: 'written', used_by: usedBy, source_url: p.url,
        notes: 'Sujet récupéré sur wikiprepa.fr (pas de page officielle pour cette année).',
      }).select('*').single()
      if (error) throw new Error(error.message)
      exam = data as Exam
    }
    const doc = await uploadDocument({
      exam_id: exam.id, kind: 'subject', title: 'Sujet (wikiprepa)', source: 'other', source_url: p.url, visibility: 'shared',
    }, file)
    const { error: e2 } = await supabase.from('exams').update({ local_pdf_path: doc.local_path, source_url: p.url }).eq('id', exam.id)
    if (e2) throw new Error(e2.message)
    const { error: e3 } = await supabase.from('jobs').insert({ type: 'extract', payload: { exam_id: exam.id } })
    if (e3 && !/duplicate|unique/i.test(e3.message)) throw new Error(e3.message)
    return 'importé, en file pour la nuit'
  }

  async function run() {
    setBusy(true)
    const out: Line[] = []
    for (const f of files) {
      const p = parseWikiprepaName(f.name)
      if (!p) { out.push({ name: f.name, text: 'nom non reconnu (maths ou physique wikiprepa attendu), ignoré', error: true }); setLines([...out]); continue }
      try {
        out.push({ name: f.name, text: await importOne(f, p) })
      } catch (e) {
        out.push({ name: f.name, text: (e as Error).message, error: true })
      }
      setLines([...out])
    }
    setBusy(false)
    onDone()
  }

  const recognized = files.filter((f) => parseWikiprepaName(f.name)).length
  return (
    <section className="panel form">
      <h2>Ajouter des sujets anciens</h2>
      <p className="legend">
        Pour les années sans page officielle (CCINP avant 2014, Centrale avant 2018). Télécharge les PDF sur
        {' '}<a href="https://wikiprepa.fr/concours?concours=ccinp&filiere=tsi" target="_blank" rel="noreferrer">wikiprepa CCINP</a> et
        {' '}<a href="https://wikiprepa.fr/concours?concours=centrale&filiere=tsi" target="_blank" rel="noreferrer">wikiprepa Centrale</a>
        {' '}sans les renommer (ex. <code>centrale_maths-1_tsi_2015.pdf</code>), puis choisis-les tous ici. Chaque sujet est créé,
        envoyé au PC et mis en file pour la nuit. Seuls les sujets de maths, physique et chimie sont pris.
      </p>
      <input type="file" multiple accept="application/pdf,.pdf" onChange={(e) => { setFiles([...(e.target.files ?? [])]); setLines([]) }} />
      {files.length > 0 && <p className="legend">{recognized} fichier(s) reconnu(s) sur {files.length}.</p>}
      <button className="primary" type="button" disabled={busy || !pcOnline || !recognized} onClick={run}>
        {!pcOnline ? 'PC hors ligne, réessaie plus tard' : busy ? 'Import en cours…' : `Importer ${recognized} sujet(s)`}
      </button>
      {lines.length > 0 && (
        <ul className="job-list">
          {lines.map((l) => <li key={l.name} className={l.error ? 'error' : 'done'}><div><strong>{l.name}</strong><span className="legend">{l.text}</span></div></li>)}
        </ul>
      )}
    </section>
  )
}
