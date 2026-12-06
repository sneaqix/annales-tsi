import type { Session } from '@supabase/supabase-js'
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { ACCOUNT_EMAIL_DOMAIN } from '../config'
import { supabase } from './supabase'

export interface Profile {
  id: string
  username: string
  is_admin: boolean
  created_at: string
}

interface AuthState {
  session: Session | null
  profile: Profile | null
  loading: boolean
  refreshProfile: () => Promise<void>
}

const AuthContext = createContext<AuthState>({
  session: null, profile: null, loading: true, refreshProfile: async () => {},
})

export const normalizeUsername = (u: string) => u.trim().toLowerCase()
export const validUsername = (u: string) => /^[a-z0-9][a-z0-9._-]{2,29}$/.test(normalizeUsername(u))
const usernameToEmail = (u: string) => normalizeUsername(u) + '@' + ACCOUNT_EMAIL_DOMAIN

// Turns Supabase errors into French messages for the forms.
function frenchError(message: string): string {
  if (/Invalid login credentials/i.test(message)) return 'Pseudo ou mot de passe incorrect.'
  if (/already registered|already exists/i.test(message)) return 'Ce pseudo est déjà pris.'
  if (/Password should be at least/i.test(message)) return 'Mot de passe : 8 caractères minimum.'
  if (/rate limit|too many/i.test(message)) return 'Trop de tentatives. Réessaie dans quelques minutes.'
  if (/Failed to fetch|NetworkError/i.test(message)) return 'Connexion impossible. Vérifie ton accès à Internet.'
  if (/Database error/i.test(message)) return 'Inscription refusée (code ou pseudo invalide).'
  return message
}

export async function signUp(username: string, password: string, code: string) {
  if (!validUsername(username)) throw new Error('Pseudo : 3 à 30 caractères (lettres, chiffres, point, tiret, tiret bas).')
  if (password.length < 8) throw new Error('Mot de passe : 8 caractères minimum.')
  // Early checks for clear messages; the real check is server-side (Auth hook + trigger).
  const { data: verdict, error: e1 } = await supabase.rpc('check_signup_code', { p_code: code.trim() })
  if (e1) throw new Error(frenchError(e1.message))
  if (verdict === 'throttled') throw new Error('Trop d’essais de code. Réessaie dans quelques minutes.')
  if (verdict !== 'ok') throw new Error('Code d’inscription incorrect.')
  const { data: free, error: e2 } = await supabase.rpc('username_available', { p_username: username })
  if (e2) throw new Error(frenchError(e2.message))
  if (!free) throw new Error('Ce pseudo est déjà pris.')
  const { error } = await supabase.auth.signUp({
    email: usernameToEmail(username),
    password,
    options: { data: { username: normalizeUsername(username), signup_code: code.trim() } },
  })
  if (error) throw new Error(frenchError(error.message))
}

export async function signIn(username: string, password: string) {
  const { error } = await supabase.auth.signInWithPassword({ email: usernameToEmail(username), password })
  if (error) throw new Error(frenchError(error.message))
}

export async function signOut() {
  await supabase.auth.signOut()
}

export async function changePassword(password: string) {
  if (password.length < 8) throw new Error('Mot de passe : 8 caractères minimum.')
  const { error } = await supabase.auth.updateUser({ password })
  if (error) throw new Error(frenchError(error.message))
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loading, setLoading] = useState(true)

  async function loadProfile(s: Session | null) {
    if (!s) { setProfile(null); return }
    const { data } = await supabase.from('profiles').select('*').eq('id', s.user.id).maybeSingle()
    setProfile(data as Profile | null)
  }

  useEffect(() => {
    supabase.auth.getSession().then(async ({ data }) => {
      setSession(data.session)
      await loadProfile(data.session)
      setLoading(false)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s)
      // Load outside the callback to avoid a deadlock inside supabase-js.
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') {
        setTimeout(() => loadProfile(s), 0)
      }
    })
    return () => sub.subscription.unsubscribe()
  }, [])

  return (
    <AuthContext.Provider value={{ session, profile, loading, refreshProfile: () => loadProfile(session) }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => useContext(AuthContext)
