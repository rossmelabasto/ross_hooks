import Link from 'next/link';
import { sendEventSnippet } from '@/lib/snippets';
import { CodeBlock } from './copy';
import { buttonClass } from './ui';

export function SendEventExample({ apiUrl }: { apiUrl: string }) {
  return (
    <CodeBlock
      title="Send an event from a terminal"
      label="the command"
      text={sendEventSnippet(apiUrl)}
    />
  );
}

export function FirstSteps({ apiUrl }: { apiUrl: string }) {
  return (
    <div className="max-w-3xl">
      <h1 className="font-display text-3xl font-semibold leading-tight">
        Two steps to the first delivery
      </h1>
      <ol className="mt-8 space-y-10">
        <li>
          <h2 className="font-display text-lg font-semibold">1. Say where events go</h2>
          <p className="mb-4 mt-1 max-w-[60ch] text-muted">
            An endpoint is a URL of yours that accepts POST requests. You choose which event types
            it gets, and you receive a secret to check that requests are genuine.
          </p>
          <Link href="/endpoints/new" className={buttonClass('primary')}>
            Create an endpoint
          </Link>
        </li>
        <li>
          <h2 className="font-display text-lg font-semibold">2. Send an event</h2>
          <p className="mb-4 mt-1 max-w-[60ch] text-muted">
            Put your API key in <code className="font-mono text-sm">ROSS_HOOKS_KEY</code> and run
            this. The idempotency key makes it safe to run twice. The event appears here within
            seconds.
          </p>
          <SendEventExample apiUrl={apiUrl} />
        </li>
      </ol>
    </div>
  );
}
