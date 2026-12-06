import { useEffect, useState } from 'react'
import { supabase } from './supabase'

// The home server publishes its public URL in app_settings.file_server_url when it starts.
// Everything here degrades gracefully when the PC is off.

export const OFFLINE_MESSAGE = 'PC hors ligne, réessaie plus tard.'

let urlPromise: Promise<string | null> | null = null

export function fileServerUrl(): Promise<string | null> {
  urlPromise ??= (async () => {
    const { data } = await supabase.from('app_settings').select('value').eq('key', 'file_server_url').maybeSingle()
    return typeof data?.value === 'string' && data.value ? data.value : null
  })()
  return urlPromise
}

export async function isFileServerOnline(timeoutMs = 4000): Promise<boolean> {
  const base = await fileServerUrl()
  if (!base) return false
  try {
    const r = await fetch(base + '/health', { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' })
    return r.ok
  } catch {
    return false
  }
}

export type FileServerState = 'checking' | 'online' | 'offline'

/** Polls the health endpoint every minute while mounted. */
export function useFileServerState(): FileServerState {
  const [state, setState] = useState<FileServerState>('checking')
  useEffect(() => {
    let alive = true
    const check = () => isFileServerOnline().then((ok) => alive && setState(ok ? 'online' : 'offline'))
    check()
    const timer = setInterval(check, 60_000)
    return () => { alive = false; clearInterval(timer) }
  }, [])
  return state
}

/**
 * Downloads a PDF with the user's token and opens it in a new tab.
 * `filePath` is a file-server route such as `/files/exam/12/subject`.
 * The tab is opened synchronously (before awaiting) so popup blockers allow it.
 */
export async function openPdf(filePath: string): Promise<void> {
  const tab = window.open('', '_blank')
  try {
    const base = await fileServerUrl()
    if (!base) throw new Error(OFFLINE_MESSAGE)
    const { data } = await supabase.auth.getSession()
    if (!data.session) throw new Error('Session expirée : reconnecte-toi.')
    let r: Response
    try {
      r = await fetch(base + filePath, {
        headers: { Authorization: `Bearer ${data.session.access_token}` },
        signal: AbortSignal.timeout(30_000),
      })
    } catch {
      throw new Error(OFFLINE_MESSAGE)
    }
    if (!r.ok) {
      const body = await r.json().catch(() => ({}))
      throw new Error(body.error ? `Fichier indisponible : ${body.error}.` : `Fichier indisponible (erreur ${r.status}).`)
    }
    const url = URL.createObjectURL(await r.blob())
    if (tab) tab.location.href = url
    else window.location.href = url
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  } catch (e) {
    tab?.close()
    throw e
  }
}
