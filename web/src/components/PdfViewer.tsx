import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { fetchPdfUrl } from '../lib/fileServer'
import { closePdf, usePdfRequest, type PdfRequest } from '../lib/pdfViewer'
import { PdfPages } from './PdfPages'

// Full-screen PDF viewer for the whole app. The Retour bar stays at the top while the pages scroll.
// The site blocks browser zoom on phones (index.html), so the viewer has its own:
// pinch with two fingers, or the − / + buttons.

const MIN_ZOOM = 1
const MAX_ZOOM = 5
const clamp = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z))

export function PdfViewer() {
  const req = usePdfRequest()
  if (!req) return null
  return <Viewer key={JSON.stringify(req)} req={req} />
}

function Viewer({ req }: { req: PdfRequest }) {
  const [url, setUrl] = useState<string | null>(req.url ?? null)
  const [error, setError] = useState<string | null>(null)
  const [zoom, setZoom] = useState(1)
  const [drawZoom, setDrawZoom] = useState(1)
  const [body, setBody] = useState<HTMLDivElement | null>(null)
  // Content point kept under a screen point while zooming: [contentX, contentY, screenX, screenY].
  const anchor = useRef<[number, number, number, number] | null>(null)

  useEffect(() => {
    if (req.url || !req.path) return
    let revoke: string | null = null
    let alive = true
    fetchPdfUrl(req.path)
      .then((u) => { revoke = u; if (alive) setUrl(u); else URL.revokeObjectURL(u) })
      .catch((e) => alive && setError(e.message))
    return () => { alive = false; if (revoke) URL.revokeObjectURL(revoke) }
  }, [req.url, req.path])

  // Lock the page behind, close with Échap.
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closePdf() }
    window.addEventListener('keydown', onKey)
    return () => { document.body.style.overflow = prev; window.removeEventListener('keydown', onKey) }
  }, [])

  // Redraw sharper once the zoom has settled.
  useEffect(() => {
    const t = setTimeout(() => setDrawZoom(zoom), 250)
    return () => clearTimeout(t)
  }, [zoom])

  function zoomAround(next: number, screenX: number, screenY: number) {
    if (!body) return
    const r = body.getBoundingClientRect()
    const x = screenX - r.left, y = screenY - r.top
    anchor.current = [(body.scrollLeft + x) / zoom, (body.scrollTop + y) / zoom, x, y]
    setZoom(clamp(next))
  }

  useLayoutEffect(() => {
    const a = anchor.current
    if (!body || !a) return
    body.scrollLeft = a[0] * zoom - a[2]
    body.scrollTop = a[1] * zoom - a[3]
    anchor.current = null
  }, [zoom, body])

  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const zoomAroundRef = useRef(zoomAround)
  zoomAroundRef.current = zoomAround

  // Two-finger pinch. Touch events are used directly because the site disables native zoom.
  useEffect(() => {
    if (!body) return
    let start: { dist: number; zoom: number } | null = null
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)
    const onStart = (e: TouchEvent) => {
      if (e.touches.length === 2) start = { dist: dist(e.touches), zoom: zoomRef.current }
    }
    const onMove = (e: TouchEvent) => {
      if (!start || e.touches.length !== 2) return
      e.preventDefault()
      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2
      zoomAroundRef.current(start.zoom * dist(e.touches) / start.dist, midX, midY)
    }
    const onEnd = (e: TouchEvent) => { if (e.touches.length < 2) start = null }
    body.addEventListener('touchstart', onStart, { passive: true })
    body.addEventListener('touchmove', onMove, { passive: false })
    body.addEventListener('touchend', onEnd)
    body.addEventListener('touchcancel', onEnd)
    return () => {
      body.removeEventListener('touchstart', onStart)
      body.removeEventListener('touchmove', onMove)
      body.removeEventListener('touchend', onEnd)
      body.removeEventListener('touchcancel', onEnd)
    }
  }, [body])

  function step(factor: number) {
    if (!body) return
    const r = body.getBoundingClientRect()
    zoomAround(factor === 0 ? 1 : zoom * factor, r.left + r.width / 2, r.top + r.height / 2)
  }

  const range = req.from !== undefined ? (req.from === req.to || req.to === undefined ? `p. ${req.from}` : `p. ${req.from}-${req.to}`) : null
  return (
    <div className="pdf-sheet" role="dialog" aria-modal="true" aria-label={req.title ?? 'PDF'}>
      <header>
        <button type="button" className="ghost small" onClick={closePdf}>← Retour</button>
        <span className="pdf-title">{[req.title, range].filter(Boolean).join(' · ')}</span>
        <div className="pdf-zoom-ctl" role="group" aria-label="Zoom">
          <button type="button" className="ghost small" onClick={() => step(1 / 1.25)} disabled={zoom <= MIN_ZOOM} aria-label="Dézoomer">−</button>
          <button type="button" className="ghost small" onClick={() => step(0)} aria-label="Taille normale">{Math.round(zoom * 100)} %</button>
          <button type="button" className="ghost small" onClick={() => step(1.25)} disabled={zoom >= MAX_ZOOM} aria-label="Zoomer">+</button>
        </div>
      </header>
      <div className="pdf-sheet-body" ref={setBody}>
        {error ? <p className="status error">{error}</p>
          : !url ? <p className="status">Chargement du PDF…</p>
          : (
            <div className="pdf-zoom" style={{ width: `calc(min(100%, 900px) * ${zoom})` }}>
              <PdfPages url={url} from={req.from} to={req.to} page={req.page} zoom={drawZoom} root={body} />
            </div>
          )}
      </div>
    </div>
  )
}
