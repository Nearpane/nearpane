import { cn } from 'cn';

/** The Tabdoor mark: a rounded yellow square with a forward chevron. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <span
      className={cn('inline-grid size-7 shrink-0 place-items-center rounded-[7px] bg-tally font-heading text-lg leading-none font-black text-on-tally', className)}
      aria-hidden
    >
      ›
    </span>
  );
}

/** Mark plus the wordmark: slanted, black weight, as on the landing page. */
export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2.5 font-heading text-xl font-black tracking-tight italic [font-variation-settings:"wdth"_118]', className)}>
      <LogoMark />
      Tabdoor
    </span>
  );
}
