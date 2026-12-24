'use client';

import { useState } from 'react';
import { replayAllFailed, replayDelivery } from '@/lib/actions';
import { plural } from '@/lib/format';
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
  return (
    <ConfirmButton
      label={label}
      title={`Replay the failed deliveries of ${target}?`}
      confirm="Replay"
      action={() => replayAllFailed(endpointId)}
      onDone={({ replayed, hasMore }) => {
        const done = `${plural(replayed, 'delivery', 'deliveries')} scheduled again.`;
        onNotice(
          replayed === 0 && hasMore
            ? {
                tone: 'bad',
                text: 'Nothing was replayed: a bulk replay only reads the 100 newest failures and none of them match. Replay these one by one.',
              }
            : {
                tone: 'good',
                text: hasMore ? `${done} There are more: run it again for the rest.` : done,
              },
        );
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
          Some belong to endpoints that are paused, disabled or deleted. Those fail again at once.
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
