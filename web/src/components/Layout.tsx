import { NavLink, Outlet } from 'react-router-dom'
import { useAuth } from '../lib/auth'

export function Layout() {
  const { profile } = useAuth()
  return (
    <div className="app">
      <header className="top">
        <NavLink to="/" className="brand"><h1>Annales <span className="hl">TSI</span></h1></NavLink>
        <nav className="nav" aria-label="Navigation principale">
          <NavLink to="/" end>Accueil</NavLink>
          <NavLink to="/recherche">Recherche</NavLink>
          <NavLink to="/couverture">Couverture</NavLink>
          {profile?.is_admin && <NavLink to="/admin">Admin</NavLink>}
          <NavLink to="/profil">{profile ? profile.username : 'Profil'}</NavLink>
        </nav>
      </header>
      <main className="view">
        <Outlet />
      </main>
    </div>
  )
}
