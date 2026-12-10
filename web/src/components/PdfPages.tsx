import { useEffect, useRef, useState } from 'react'

// Renders a page range of a PDF (blob: URL) as canvases with pdf.js.
// Used on phones, where Safari shows only the first page of a PDF in an iframe and ignores #page=.
// pdf.js is loaded on demand so it never weighs on the rest of the site.

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs')
let pdfjsPromise: Promise<PdfJs> | null = null
function loadPdfJs(): Promise<PdfJs> {
  pdfjsPromise ??= Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ]).then(([pdfjs, worker]) => {
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default
    return pdfjs
  })
  return pdfjsPromise
}

export function PdfPages({ url, from, to }: { url: string; from: number; to: number }) {
  const box = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<string | null>('Chargement des pages…')

  useEffect(() => {
    let cancelled = false
    const host = box.current
    if (!host) return
    host.replaceChildren()
    setStatus('Chargement des pages…')
    let destroy: (() => void) | null = null
    ;(async () => {
      const pdfjs = await loadPdfJs()
      const task = pdfjs.getDocument({ url })
      destroy = () => { task.destroy() }
      const doc = await task.promise
      const first = Math.min(Math.max(1, from), doc.numPages)
      const last = Math.min(Math.max(first, to), doc.numPages, first + 14)
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      for (let n = first; n <= last && !cancelled; n++) {
        const page = await doc.getPage(n)
        const width = host.clientWidth || window.innerWidth
        const base = page.getViewport({ scale: 1 })
        const viewport = page.getViewport({ scale: (width / base.width) * ratio })
        const canvas = document.createElement('canvas')
        canvas.width = Math.floor(viewport.width)
        canvas.height = Math.floor(viewport.height)
        canvas.setAttribute('aria-label', `Page ${n}`)
        const label = document.createElement('p')
        label.className = 'legend'
        label.textContent = `Page ${n}`
        host.append(label, canvas)
        await page.render({ canvas, viewport }).promise
        if (n === first && !cancelled) setStatus(null)
      }
    })().catch((e) => { if (!cancelled) setStatus(`Impossible d’afficher le PDF : ${e?.message ?? e}`) })
    return () => { cancelled = true; destroy?.() }
  }, [url, from, to])

  return (
    <div className="pdf-pages">
      {status && <p className="status">{status}</p>}
      <div ref={box} />
    </div>
  )
}
