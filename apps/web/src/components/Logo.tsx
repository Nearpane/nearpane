import { cn } from 'cn';

/** The rdesk mark: viewfinder brackets (current text color) around the tally dot. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={cn('size-5 shrink-0', className)} aria-hidden>
      <path d="M6 22V6h16M42 6h16v16M58 42v16H42M22 58H6V42" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="square" />
      <circle cx="32" cy="32" r="9" className="fill-tally" />
    </svg>
  );
}

/** Mark plus the wordmark, set as text in the display face. */
export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2 font-heading text-lg font-bold tracking-tight', className)}>
      <LogoMark />
      rdesk
    </span>
  );
}
