'use client';

import { type ReactNode, useEffect, useRef } from 'react';
import { StatusMark } from './ui';

export interface NoticeState {
  tone: 'good' | 'bad';
  text: ReactNode;
}

/** Takes the focus: the button that caused it is often gone from the list by now. */
export function Notice({ notice, onClose }: { notice?: NoticeState; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (notice) box.current?.focus();
  }, [notice]);
  if (!notice) return null;
  return (
    <div
      ref={box}
      tabIndex={-1}
      role={notice.tone === 'bad' ? 'alert' : 'status'}
      className="mb-6 flex items-center gap-3 rounded-ui bg-bg-2 px-4 py-2.5"
    >
      <StatusMark mark={notice.tone} />
      <p className="min-w-0 flex-1">{notice.text}</p>
      <button
        type="button"
        onClick={onClose}
        className="px-1 py-1 text-sm text-muted hover:text-fg"
      >
        Dismiss
      </button>
    </div>
  );
}
