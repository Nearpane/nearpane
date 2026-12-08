import { useEffect } from 'react';
import { Link } from 'react-router';
import { Logo } from '@/components/Logo';
import { Button } from '@/components/ui/button';

/** Any path the app doesn't know: the "no signal" screen. */
export default function NotFound() {
  useEffect(() => {
    document.title = 'Not found · rdesk';
  }, []);
  return (
    <main className="grid min-h-svh grid-rows-[auto_1fr] bg-background px-5 py-6 sm:px-10">
      <Link to="/" className="w-fit" aria-label="rdesk home">
        <Logo />
      </Link>
      <div className="grid place-items-center">
        <div className="grid w-full max-w-lg justify-items-center gap-5 px-4 py-12 text-center">
          <div className="w-full max-w-[400px] rounded-[22px] bg-[#111113] p-2.5 shadow-float" aria-hidden>
            <div className="flex aspect-[16/10] flex-col overflow-hidden rounded-[14px]">
              <div className="flex flex-1 opacity-90">
                {['#ffffff', '#ffd400', '#7fe0e6', '#5bd38a', '#e86bd8', '#e5372b', '#2b4fd8'].map((c) => (
                  <span key={c} className="flex-1" style={{ background: c }} />
                ))}
              </div>
              <div className="grid h-[22%] place-items-center bg-[#1b1b1e] font-mono text-[13px] tracking-[0.2em] text-tally">NO SIGNAL · 404</div>
            </div>
          </div>
          <h1 className="display text-[32px] sm:text-[36px]">Nothing on this channel</h1>
          <p className="max-w-sm text-ink-muted">
            The page at <code className="font-mono text-sm text-ink">{location.pathname}</code> doesn't exist. Check the address, or go back to your desktops.
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button variant="live" asChild>
              <Link to="/">Go to desktops</Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/help">Help center</Link>
            </Button>
          </div>
        </div>
      </div>
    </main>
  );
}
