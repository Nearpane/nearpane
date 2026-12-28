import { StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { Toaster } from '@/components/ui/sonner';
import Account from '@/pages/Account';
import Auth from '@/pages/Auth';
import ActivityPage from '@/pages/ActivityPage';
import DesktopPage from '@/pages/DesktopPage';
import { ForgotPassword, ResetPassword, VerifyEmail } from '@/pages/EmailPages';
import Home, { Landing, LandingArt } from '@/pages/Home';
import Invite from '@/pages/Invite';
import NotFound from '@/pages/NotFound';
import Remote from '@/pages/Remote';
import SharePage from '@/pages/SharePage';
import Team from '@/pages/Team';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        {/* The dashboard when logged in, the landing page (hosted build) or login otherwise; /welcome always shows the landing page. */}
        <Route path="/" element={<Home />} />
        <Route
          path="/welcome"
          element={
            Landing ? (
              <Suspense>
                <Landing />
              </Suspense>
            ) : (
              <Navigate to="/" replace />
            )
          }
        />
        {/* The illustrated landing page, beside the current one. */}
        <Route
          path="/new"
          element={
            LandingArt ? (
              <Suspense>
                <LandingArt />
              </Suspense>
            ) : (
              <Navigate to="/" replace />
            )
          }
        />
        <Route path="/login" element={<Auth mode="login" />} />
        <Route path="/signup" element={<Auth mode="signup" />} />
        {/* Links from emails carry their token in the #fragment. */}
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/verify-email" element={<VerifyEmail />} />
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
