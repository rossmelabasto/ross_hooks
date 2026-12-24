'use client';

import './globals.css';

export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="en">
      <body>
        <title>Error · ross_hooks</title>
        <main className="mx-auto max-w-xl px-4 py-20">
          <h1 className="text-3xl font-semibold">The dashboard stopped working</h1>
          <p className="mt-2 text-muted">Deliveries are not affected.</p>
          <button type="button" onClick={retry} className="link mt-6">
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
