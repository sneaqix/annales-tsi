import type { ReactNode } from 'react'
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom'
import { Layout } from './components/Layout'
import { AuthProvider, useAuth } from './lib/auth'
import { Admin } from './pages/Admin'
import { Validate } from './pages/Validate'
import { Search } from './pages/Search'
import { ExercisePage } from './pages/ExercisePage'
import { Coverage } from './pages/Coverage'
import { ExamPage } from './pages/ExamPage'
import { AuthGate } from './pages/AuthGate'
import { Home } from './pages/Home'
import { Profile } from './pages/Profile'

// Waits for the profile before deciding, so reloading #/admin does not bounce the admin home.
function AdminOnly({ children }: { children: ReactNode }) {
  const { profile } = useAuth()
  if (!profile) return <p className="status">Chargement…</p>
  return profile.is_admin ? <>{children}</> : <Navigate to="/" replace />
}

function Routed() {
  const { session, loading } = useAuth()
  if (loading) return <p className="status loading">Chargement…</p>
  // Nothing is reachable without an account.
  if (!session) return <AuthGate />
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Home />} />
        <Route path="recherche" element={<Search />} />
        <Route path="exercice/:id" element={<ExercisePage />} />
        <Route path="couverture" element={<Coverage />} />
        <Route path="epreuve/:id" element={<ExamPage />} />
        <Route path="profil" element={<Profile />} />
        <Route path="admin" element={<AdminOnly><Admin /></AdminOnly>} />
        <Route path="admin/valider/:examId" element={<AdminOnly><Validate /></AdminOnly>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  )
}

// HashRouter: GitHub Pages has no server-side rewrites, so routes live after the '#'.
export default function App() {
  return (
    <AuthProvider>
      <HashRouter>
        <Routed />
      </HashRouter>
    </AuthProvider>
  )
}
