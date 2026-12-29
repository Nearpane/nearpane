import { StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { Toaster } from '@/components/ui/sonner';
import Account from '@/pages/Account';
import Auth from '@/pages/Auth';
import ActivityPage from '@/pages/ActivityPage';
import DesktopPage from '@/pages/DesktopPage';
import { ForgotPassword, ResetPassword, VerifyEmail } from '@/pages/EmailPages';
import Home, { Landing, prepareLanding } from '@/pages/Home';
import Invite from '@/pages/Invite';
import NotFound from '@/pages/NotFound';
import Remote from '@/pages/Remote';
import SharePage from '@/pages/SharePage';
import Team from '@/pages/Team';
import './index.css';

const root = document.getElementById('root')!;

const app = (
  <StrictMode>
    <BrowserRouter>
      {/* A new path also goes in docker/nginx.conf, or it's served with a 404 status. */}
      <Routes>
        {/* The dashboard when logged in, the landing page (hosted build) or login otherwise; /welcome always shows the landing page. */}
        <Route path="/" element={<Home />} />
        <Route path="/zh" element={<Home />} />
        <Route path="/ru" element={<Home />} />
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
        {/* Where the landing page was tried out before it moved to `/`. */}
        <Route path="/new" element={<Navigate to="/" replace />} />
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
  </StrictMode>
);

// The landing page's HTML is already on screen (prerender.ts): it stays there
// until the app can draw the same thing over it.
await prepareLanding().catch(() => {});
const { classList } = document.documentElement;
if (classList.contains('booting')) {
  // Hidden, because this visitor gets another language or the dashboard.
  root.replaceChildren();
  classList.remove('booting');
}
createRoot(root).render(app);
