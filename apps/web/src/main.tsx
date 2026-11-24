import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { Toaster } from '@/components/ui/sonner';
import Dashboard from '@/pages/Dashboard';
import Help from '@/pages/Help';
import Invite from '@/pages/Invite';
import Login from '@/pages/Login';
import Remote from '@/pages/Remote';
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
        <Route path="/invite/:token" element={<Invite />} />
        {/* The remote-desktop page; the key, if any, is in the #fragment. */}
        <Route path="/c/:deviceId" element={<Remote />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
    <Toaster />
  </StrictMode>,
);
