import { randomUUID } from 'node:crypto';
import {
  type Attempt,
  classify,
  type Delivery,
  type DeliveryMessage,
  decideNextStep,
  delaySecondsUntil,
  type Endpoint,
  type HookEvent,
  type SendResult,
  send,
} from '@ross-hooks/core';
import { sign } from '@ross-hooks/signature';
import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';
import type { Deps } from './env.ts';
import { log } from './log.ts';

const EARLY_TOLERANCE_MS = 500;

export function createDeliverer(deps: Deps) {
  const { store, deliveries, config } = deps;

  async function attemptDelivery(
    delivery: Delivery,
    event: HookEvent | undefined,
    endpoint: Endpoint | undefined,
  ): Promise<SendResult> {
    const inactive = (errorMessage: string): SendResult => ({
      durationMs: 0,
      errorKind: 'endpoint_inactive',
      errorMessage,
    });
    if (!event) return inactive('the event expired');
    if (!endpoint) return inactive('the endpoint was deleted');
    if (endpoint.status !== 'active' && event.targetEndpointId !== endpoint.id) {
      return inactive(`the endpoint is ${endpoint.status}`);
    }
    const now = deps.now();
    const secrets = endpoint.secrets
      .filter((secret) => !secret.expiresAt || Date.parse(secret.expiresAt) > now)
      .map((secret) => secret.value);
    // The id stays the same in every retry, so receivers can discard repeats.
    const headers = sign(secrets, delivery.eventId, Math.floor(now / 1000), event.payload);
    return send(endpoint.url, { ...headers }, event.payload, {
      timeoutMs: config.timeoutMs,
      allowPrivate: config.allowPrivateTargets,
    });
  }

  /** Throws when the message has to come back later. */
  async function handle(message: DeliveryMessage): Promise<void> {
    if (message.notBefore - deps.now() > EARLY_TOLERANCE_MS) {
      const delaySeconds = delaySecondsUntil(message.notBefore, deps.now());
      await deliveries.send([{ body: message, delaySeconds, groupId: message.appId }]);
      return;
    }

    const claim = await store.claim(message, config.leaseMs, randomUUID());
    if (claim.kind === 'stale') return;
    if (claim.kind === 'busy') throw new Error('another worker is sending this delivery');

    const { delivery } = claim;
    const [event, endpoint] = await Promise.all([
      store.getEvent(delivery.eventId),
      store.getEndpoint(delivery.appId, delivery.endpointId),
    ]);
    const startedAt = new Date(deps.now()).toISOString();
    const result = await attemptDelivery(delivery, event, endpoint);
    const step = decideNextStep(result, delivery.attempts + 1, config.retrySchedule);
    const attempt: Attempt = {
      appId: delivery.appId,
      eventId: delivery.eventId,
      endpointId: delivery.endpointId,
      n: delivery.totalAttempts + 1,
      startedAt,
      durationMs: result.durationMs,
      outcome: classify(result),
      statusCode: result.statusCode,
      errorKind: result.errorKind,
      errorMessage: result.errorMessage,
      responseSnippet: result.responseSnippet,
    };
    const saved = await store.finish(delivery, attempt, step);
    log(attempt.outcome === 'success' ? 'info' : 'warn', 'attempt finished', {
      eventId: attempt.eventId,
      endpointId: attempt.endpointId,
      n: attempt.n,
      outcome: attempt.outcome,
      statusCode: attempt.statusCode,
      errorKind: attempt.errorKind,
      durationMs: attempt.durationMs,
      next: step.action,
      saved,
    });
    if (!saved || !endpoint) return;

    if (step.action === 'complete') await store.recordEndpointSuccess(endpoint);
    if (step.action === 'give_up' && result.errorKind !== 'endpoint_inactive') {
      const gone = step.disableEndpoint ? 'the receiver answered 410 Gone' : undefined;
      const disabled = await store.recordEndpointFailure(endpoint, config.disableAfter, gone);
      if (disabled) log('warn', 'endpoint disabled', { endpointId: endpoint.id });
    }
  }

  return async (batch: SQSEvent): Promise<SQSBatchResponse> => {
    const results = await Promise.allSettled(
      batch.Records.map(async (record) => handle(JSON.parse(record.body) as DeliveryMessage)),
    );
    // Only the failed messages go back to the queue, not the whole batch.
    return {
      batchItemFailures: results.flatMap((result, index) => {
        if (result.status === 'fulfilled') return [];
        const messageId = batch.Records[index]!.messageId;
        log('warn', 'message returned to the queue', { messageId, error: String(result.reason) });
        return [{ itemIdentifier: messageId }];
      }),
    };
  };
}
