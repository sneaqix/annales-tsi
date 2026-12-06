import { useEffect, useState } from 'react'
import { supabase } from './supabase'

// Jobs handled by the home-server worker, followed from the page that created them.

export type JobState = { status: 'queued' | 'running' | 'done' | 'error' | 'cancelled'; error: string | null; result: Record<string, unknown> | null }

/** Creates a job; returns its id, or throws with the server's message (limits, duplicates). */
export async function createJob(type: 'hint' | 'solution', payload: Record<string, unknown>): Promise<number> {
  const { data, error } = await supabase.from('jobs').insert({ type, payload }).select('id').single()
  if (error) {
    if (/duplicate|unique/i.test(error.message)) throw new Error('Une demande est déjà en cours pour cet exercice.')
    throw new Error(error.message.charAt(0).toUpperCase() + error.message.slice(1) + '.')
  }
  return data.id
}

/** Polls a job until it ends. */
export function useJob(id: number | null, onDone?: () => void): JobState | null {
  const [state, setState] = useState<JobState | null>(null)
  useEffect(() => {
    if (!id) { setState(null); return }
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      const { data } = await supabase.from('jobs').select('status, error, result').eq('id', id).single()
      if (!alive) return
      if (data) setState(data as JobState)
      if (data && (data.status === 'done' || data.status === 'error' || data.status === 'cancelled')) {
        if (data.status === 'done') onDone?.()
        return
      }
      timer = setTimeout(poll, 3000)
    }
    poll()
    return () => { alive = false; clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])
  return state
}

/** Whether the worker on the PC has reported in during the last 3 minutes. */
export function useWorkerOnline(): boolean | null {
  const [online, setOnline] = useState<boolean | null>(null)
  useEffect(() => {
    const check = () => supabase.from('app_settings').select('value').eq('key', 'worker_heartbeat').maybeSingle()
      .then(({ data }) => setOnline(Boolean(data?.value?.at) && Date.now() - new Date(data!.value.at).getTime() < 3 * 60_000))
    check()
    const t = setInterval(check, 60_000)
    return () => clearInterval(t)
  }, [])
  return online
}
