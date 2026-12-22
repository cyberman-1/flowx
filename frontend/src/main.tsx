import { lazy, Suspense, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { MotionConfig } from 'motion/react'
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom'
import Landing from './landing/Landing'
import Auth from './Auth'
import Status from './Status'
import { Loading } from './shared/ui'

const Console = lazy(() => import('./console/Console'))

function App() {
  const { pathname } = useLocation()
  useLayoutEffect(() => {
    if (!pathname.startsWith('/console')) delete document.documentElement.dataset.theme
    const section = document.getElementById(location.hash.slice(1))
    if (section) section.scrollIntoView({behavior:'instant'})
    else window.scrollTo({top: 0, behavior: 'instant'})
  }, [pathname])
  return <Suspense fallback={<Loading/>}>
    <Routes>
      <Route path="/" element={<Landing/>}/>
      <Route path="/signin" element={<Auth key="login"/>}/>
      <Route path="/register" element={<Auth key="register" register/>}/>
      <Route path="/status/:slug" element={<Status/>}/>
      <Route path="/sample" element={<Status sample/>}/>
      <Route path="/console" element={<Console/>}/>
      <Route path="/console/monitors/:id" element={<Console/>}/>
    </Routes>
  </Suspense>
}

createRoot(document.getElementById('root')!).render(
  <MotionConfig reducedMotion="user"><BrowserRouter><App/></BrowserRouter></MotionConfig>
)
