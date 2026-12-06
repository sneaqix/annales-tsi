// Rows of the database tables used by the site.

export interface Bank { code: string; name: string; default_used_by: string[] }

export interface Exam {
  id: number
  bank_code: string
  year: number
  subject_code: string
  epreuve_key: string
  epreuve_label: string
  kind: 'written' | 'oral'
  duration_minutes: number | null
  used_by: string[]
  source_url: string | null
  local_pdf_path: string | null
  local_report_path: string | null
  report_source_url: string | null
  split: boolean
}

export interface DocumentRow {
  id: number
  exam_id: number | null
  kind: 'solution' | 'report' | 'subject' | 'other'
  title: string
  source: string
  author: string | null
  source_url: string | null
  visibility: 'shared' | 'private'
  owner_id: string | null
  size_bytes: number | null
  created_at: string
}

export const SOURCE_LABELS: Record<string, string> = {
  official: 'Officiel',
  ups: 'UPS',
  upsti: 'UPSTI',
  prof: 'Professeur',
  doc_solus: 'Doc Solus (payant)',
  cahier_de_prepa: 'cahier-de-prepa',
  me: 'Moi',
  other: 'Autre',
  claude: 'Claude',
}

export const KIND_LABELS: Record<DocumentRow['kind'], string> = {
  solution: 'Corrigé',
  report: 'Rapport',
  subject: 'Sujet',
  other: 'Autre',
}
