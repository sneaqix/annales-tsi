import { useSyncExternalStore } from 'react'

// Tiny global store for the in-app PDF viewer (components/PdfViewer.tsx, mounted once in Layout).
// Opening the PDF inside the app keeps a Retour button on screen, even in the home-screen app
// where a new tab would have no way back, and lets the PDF zoom while the site itself does not.

export interface PdfRequest {
  /** File-server route such as `/files/exam/12/subject`, or an already downloaded blob: URL. */
  path?: string
  url?: string
  title?: string
  /** Show only this page range (inclusive). */
  from?: number
  to?: number
  /** Otherwise show the whole file, scrolled to this page. */
  page?: number
}

let current: PdfRequest | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

export function showPdf(req: PdfRequest) { current = req; emit() }
export function closePdf() { current = null; emit() }

export function usePdfRequest(): PdfRequest | null {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l) } },
    () => current,
  )
}
