import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { changePassword, signOut, useAuth } from '../lib/auth'
import { MODES, THEMES, loadThemeFonts, readTheme, saveTheme, type ThemeChoice } from '../lib/theme'

export function Profile() {
  const { profile } = useAuth()
  const navigate = useNavigate()
  const [theme, setTheme] = useState<ThemeChoice>(readTheme())
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null)

  useEffect(() => { loadThemeFonts(THEMES.map(([id]) => id), 'themePreviewFonts') }, [])

  function pick(t: ThemeChoice) {
    setTheme(t)
    saveTheme(t)
  }

  async function submitPassword(e: FormEvent) {
    e.preventDefault()
    try {
      if (pw !== pw2) throw new Error('Les deux mots de passe sont différents.')
      await changePassword(pw)
      setPw(''); setPw2('')
      setStatus({ text: 'Mot de passe changé.' })
    } catch (err) {
      setStatus({ text: (err as Error).message, error: true })
    }
  }

  if (!profile) return <p className="status">Chargement du profil…</p>

  return (
    <>
      <section className="panel">
        <h2>{profile.username}</h2>
        <p className="sub">
          {profile.is_admin ? 'Administrateur' : 'Membre'} · inscrit le{' '}
          {new Date(profile.created_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}
        </p>
      </section>

      <section className="panel">
        <h2>Apparence</h2>
        <p className="legend">Choix enregistré sur cet appareil.</p>
        <div className="seg" role="radiogroup" aria-label="Mode">
          {MODES.map(([id, label]) => (
            <button key={id} type="button" role="radio" aria-checked={theme.mode === id}
              className={theme.mode === id ? 'on' : ''} onClick={() => pick({ ...theme, mode: id })}>{label}</button>
          ))}
        </div>
        <div className="themes" role="radiogroup" aria-label="Charte graphique">
          {THEMES.map(([id, label, desc]) => (
            <button key={id} type="button" role="radio" aria-checked={theme.theme === id}
              className={'theme-opt' + (theme.theme === id ? ' on' : '')} onClick={() => pick({ ...theme, theme: id })}>
              <span className="th-prev" data-theme={id} data-mode={theme.mode}>
                <span className="th-card"><b>Aa</b><i /></span>
              </span>
              <span className="th-text"><strong>{label}</strong><small>{desc}</small></span>
            </button>
          ))}
        </div>
      </section>

      <form className="panel form" onSubmit={submitPassword}>
        <h2>Changer de mot de passe</h2>
        <label htmlFor="pw">Nouveau mot de passe</label>
        <input id="pw" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} required />
        <label htmlFor="pw2">Encore une fois</label>
        <input id="pw2" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} required />
        <p className={'status' + (status?.error ? ' error' : status ? ' ok' : '')} role="status">{status?.text}</p>
        <button className="primary" type="submit">Enregistrer</button>
      </form>

      <button className="again" type="button" onClick={() => { navigate('/'); signOut() }}>Se déconnecter</button>
    </>
  )
}
