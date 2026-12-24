'use client';

import { useEffect, useState } from 'react';

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [result, setResult] = useState<'Copied' | 'Not copied'>();
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(undefined), 1800);
    return () => clearTimeout(timer);
  }, [result]);

  return (
    <button
      type="button"
      aria-label={`Copy ${label}`}
      onClick={() =>
        navigator.clipboard.writeText(text).then(
          () => setResult('Copied'),
          () => setResult('Not copied'),
        )
      }
      className="-my-1 shrink-0 rounded-ui px-2 py-1 text-sm text-muted hover:bg-bg-3 hover:text-fg"
    >
      <span role="status">{result ?? 'Copy'}</span>
    </button>
  );
}

export function CodeBlock({
  title,
  text,
  label,
  className = '',
}: {
  title: string;
  text: string;
  label: string;
  className?: string;
}) {
  return (
    <figure className="min-w-0 rounded-ui bg-bg-2">
      <figcaption className="flex items-center justify-between gap-4 border-b border-line px-4 py-2 text-sm text-muted">
        {title}
        <CopyButton text={text} label={label} />
      </figcaption>
      <pre
        // biome-ignore lint/a11y/noNoninteractiveTabindex: lets the keyboard scroll it.
        tabIndex={0}
        className={`overflow-auto p-4 font-mono text-[0.8125rem] leading-6 ${className}`}
      >
        {text}
      </pre>
    </figure>
  );
}
