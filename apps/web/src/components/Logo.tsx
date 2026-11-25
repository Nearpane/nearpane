import { cn } from 'cn';

/** The rdesk mark: a slanted yellow square with a forward chevron. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <span
      className={cn('inline-grid size-7 shrink-0 -skew-x-12 place-items-center bg-tally font-heading text-lg leading-none font-black text-on-tally not-italic', className)}
      aria-hidden
    >
      <span className="skew-x-12">›</span>
    </span>
  );
}

/** Mark plus the wordmark: slanted, black weight, uppercase. */
export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2.5 font-heading text-xl font-black tracking-tight uppercase italic [font-variation-settings:"wdth"_120]', className)}>
      <LogoMark />
      rdesk
    </span>
  );
}
