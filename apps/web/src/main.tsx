import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router';
import { Toaster } from '@/components/ui/sonner';
import Account from '@/pages/Account';
import Auth from '@/pages/Auth';
import ActivityPage from '@/pages/ActivityPage';
import DesktopPage from '@/pages/DesktopPage';
import Help from '@/pages/Help';
import Home from '@/pages/Home';
import Invite from '@/pages/Invite';
import Landing from '@/pages/Landing';
import NotFound from '@/pages/NotFound';
import Remote from '@/pages/Remote';
import SharePage from '@/pages/SharePage';
import Team from '@/pages/Team';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        {/* The dashboard when logged in, the landing page otherwise; /welcome always shows the landing page. */}
        <Route path="/" element={<Home />} />
        <Route path="/welcome" element={<Landing />} />
        <Route path="/login" element={<Auth mode="login" />} />
        <Route path="/signup" element={<Auth mode="signup" />} />
        <Route path="/help" element={<Help />} />
        <Route path="/teams/:id" element={<Team />} />
        <Route path="/desktops/:id" element={<DesktopPage />} />
        <Route path="/activity/:id" element={<ActivityPage />} />
        <Route path="/account" element={<Account />} />
        {/* A share link: no account needed. */}
        <Route path="/s/:token" element={<SharePage />} />
        <Route path="/invite/:token" element={<Invite />} />
        {/* The remote-desktop page; the key, if any, is in the #fragment. */}
        <Route path="/c/:deviceId" element={<Remote />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </BrowserRouter>
    <Toaster />
  </StrictMode>,
);
