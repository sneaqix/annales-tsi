import { useState, type FormEvent } from 'react'
import { signIn, signUp } from '../lib/auth'

// Login / signup screen shown to visitors without a session. Nothing else is reachable.
export function AuthGate() {
  const [mode, setMode] = useState<'login' | 'signup'>('login')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [password2, setPassword2] = useState('')
  const [code, setCode] = useState('')
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const signup = mode === 'signup'

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setStatus({ text: signup ? 'Création du compte…' : 'Connexion…' })
    try {
      if (signup) {
        if (password !== password2) throw new Error('Les deux mots de passe sont différents.')
        await signUp(username, password, code)
      } else {
        await signIn(username, password)
      }
      setStatus(null)
    } catch (err) {
      setStatus({ text: (err as Error).message, error: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="gate">
      <header className="gate-head">
        <h1>Annales <span className="hl">TSI</span></h1>
        <p className="sub">Sujets et corrigés des concours CCINP et Centrale-Supélec, filière TSI.</p>
      </header>
      <form className="panel form" onSubmit={submit}>
        <h2>{signup ? 'Créer un compte' : 'Se connecter'}</h2>
        <label htmlFor="username">Pseudo</label>
        <input id="username" type="text" autoComplete="username" autoCapitalize="none" spellCheck={false}
          value={username} onChange={(e) => setUsername(e.target.value)} required />
        <label htmlFor="password">Mot de passe</label>
        <input id="password" type="password" autoComplete={signup ? 'new-password' : 'current-password'}
          value={password} onChange={(e) => setPassword(e.target.value)} required />
        {signup && (
          <>
            <label htmlFor="password2">Mot de passe (encore)</label>
            <input id="password2" type="password" autoComplete="new-password"
              value={password2} onChange={(e) => setPassword2(e.target.value)} required />
            <label htmlFor="code">Code d’inscription</label>
            <input id="code" type="text" autoComplete="off" autoCapitalize="none" spellCheck={false}
              value={code} onChange={(e) => setCode(e.target.value)} required />
            <p className="legend">Demande-le à la personne qui t’a donné l’adresse du site.</p>
          </>
        )}
        <p className={'status' + (status?.error ? ' error' : '')} role="status">{status?.text}</p>
        <button className="primary" type="submit" disabled={busy}>
          {signup ? 'Créer mon compte' : 'Se connecter'}
        </button>
        <button className="ghost" type="button" disabled={busy}
          onClick={() => { setMode(signup ? 'login' : 'signup'); setStatus(null) }}>
          {signup ? 'J’ai déjà un compte' : 'Créer un compte'}
        </button>
      </form>
    </main>
  )
}
