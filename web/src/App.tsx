import { HashRouter, Navigate, Route, Routes } from 'react-router-dom'
import { Layout } from './components/Layout'
import { AuthProvider, useAuth } from './lib/auth'
import { AuthGate } from './pages/AuthGate'
import { Home } from './pages/Home'
import { Profile } from './pages/Profile'

function Routed() {
  const { session, loading } = useAuth()
  if (loading) return <p className="status loading">Chargement…</p>
  // Nothing is reachable without an account.
  if (!session) return <AuthGate />
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Home />} />
        <Route path="profil" element={<Profile />} />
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
