import { useEffect, useLayoutEffect, useReducer } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'

// Back navigation that lands exactly where you were.
// Each history entry (location.key) remembers its scroll position, and pages can keep loaded data
// for their entry (useEntryState), so a page restored by Retour has the same height as before.

const positions = new Map<string, number>()
const entryData = new Map<string, unknown>()

/** Mounted once in Layout. New pages start at the top; Retour restores the saved position. */
export function useScrollMemory() {
  const { key } = useLocation()
  const navType = useNavigationType()

  useEffect(() => {
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual'
  }, [])

  // Layout effect: the listener must already belong to the new entry when the page change
  // scrolls, or the old entry's position would be overwritten.
  useLayoutEffect(() => {
    const save = () => positions.set(key, window.scrollY)
    window.addEventListener('scroll', save, { passive: true })
    return () => window.removeEventListener('scroll', save)
  }, [key])

  useLayoutEffect(() => {
    if (navType !== 'POP') { window.scrollTo(0, 0); return }
    const target = positions.get(key) ?? 0
    // Data may still be loading: retry until the page is tall enough, for up to 4 s,
    // and stop as soon as the user touches the screen.
    let stopped = false
    const stop = () => { stopped = true }
    const until = Date.now() + 4000
    const attempt = () => {
      if (stopped) return
      window.scrollTo(0, target)
      if (Math.abs(window.scrollY - target) < 2 || Date.now() > until) return
      setTimeout(attempt, 50)
    }
    attempt()
    const opts = { passive: true, once: true } as const
    window.addEventListener('touchstart', stop, opts)
    window.addEventListener('wheel', stop, opts)
    return () => {
      stop()
      window.removeEventListener('touchstart', stop)
      window.removeEventListener('wheel', stop)
    }
  }, [key, navType])
}

/** Like useState, but the value is kept for this history entry and comes back with Retour. */
export function useEntryState<T>(name: string, initial: T): [T, (v: T) => void] {
  const { key } = useLocation()
  const id = `${key}:${name}`
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const value = entryData.has(id) ? entryData.get(id) as T : initial
  const set = (v: T) => { entryData.set(id, v); rerender() }
  return [value, set]
}
