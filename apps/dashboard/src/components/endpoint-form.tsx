'use client';

import { type ReactNode, type SubmitEvent, useId, useRef, useState } from 'react';
import type { EndpointField, Result } from '@/lib/actions';
import type { PublicEndpoint } from '@/lib/types';
import { Button, StatusMark } from './ui';

export function EndpointForm<T>({
  endpoint,
  submitLabel,
  action,
  onDone,
}: {
  endpoint?: PublicEndpoint;
  submitLabel: string;
  action: (form: FormData) => Promise<Result<T>>;
  onDone: (data: T) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Exclude<Result, { ok: true }>>();
  const form = useRef<HTMLFormElement>(null);

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await action(new FormData(event.currentTarget));
      if (result.ok) return onDone(result.data);
      setError(result);
      const first = Object.keys(result.fields ?? {})[0];
      if (first) form.current?.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
    } catch {
      setError({ ok: false, message: 'The dashboard server did not answer. Try again.' });
    } finally {
      setBusy(false);
    }
  };
  const fields = error?.fields ?? {};

  return (
    <form ref={form} onSubmit={submit} className="max-w-xl space-y-6">
      <Field
        name="url"
        label="URL"
        error={fields.url}
        type="url"
        inputMode="url"
        required
        maxLength={2048}
        placeholder="https://example.com/webhooks"
        defaultValue={endpoint?.url}
      >
        Gets a POST for each event. In production it must be public and use HTTPS.
      </Field>
      <Field
        name="description"
        label="Name"
        error={fields.description}
        maxLength={200}
        placeholder="Billing service"
        defaultValue={endpoint?.description}
      >
        Optional. How this endpoint is shown here.
      </Field>
      <Field
        name="eventTypes"
        label="Event types"
        error={fields.eventTypes}
        className="font-mono"
        spellCheck={false}
        autoCapitalize="none"
        placeholder="*"
        defaultValue={endpoint?.eventTypes.join(', ')}
      >
        Separate them with commas. <code className="font-mono text-fg">invoice.paid</code> is one
        type, <code className="font-mono text-fg">invoice.*</code> is a whole family, and{' '}
        <code className="font-mono text-fg">*</code> is everything.
      </Field>
      {error && Object.keys(fields).length === 0 && (
        <p role="alert" className="flex items-start gap-2">
          <StatusMark mark="bad" className="mt-1.5 size-3" />
          {error.message}
        </p>
      )}
      <Button type="submit" variant="primary" busy={busy}>
        {submitLabel}
      </Button>
    </form>
  );
}

function Field({
  name,
  label,
  error,
  children,
  className = '',
  ...input
}: {
  name: EndpointField;
  label: string;
  error?: string;
  children: ReactNode;
} & React.ComponentProps<'input'>) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <input
        {...input}
        id={id}
        name={name}
        autoComplete="off"
        aria-invalid={error ? true : undefined}
        aria-describedby={`${id}-help${error ? ` ${id}-error` : ''}`}
        className={`mt-1.5 block h-11 w-full rounded-ui border bg-bg px-3 text-base placeholder:text-muted sm:h-10 sm:text-[0.9375rem] ${error ? 'border-danger' : 'border-muted'} ${className}`}
      />
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-1.5 flex items-start gap-2 text-sm">
          <StatusMark mark="bad" className="mt-1 size-3" />
          {label}: {error}
        </p>
      )}
      <p id={`${id}-help`} className="mt-1.5 text-sm text-muted">
        {children}
      </p>
    </div>
  );
}
