'use client';

import { useState } from 'react';
import { NODE_SNIPPET, PYTHON_SNIPPET } from '@/lib/snippets';
import { CodeBlock, CopyButton } from './copy';

export function SecretValue({ secret }: { secret: string }) {
  return (
    <div className="flex items-center gap-3 rounded-ui bg-bg-2 py-3 pl-4 pr-2">
      <code className="wrap-anywhere min-w-0 flex-1 font-mono text-sm">{secret}</code>
      <CopyButton text={secret} label="the signing secret" />
    </div>
  );
}

const SNIPPETS = {
  node: { label: 'Node.js', title: 'verify-webhook.mjs', text: NODE_SNIPPET },
  python: { label: 'Python', title: 'verify_webhook.py', text: PYTHON_SNIPPET },
};
type Language = keyof typeof SNIPPETS;

export function VerificationSnippet() {
  const [language, setLanguage] = useState<Language>('node');
  const { title, text } = SNIPPETS[language];
  return (
    <div>
      <fieldset className="mb-3 flex w-fit rounded-ui border border-line text-sm">
        <legend className="sr-only">Language</legend>
        {(Object.keys(SNIPPETS) as Language[]).map((option) => (
          <label
            key={option}
            className="flex min-h-9 cursor-pointer items-center px-3 text-muted has-checked:bg-bg-3 has-checked:text-fg has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent"
          >
            <input
              type="radio"
              name="language"
              checked={language === option}
              onChange={() => setLanguage(option)}
              className="sr-only"
            />
            {SNIPPETS[option].label}
          </label>
        ))}
      </fieldset>
      <CodeBlock title={title} text={text} label="the code" className="max-h-96" />
      <p className="mt-3 max-w-[70ch] text-sm text-muted">
        Reject the request with a 401 when this returns false. The signature follows the{' '}
        <a href="https://www.standardwebhooks.com" rel="noreferrer" className="link">
          Standard Webhooks
        </a>{' '}
        scheme, so its libraries work too. The same event can arrive more than once: discard repeats
        by <code className="font-mono">webhook-id</code>.
      </p>
    </div>
  );
}
