import {
  attemptOutcome,
  describeOutcome,
  STATUS_LABEL,
  type TimelineStep,
  timeline,
} from '@/lib/delivery';
import { capitalize, formatDuration, humanize, plainText, plural } from '@/lib/format';
import type { Attempt, Delivery, Diagnosis } from '@/lib/types';
import { Clock, Countdown } from './clock';
import { StatusMark } from './ui';

const DELIVERY_MARK = {
  delivered: 'good',
  dead: 'bad',
  scheduled: 'waiting',
  in_flight: 'sending',
} as const;

export function DeliveryStatusLabel({ delivery }: { delivery: Delivery }) {
  return (
    <span className="flex items-center gap-2 font-medium">
      <StatusMark mark={DELIVERY_MARK[delivery.status]} />
      {STATUS_LABEL[delivery.status]}
    </span>
  );
}

/** Longer waits draw a longer line. Logarithmic: waits go from two seconds to six hours. */
const gapHeight = (ms: number) => Math.round(24 + 5 * Math.log2(1 + ms / 1000));

function Gap({ height, children }: { height: number; children: React.ReactNode }) {
  return (
    <li className="grid grid-cols-[0.875rem_1fr] items-center gap-x-4 text-sm text-muted">
      <svg width="14" height={height} aria-hidden="true" className="stroke-line">
        <line x1="7" x2="7" y1="0" y2={height - 3} strokeWidth="2" />
      </svg>
      <span>{children}</span>
    </li>
  );
}

function Step({ step: { attempt } }: { step: TimelineStep }) {
  const { label, detail } = describeOutcome(attemptOutcome(attempt));
  const answer = attempt.responseSnippet && plainText(attempt.responseSnippet);
  return (
    <li className="grid grid-cols-[0.875rem_1fr] gap-x-4 relative before:absolute before:bottom-0 before:left-1.5 before:top-6 before:w-0.5 before:bg-line last:before:hidden [&:has(+[data-end])]:before:hidden">
      <StatusMark mark={attempt.outcome === 'success' ? 'good' : 'bad'} className="mt-1 size-3.5" />
      <div className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-4">
          <span className="font-medium">{label}</span>
          <span className="text-sm tabular-nums text-muted">
            Attempt {attempt.n} · <Clock iso={attempt.startedAt} />
            {attempt.errorKind !== 'endpoint_inactive' &&
              ` · took ${formatDuration(attempt.durationMs)}`}
          </span>
        </div>
        {detail && <p className="wrap-anywhere text-sm text-muted">{capitalize(detail)}</p>}
        {answer && (
          <details className="group mt-0.5 text-sm">
            <summary className="flex min-w-0 list-none items-baseline gap-2 text-muted hover:text-fg">
              <span className="link shrink-0">Response</span>
              <code className="truncate font-mono text-xs group-open:invisible">{answer}</code>
            </summary>
            <pre className="wrap-anywhere mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-ui bg-bg-2 p-3 font-mono text-xs leading-5">
              <bdi>{answer}</bdi>
            </pre>
          </details>
        )}
      </div>
    </li>
  );
}

export function DeliveryTimeline({
  delivery,
  attempts,
}: {
  delivery: Delivery;
  attempts: Attempt[];
}) {
  const steps = timeline(delivery, attempts);
  // A replay that has not been attempted yet has no step to carry its label.
  const replayPending = delivery.attempts === 0 && steps.length > 0;
  return (
    <ol>
      {steps.flatMap((step) => {
        const row = <Step key={step.attempt.n} step={step} />;
        if (step.waitedMs === undefined) return [row];
        const waited = formatDuration(step.waitedMs);
        return [
          <Gap key={`wait-${step.attempt.n}`} height={gapHeight(step.waitedMs)}>
            {step.replayed ? `Replayed ${waited} later` : `Waited ${waited}`}
          </Gap>,
          row,
        ];
      })}
      {delivery.status === 'scheduled' && (
        <>
          {steps.length > 0 && <Gap height={28}>{replayPending && 'Replay requested'}</Gap>}
          <li className="grid grid-cols-[0.875rem_1fr] items-center gap-x-4">
            <StatusMark mark="waiting" />
            <span>
              {steps.length === 0 ? 'First attempt' : 'Next attempt'}{' '}
              <Countdown iso={delivery.nextAttemptAt} />
            </span>
          </li>
        </>
      )}
      {delivery.status === 'in_flight' && (
        <>
          {steps.length > 0 && <Gap height={28}>{replayPending && 'Replay requested'}</Gap>}
          <li className="grid grid-cols-[0.875rem_1fr] items-center gap-x-4">
            <StatusMark mark="sending" />
            <span>Waiting for the receiver to answer</span>
          </li>
        </>
      )}
      {delivery.status === 'dead' && (
        <li data-end className="mt-3 pl-7.5 text-sm text-muted">
          Gave up after {plural(delivery.attempts, 'attempt')}
          {delivery.totalAttempts > delivery.attempts && ' since the last replay'}. It will not be
          retried unless you replay it.
        </li>
      )}
    </ol>
  );
}

export function DiagnosisNote({ diagnosis }: { diagnosis: Diagnosis }) {
  const confidence = Math.round(diagnosis.confidence * 100);
  return (
    <section className="mb-6 rounded-ui bg-bg-2 px-4 py-4 sm:px-5">
      <h4 className="font-display text-base font-semibold">
        Likely cause: {humanize(diagnosis.category)}
      </h4>
      <p className="wrap-anywhere mt-1 max-w-[70ch] whitespace-pre-line">
        {plainText(diagnosis.summary)}
      </p>
      <p className="wrap-anywhere mt-3 max-w-[70ch] whitespace-pre-line">
        <span className="font-medium">What to do: </span>
        {plainText(diagnosis.suggestedAction)}
      </p>
      <p className="mt-3 text-sm text-muted">
        {diagnosis.source === 'rules'
          ? 'Matched by a fixed rule'
          : `Written by a language model${diagnosis.model ? ` (${diagnosis.model})` : ''}, check it before acting`}
        {' · '}
        {confidence}% confidence
      </p>
    </section>
  );
}
