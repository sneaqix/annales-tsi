import { useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'

// Draws PDF pages (blob: URL) as canvases with pdf.js.
// Safari on iPhone shows only the first page of a PDF in an iframe and ignores #page=, so the app
// draws pages itself. Pages are drawn only when near the screen, and redrawn sharper after a zoom.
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

const MAX_PAGES = 80
const MAX_CANVAS_PX = 2600   // longest canvas side; keeps memory sane on phones

interface PageInfo { n: number; ratio: number }

function PdfPage({ doc, info, zoom, root }: { doc: PDFDocumentProxy; info: PageInfo; zoom: number; root: Element | null }) {
  const holder = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const drawn = useRef<number | null>(null)

  useEffect(() => {
    const el = holder.current
    if (!el) return
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { root, rootMargin: '150% 50%' })
    io.observe(el)
    return () => io.disconnect()
  }, [root])

  useEffect(() => {
    const el = holder.current
    if (!el || !visible || drawn.current === zoom) return
    let cancelled = false
    let task: { cancel: () => void } | null = null
    ;(async () => {
      const page = await doc.getPage(info.n)
      if (cancelled) return
      const base = page.getViewport({ scale: 1 })
      const cssWidth = el.clientWidth || window.innerWidth
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      const scale = Math.min((cssWidth * ratio) / base.width, MAX_CANVAS_PX / Math.max(base.width, base.height))
      const viewport = page.getViewport({ scale })
      const canvas = document.createElement('canvas')
      canvas.width = Math.floor(viewport.width)
      canvas.height = Math.floor(viewport.height)
      const t = page.render({ canvas, viewport })
      task = t
      await t.promise
      if (cancelled) return
      el.querySelector('canvas')?.remove()
      el.append(canvas)
      drawn.current = zoom
    })().catch(() => { /* cancelled or broken page: keep the white placeholder */ })
    return () => { cancelled = true; task?.cancel() }
  }, [doc, info.n, zoom, visible])

  return <div ref={holder} className="pdf-page" style={{ aspectRatio: String(info.ratio) }} aria-label={`Page ${info.n}`} />
}

export function PdfPages({ url, from, to, page, zoom = 1, root = null }: {
  url: string; from?: number; to?: number; page?: number
  /** Zoom used for drawing; the caller scales the layout itself. */
  zoom?: number
  /** Scrolling element, for lazy drawing and for scrolling to `page`. */
  root?: Element | null
}) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [pages, setPages] = useState<PageInfo[]>([])
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    let destroy: (() => void) | null = null
    setDoc(null); setPages([]); setError(null)
    ;(async () => {
      const pdfjs = await loadPdfJs()
      const task = pdfjs.getDocument({ url })
      destroy = () => { task.destroy() }
      const d = await task.promise
      const first = Math.min(Math.max(1, from ?? 1), d.numPages)
      const last = Math.min(to !== undefined ? Math.max(first, to) : d.numPages, d.numPages, first + MAX_PAGES - 1)
      const list: PageInfo[] = []
      for (let n = first; n <= last; n++) {
        const v = (await d.getPage(n)).getViewport({ scale: 1 })
        list.push({ n, ratio: v.width / v.height })
      }
      if (cancelled) return
      setDoc(d); setPages(list)
    })().catch((e) => { if (!cancelled) setError(`Impossible d’afficher le PDF : ${e?.message ?? e}`) })
    return () => { cancelled = true; destroy?.() }
  }, [url, from, to])

  // Jump to the requested page once the placeholders exist.
  useEffect(() => {
    if (!page || !pages.length || !box.current) return
    const target = box.current.querySelector(`[data-page="${page}"]`) as HTMLElement | null
    if (target && root) root.scrollTop += target.getBoundingClientRect().top - root.getBoundingClientRect().top
  }, [pages, page, root])

  if (error) return <p className="status error">{error}</p>
  if (!doc) return <p className="status">Chargement des pages…</p>
  const ranged = from !== undefined
  return (
    <div className="pdf-pages" ref={box}>
      {pages.map((p) => (
        <div key={p.n} data-page={p.n}>
          {(ranged || pages.length > 1) && <p className="legend">Page {p.n}</p>}
          <PdfPage doc={doc} info={p} zoom={zoom} root={root} />
        </div>
      ))}
    </div>
  )
}
