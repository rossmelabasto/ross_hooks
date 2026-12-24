'use client';

import Link from 'next/link';
import { useState } from 'react';
import { sendTestEvent } from '@/lib/actions';
import { attemptOutcome, describeOutcome } from '@/lib/delivery';
import { formatDuration, plural } from '@/lib/format';
import { useLive } from '@/lib/live';
import type { EventView } from '@/lib/views';
import { Countdown } from './clock';
import { Button, StatusMark } from './ui';

/** Sends a test event and follows it until the receiver accepts it or the retries end. */
export function TestEvent({ endpointId }: { endpointId: string }) {
  const [sent, setSent] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const send = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await sendTestEvent(endpointId);
      if (result.ok) setSent(result.data.id);
      else setError(result.message);
    } catch {
      setError('The dashboard server did not answer. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
      <Button busy={busy} onClick={send}>
        {sent ? 'Send another test' : 'Send test event'}
      </Button>
      <div role="status" className="min-w-0">
        {error ?? (sent && <TestResult key={sent} eventId={sent} />)}
      </div>
    </div>
  );
}

function TestResult({ eventId }: { eventId: string }) {
  const [done, setDone] = useState(false);
  const [data] = useLive<EventView | undefined>(done ? undefined : `events/${eventId}`, undefined);
  const delivery = data?.deliveries[0];
  const last = data?.attempts.at(-1);
  if (!done && (delivery?.status === 'delivered' || delivery?.status === 'dead')) setDone(true);

  const more = (
    <Link href={`/events/${eventId}`} className="link text-muted hover:text-fg">
      See the event
    </Link>
  );
  if (!last || !delivery) {
    return (
      <p className="flex items-center gap-2">
        <StatusMark mark="sending" /> Sending
      </p>
    );
  }
  const { label } = describeOutcome(attemptOutcome(last));
  return (
    <p className="flex flex-wrap items-center gap-x-2">
      <StatusMark mark={delivery.status === 'delivered' ? 'good' : 'bad'} />
      <span>
        {label} in {formatDuration(last.durationMs)}
        {delivery.status === 'dead' && `, gave up after ${plural(delivery.attempts, 'attempt')}`}
        {delivery.status === 'scheduled' && (
          <>
            , next attempt <Countdown iso={delivery.nextAttemptAt} />
          </>
        )}
        {delivery.status === 'in_flight' && ', trying again now'}.
      </span>
      {more}
    </p>
  );
}
