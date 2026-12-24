import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="mx-auto max-w-xl px-4 py-20">
      <h1 className="font-display text-3xl font-semibold">There is no page here</h1>
      <p className="mt-2 text-muted">
        Go back to the{' '}
        <Link href="/" className="link text-fg">
          overview
        </Link>
        .
      </p>
    </main>
  );
}
