import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { Toaster } from '@/components/ui/sonner';
import Account from '@/pages/Account';
import ActivityPage from '@/pages/ActivityPage';
import Dashboard from '@/pages/Dashboard';
import DesktopPage from '@/pages/DesktopPage';
import Help from '@/pages/Help';
import Invite from '@/pages/Invite';
import Login from '@/pages/Login';
import Remote from '@/pages/Remote';
import SharePage from '@/pages/SharePage';
import Team from '@/pages/Team';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/login" element={<Login />} />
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
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
    <Toaster />
  </StrictMode>,
);
