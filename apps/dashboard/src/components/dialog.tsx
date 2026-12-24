'use client';

import { type ReactNode, useId, useRef, useState } from 'react';
import type { Result } from '@/lib/actions';
import { Button, type ButtonVariant } from './ui';

/** A button that explains the consequences before it runs. */
export function ConfirmButton<T>({
  label,
  title,
  confirm,
  children,
  variant = 'secondary',
  disabled,
  action,
  onDone,
}: {
  label: ReactNode;
  title: string;
  confirm: string;
  children: ReactNode;
  variant?: ButtonVariant;
  disabled?: boolean;
  action: () => Promise<Result<T>>;
  onDone: (data: T) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const run = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await action();
      if (!result.ok) return setError(result.message);
      dialog.current?.close();
      onDone(result.data);
    } catch {
      setError('The dashboard server did not answer. Check whether it worked before you retry.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button variant={variant} disabled={disabled} onClick={() => dialog.current?.showModal()}>
        {label}
      </Button>
      <dialog
        ref={dialog}
        aria-labelledby={heading}
        onClose={() => setError(undefined)}
        className="m-auto w-[min(30rem,calc(100vw-2rem))] rounded-ui border border-line bg-bg p-6 text-fg"
      >
        <h2 id={heading} className="font-display text-xl font-semibold">
          {title}
        </h2>
        <div className="mt-3 space-y-3 text-muted">{children}</div>
        {error && (
          <p role="alert" className="mt-4 text-danger">
            {error}
          </p>
        )}
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <Button onClick={() => dialog.current?.close()}>Cancel</Button>
          <Button variant={variant === 'danger' ? 'danger' : 'primary'} busy={busy} onClick={run}>
            {confirm}
          </Button>
        </div>
      </dialog>
    </>
  );
}
