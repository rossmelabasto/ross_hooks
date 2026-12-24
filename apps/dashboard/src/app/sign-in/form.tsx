'use client';

import { useActionState } from 'react';
import { Button, StatusMark } from '@/components/ui';
import { signIn } from '@/lib/actions';

export function SignInForm() {
  const [error, submit, pending] = useActionState(signIn, undefined);
  return (
    <form action={submit} className="mt-8">
      <label htmlFor="key" className="font-medium">
        API key
      </label>
      <input
        id="key"
        name="key"
        type="password"
        required
        autoComplete="current-password"
        spellCheck={false}
        placeholder="rhk_…"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? 'key-error' : undefined}
        className="mt-2 block h-11 w-full rounded-ui border border-muted bg-bg px-3 font-mono text-base"
      />
      {error && (
        <p id="key-error" role="alert" className="mt-2 flex items-start gap-2">
          <StatusMark mark="bad" className="mt-1.5 size-3" />
          {error}
        </p>
      )}
      <Button type="submit" variant="primary" busy={pending} className="mt-5 min-h-11 w-full">
        {pending ? 'Checking the key' : 'Sign in'}
      </Button>
    </form>
  );
}
