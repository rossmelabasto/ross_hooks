import type { Metadata } from 'next';
import { Wordmark } from '@/components/header';
import { apiUrl } from '@/lib/api';
import { SignInForm } from './form';

export const metadata: Metadata = { title: 'Sign in' };

export default async function SignInPage({ searchParams }: PageProps<'/sign-in'>) {
  const { reason } = await searchParams;
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4 py-12">
      <Wordmark />
      <h1 className="mt-10 font-display text-3xl font-semibold leading-tight">
        Sign in with an API key
      </h1>
      <p className="mt-2 text-muted">
        The key decides which app you see. It is checked against{' '}
        <span className="wrap-anywhere text-fg">{new URL(apiUrl()).host}</span> and kept in a cookie
        that scripts cannot read.
      </p>
      {reason === 'revoked' && (
        <p role="alert" className="mt-6 rounded-ui bg-bg-2 px-4 py-3">
          The API stopped accepting your key, so you were signed out. Use another one.
        </p>
      )}
      <SignInForm />
    </main>
  );
}
