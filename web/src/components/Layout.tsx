import type { ReactNode } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { useScrollMemory } from '../lib/scrollMemory'
import { PdfViewer } from './PdfViewer'

// Small line icons for the navigation (shown in the bottom tab bar on phones).
const ICONS: Record<string, ReactNode> = {
  home: <path d="M4 11.5 12 5l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5h-5v5H5a1 1 0 0 1-1-1z" />,
  search: <><circle cx="11" cy="11" r="6" /><path d="m20 20-4.5-4.5" /></>,
  grid: <><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" /></>,
  shield: <path d="M12 4 5 7v5c0 4 3 7 7 8 4-1 7-4 7-8V7z" />,
  user: <><circle cx="12" cy="9" r="4" /><path d="M5 20c1-3.5 3.8-5 7-5s6 1.5 7 5" /></>,
}

function Icon({ name }: { name: string }) {
  return (
    <svg className="nav-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{ICONS[name]}</svg>
  )
}

export function Layout() {
  const { profile } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  useScrollMemory()
  // Opened straight from a link (no earlier page in the app): Retour goes to the home page.
  const back = () => (location.key === 'default' ? navigate('/') : navigate(-1))
  return (
    <div className="app">
      <header className="top">
        {location.pathname !== '/' && <button type="button" className="ghost small back-btn" onClick={back}>← Retour</button>}
        <NavLink to="/" className="brand"><h1>Annales <span className="hl">TSI</span></h1></NavLink>
        <nav className="nav" aria-label="Navigation principale">
          <NavLink to="/" end><Icon name="home" /><span>Accueil</span></NavLink>
          <NavLink to="/recherche"><Icon name="search" /><span>Recherche</span></NavLink>
          <NavLink to="/couverture"><Icon name="grid" /><span>Couverture</span></NavLink>
          {profile?.is_admin && <NavLink to="/admin"><Icon name="shield" /><span>Admin</span></NavLink>}
          <NavLink to="/profil"><Icon name="user" /><span>{profile ? profile.username : 'Profil'}</span></NavLink>
        </nav>
      </header>
      <main className="view">
        <Outlet />
      </main>
      <PdfViewer />
    </div>
  )
}
