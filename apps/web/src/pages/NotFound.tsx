import { useEffect } from 'react';
import { Link } from 'react-router';
import { Logo } from '@/components/Logo';
import { Button } from '@/components/ui/button';

/** Any path the app doesn't know: the "no signal" screen. */
export default function NotFound() {
  useEffect(() => {
    document.title = 'Not found · rdesk';
  }, []);
  const c = 'absolute size-6 border-ink-muted';
  return (
    <main className="grid min-h-svh grid-rows-[auto_1fr] bg-background px-5 py-6 sm:px-10">
      <Link to="/" className="w-fit" aria-label="rdesk home">
        <Logo />
      </Link>
      <div className="grid place-items-center">
        <div className="relative grid w-full max-w-lg justify-items-center gap-4 px-8 py-16 text-center">
          <span className={`${c} top-0 left-0 border-t-2 border-l-2`} aria-hidden />
          <span className={`${c} top-0 right-0 border-t-2 border-r-2`} aria-hidden />
          <span className={`${c} bottom-0 left-0 border-b-2 border-l-2`} aria-hidden />
          <span className={`${c} right-0 bottom-0 border-r-2 border-b-2`} aria-hidden />
          <span className="font-mono text-[11px] font-semibold tracking-[0.08em] text-ink-muted uppercase">404 · No signal</span>
          <h1 className="text-[34px] leading-10 font-extrabold tracking-tight">Nothing on this channel</h1>
          <p className="max-w-sm text-ink-muted">
            The page at <code className="font-mono text-sm text-ink">{location.pathname}</code> doesn't exist. Check the address, or go back to your desktops.
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button asChild>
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
