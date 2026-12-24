'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { createEndpoint } from '@/lib/actions';
import { endpointName } from '@/lib/delivery';
import type { PublicEndpoint } from '@/lib/types';
import { EndpointForm } from './endpoint-form';
import { SecretValue, VerificationSnippet } from './secret';
import { TestEvent } from './test-event';
import { PageHeader, SectionTitle } from './ui';

export function NewEndpoint() {
  const [created, setCreated] = useState<{ endpoint: PublicEndpoint; secret: string }>();
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!created) return;
    top.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [created]);

  if (!created) {
    return (
      <>
        <PageHeader title="New endpoint">
          <p>It gets matching events from the moment you create it, not earlier ones.</p>
        </PageHeader>
        <EndpointForm submitLabel="Create endpoint" action={createEndpoint} onDone={setCreated} />
      </>
    );
  }

  const { endpoint, secret } = created;
  return (
    <div ref={top} tabIndex={-1}>
      <PageHeader title="Endpoint created">
        <p>
          <Link href={`/endpoints/${endpoint.id}`} className="link wrap-anywhere text-fg">
            {endpointName(endpoint)}
          </Link>{' '}
          is active and already gets events.
        </p>
      </PageHeader>
      <ol className="max-w-3xl space-y-10">
        <li>
          <SectionTitle>1. Save the signing secret</SectionTitle>
          <p className="mb-3 mt-1 text-muted">
            Store it in your receiver’s configuration, not in its code. You can see it again on the
            endpoint’s page.
          </p>
          <SecretValue secret={secret} />
        </li>
        <li>
          <SectionTitle>2. Check every request</SectionTitle>
          <p className="mb-3 mt-1 text-muted">
            Anyone can send a POST to your URL. The signature proves that this one is genuine and
            recent.
          </p>
          <VerificationSnippet />
        </li>
        <li>
          <SectionTitle>3. Try it</SectionTitle>
          <p className="mb-3 mt-1 text-muted">
            Sends a <code className="font-mono text-sm">webhook.test</code> event to this endpoint
            only.
          </p>
          <TestEvent endpointId={endpoint.id} />
        </li>
      </ol>
    </div>
  );
}
