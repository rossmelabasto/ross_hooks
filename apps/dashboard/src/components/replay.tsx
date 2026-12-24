'use client';

import { useState } from 'react';
import { replayAllFailed, replayDelivery } from '@/lib/actions';
import { plural } from '@/lib/format';
import { useDemo } from './demo';
import { ConfirmButton } from './dialog';
import type { NoticeState } from './notice';
import { Button } from './ui';

export function ReplayAll({
  endpointId,
  target,
  label,
  inactive = false,
  onNotice,
}: {
  endpointId?: string;
  target: string;
  label: string;
  /** Some of them belong to endpoints that are off or deleted. */
  inactive?: boolean;
  onNotice: (notice: NoticeState) => void;
}) {
  if (useDemo()) return null;
  return (
    <ConfirmButton
      label={label}
      title={`Replay the failed deliveries of ${target}?`}
      confirm="Replay"
      action={() => replayAllFailed(endpointId)}
      onDone={({ replayed, hasMore }) => {
        const done = `${plural(replayed, 'delivery', 'deliveries')} scheduled again.`;
        onNotice({
          tone: 'good',
          text: hasMore ? `${done} There are more: run it again for the rest.` : done,
        });
      }}
    >
      <p>
        Up to 100 deliveries are sent again now, each with a new set of retries. Fix the receiver
        first, or they will fail again.
      </p>
      <p>
        They keep their original <code className="font-mono text-sm">webhook-id</code>, so a
        receiver that discards repeats will not process anything twice.
      </p>
      {inactive && (
        <p className="text-fg">
          Some belong to endpoints that are paused, disabled or deleted. Those are skipped.
        </p>
      )}
    </ConfirmButton>
  );
}

export function ReplayButton({
  eventId,
  endpointId,
  name,
  onDone,
  onError,
}: {
  eventId: string;
  endpointId: string;
  /** Tells apart the buttons of a list for screen readers. */
  name: string;
  onDone: () => void;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  if (useDemo()) return null;
  return (
    <Button
      busy={busy}
      aria-label={`Replay ${name}`}
      onClick={async () => {
        setBusy(true);
        try {
          const result = await replayDelivery(eventId, endpointId);
          if (result.ok) onDone();
          else onError(result.message);
        } catch {
          onError('The dashboard server did not answer. Check whether it worked before you retry.');
        } finally {
          setBusy(false);
        }
      }}
    >
      Replay
    </Button>
  );
}
