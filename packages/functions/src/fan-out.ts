import { type Endpoint, type HookEvent, matchesEventType, type Store } from '@ross-hooks/core';

/** Safe to repeat: a delivery that already exists is left alone. */
export async function fanOut(store: Store, event: HookEvent, endpoints: Endpoint[]): Promise<void> {
  const targets = endpoints.filter((endpoint) =>
    event.targetEndpointId
      ? endpoint.id === event.targetEndpointId
      : endpoint.status === 'active' && matchesEventType(endpoint.eventTypes, event.type),
  );
  await Promise.all(targets.map((endpoint) => store.createDelivery(event, endpoint.id)));
  await store.setEndpointCount(event.id, targets.length);
}
