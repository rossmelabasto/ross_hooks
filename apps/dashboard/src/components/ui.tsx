import type { ComponentProps, ReactNode } from 'react';

const BUTTON =
  'inline-flex min-h-9 items-center justify-center gap-2 whitespace-nowrap rounded-ui border px-3 text-sm font-medium transition-colors max-sm:min-h-11 disabled:opacity-50';
const VARIANT = {
  primary: 'border-accent bg-accent text-accent-ink enabled:hover:opacity-85',
  secondary: 'border-line text-fg enabled:hover:border-muted enabled:hover:bg-bg-2',
  danger: 'border-danger text-danger enabled:hover:bg-bg-2',
};
export type ButtonVariant = keyof typeof VARIANT;

export const buttonClass = (variant: ButtonVariant = 'secondary') =>
  `${BUTTON} ${VARIANT[variant].replaceAll('enabled:', '')}`;

export function Button({
  variant = 'secondary',
  busy = false,
  className = '',
  children,
  ...props
}: ComponentProps<'button'> & { variant?: ButtonVariant; busy?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      // Stays focusable while busy: a disabled button would drop the keyboard focus.
      aria-disabled={busy || undefined}
      onClick={busy ? (event) => event.preventDefault() : props.onClick}
      className={`${BUTTON} ${VARIANT[variant]} ${busy ? 'pulse' : ''} ${className}`}
    >
      {children}
    </button>
  );
}

type Mark = 'good' | 'bad' | 'warning' | 'paused' | 'waiting' | 'sending' | 'none';

const MARK_COLOR: Record<Mark, string> = {
  good: 'text-success',
  bad: 'text-danger',
  warning: 'text-warning',
  paused: 'text-muted',
  waiting: 'text-info',
  sending: 'text-info',
  none: 'text-muted',
};

/** Each state has its own shape, so colour is never the only difference. */
export function StatusMark({ mark, className = 'size-3.5' }: { mark: Mark; className?: string }) {
  return (
    <svg
      viewBox="0 0 14 14"
      aria-hidden="true"
      className={`shrink-0 ${MARK_COLOR[mark]} ${mark === 'sending' ? 'pulse' : ''} ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.25"
    >
      {mark === 'good' && <path d="M1.5 7.5 5.5 11.5 12.5 3" />}
      {mark === 'bad' && <path d="M2.5 2.5l9 9m0-9-9 9" />}
      {mark === 'warning' && <path d="M7 1v7.5M7 10.75V13" />}
      {mark === 'paused' && <path d="M4.5 2v10M9.5 2v10" />}
      {mark === 'waiting' && (
        <path d="M7 3v4.5h3.5M1.1 7a5.9 5.9 0 1 0 11.8 0A5.9 5.9 0 1 0 1.1 7" strokeWidth="1.6" />
      )}
      {mark === 'sending' && <path d="M1 7h11M8 2.5 12.5 7 8 11.5" />}
      {mark === 'none' && <path d="M3 7h8" />}
    </svg>
  );
}

export function PageHeader({
  title,
  children,
  actions,
}: {
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4 pb-6">
      <div className="min-w-0">
        <h1 className="wrap-anywhere font-display text-3xl font-semibold leading-tight">{title}</h1>
        {children && <div className="mt-2 max-w-[68ch] text-muted">{children}</div>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}

export function SectionTitle({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <h2 id={id} className="font-display text-lg font-semibold">
      {children}
    </h2>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="border-y border-line py-10">
      <p className="font-display text-lg font-semibold">{title}</p>
      {children && <div className="mt-1 max-w-[60ch] text-muted">{children}</div>}
    </div>
  );
}

export function Tag({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-ui border border-line px-1.5 py-px text-xs text-muted">
      {children}
    </span>
  );
}
