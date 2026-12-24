'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import {
  deleteEndpoint,
  revealSecret,
  rotateSecret,
  setEndpointStatus,
  updateEndpoint,
} from '@/lib/actions';
import { describeOutcome, endpointName, lastOutcome } from '@/lib/delivery';
import { plural } from '@/lib/format';
import { summarize } from '@/lib/health';
import { useLive } from '@/lib/live';
import type { EndpointView } from '@/lib/views';
import { Ago, Clock } from './clock';
import { DemoLimits, useDemo } from './demo';
import { ConfirmButton } from './dialog';
import { EndpointForm } from './endpoint-form';
import { StateLabel } from './endpoint-list';
import { Notice, type NoticeState } from './notice';
import { ReplayAll } from './replay';
import { SecretValue, VerificationSnippet } from './secret';
import { TestEvent } from './test-event';
import { Button, PageHeader, SectionTitle } from './ui';

export function EndpointDetail({ initial }: { initial: EndpointView }) {
  const router = useRouter();
  const [data, refresh] = useLive(`endpoints/${initial.endpoint.id}`, initial);
  const [notice, setNotice] = useState<NoticeState>();
  const demo = useDemo();
  const { endpoint, dead, moreDead } = data;
  const { id, status } = endpoint;
  const summary = summarize([endpoint], dead)[0]!;
  const name = endpointName(endpoint);

  const say = (text: ReactNode) => {
    setNotice({ tone: 'good', text });
    refresh();
  };

  return (
    <>
      <p className="mb-3 text-sm">
        <Link href="/endpoints" className="link text-muted hover:text-fg">
          All endpoints
        </Link>
      </p>
      <PageHeader
        title={name}
        actions={
          demo ? undefined : status === 'active' ? (
            <ConfirmButton
              label="Pause"
              title="Pause this endpoint?"
              confirm="Pause"
              action={() => setEndpointStatus(id, 'paused')}
              onDone={() => say('Paused. New events skip this endpoint.')}
            >
              <p>
                Events that arrive while it is paused are not kept for it: they will not be sent
                when you resume.
              </p>
              <p>
                Deliveries that were waiting for a retry will end as failed. You can replay those.
              </p>
            </ConfirmButton>
          ) : (
            <ResumeButton
              id={id}
              onDone={() => say('Active again, with its failure count back to zero.')}
              onError={(text) => setNotice({ tone: 'bad', text })}
            />
          )
        }
      >
        <p className="wrap-anywhere font-mono text-sm">{endpoint.url}</p>
      </PageHeader>
      <Notice notice={notice} onClose={() => setNotice(undefined)} />

      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-y border-line py-4">
        <StateLabel state={summary.state} />
        <p className="text-sm">
          {status === 'disabled' &&
            `${endpoint.disabledReason ?? 'Stopped after repeated failures'}. Fix the receiver, then resume.`}
          {status === 'paused' && 'It gets no new events until you resume it.'}
          {status === 'active' &&
            (endpoint.consecutiveFailures > 0
              ? `${plural(endpoint.consecutiveFailures, 'delivery', 'deliveries')} in a row ran out of retries. If this goes on, the endpoint is disabled.`
              : 'No deliveries have run out of retries since the last success.')}
        </p>
      </div>

      {!demo && (
        <Section
          title="Test"
          text={
            <>
              Sends a <code className="font-mono">webhook.test</code> event here, even if the
              endpoint is paused or listens to other types.
            </>
          }
        >
          <TestEvent endpointId={id} />
        </Section>
      )}

      <Section
        title="Failed deliveries"
        text="Out of retries and waiting for you. Replay them once the receiver works."
      >
        {dead.length === 0 ? (
          <p>
            {moreDead
              ? 'None among the 100 newest failures of the app.'
              : 'None. Nothing is waiting to be replayed.'}
          </p>
        ) : (
          <>
            <ul className="divide-y divide-line border-y border-line">
              {dead.slice(0, 5).map((item) => (
                <li
                  key={item.eventId}
                  className="flex flex-wrap items-baseline justify-between gap-x-6 py-2.5"
                >
                  <Link
                    href={`/events/${item.eventId}`}
                    className="link wrap-anywhere font-mono text-sm"
                  >
                    {item.eventType}
                  </Link>
                  <span className="text-sm text-muted">
                    {describeOutcome(lastOutcome(item)).label}, <Ago iso={item.updatedAt} />
                  </span>
                </li>
              ))}
            </ul>
            <div className="mt-4 flex flex-wrap items-center gap-4">
              {status === 'active' && (
                <ReplayAll
                  endpointId={id}
                  target={name}
                  label="Replay all"
                  onNotice={(next) => {
                    setNotice(next);
                    refresh();
                  }}
                />
              )}
              <Link href={`/failed?endpoint=${id}`} className="link text-sm">
                See {dead.length === 1 ? 'it' : `all ${dead.length}${moreDead ? '+' : ''}`}
              </Link>
            </div>
          </>
        )}
      </Section>

      {demo ? (
        <DemoLimits />
      ) : (
        <>
          <Section
            title="Signing secret"
            text="Your receiver uses it to check that a request is genuine. Keep it out of code and logs."
          >
            <Secret id={id} />
          </Section>

          <Section
            title="Settings"
            text="Changes apply to the next attempt, retries of older events included."
          >
            <EndpointForm
              key={endpoint.id}
              endpoint={initial.endpoint}
              submitLabel="Save changes"
              action={(form) => updateEndpoint(id, form)}
              onDone={() => say('Changes saved.')}
            />
          </Section>

          <Section
            title="Delete"
            text="Stops all deliveries to this URL. Past events and their attempts stay visible."
          >
            <ConfirmButton
              label="Delete endpoint"
              title="Delete this endpoint?"
              confirm="Delete endpoint"
              variant="danger"
              action={() => deleteEndpoint(id)}
              onDone={() => router.replace('/endpoints')}
            >
              <p className="wrap-anywhere">
                <span className="text-fg">{name}</span> stops getting events and its secret is lost.
                This cannot be undone.
              </p>
              {dead.length > 0 && (
                <p>
                  {plural(dead.length, 'failed delivery', 'failed deliveries')} can no longer be
                  replayed.
                </p>
              )}
            </ConfirmButton>
          </Section>
        </>
      )}
    </>
  );
}

function Section({
  title,
  text,
  children,
}: {
  title: string;
  text: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-x-14 gap-y-4 border-b border-line py-10 last:border-b-0 lg:grid-cols-[18rem_minmax(0,1fr)]">
      <div>
        <SectionTitle>{title}</SectionTitle>
        <p className="mt-1 max-w-[60ch] text-sm text-muted">{text}</p>
      </div>
      <div className="min-w-0 max-w-3xl">{children}</div>
    </section>
  );
}

function ResumeButton({
  id,
  onDone,
  onError,
}: {
  id: string;
  onDone: () => void;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="primary"
      busy={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const result = await setEndpointStatus(id, 'active');
          if (result.ok) onDone();
          else onError(result.message);
        } catch {
          onError('The dashboard server did not answer. Try again.');
        } finally {
          setBusy(false);
        }
      }}
    >
      Resume
    </Button>
  );
}

function Secret({ id }: { id: string }) {
  const [secret, setSecret] = useState<string>();
  const [previousExpiresAt, setPreviousExpiresAt] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const reveal = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await revealSecret(id);
      if (result.ok) setSecret(result.data.secret);
      else setError(result.message);
    } catch {
      setError('The dashboard server did not answer. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {previousExpiresAt && (
        <p role="status">
          This is the new secret. Requests are signed with both until{' '}
          <Clock iso={previousExpiresAt} date />. Update your receiver before then.
        </p>
      )}
      {secret && <SecretValue secret={secret} />}
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        {secret ? (
          <Button onClick={() => setSecret(undefined)}>Hide secret</Button>
        ) : (
          <Button busy={busy} onClick={reveal}>
            Show secret
          </Button>
        )}
        <ConfirmButton
          label="Rotate secret"
          title="Rotate the signing secret?"
          confirm="Rotate"
          action={() => rotateSecret(id)}
          onDone={(result) => {
            setSecret(result.secret);
            setPreviousExpiresAt(result.previousExpiresAt);
          }}
        >
          <p>
            You get a new secret. For 24 hours every request carries two signatures, one per secret,
            so the receiver keeps working while you change it.
          </p>
        </ConfirmButton>
      </div>
      <details>
        <summary className="link w-fit list-none text-sm text-muted hover:text-fg">
          Show how to verify a request
        </summary>
        <div className="mt-4">
          <VerificationSnippet />
        </div>
      </details>
    </div>
  );
}
