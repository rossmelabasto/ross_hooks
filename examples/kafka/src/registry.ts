import { readFileSync } from 'node:fs';

/** Speaks the REST API that Confluent's registry and Redpanda share. */
export function schemaRegistry(url: string) {
  const call = async (method: string, path: string, body: object) => {
    const response = await fetch(url + path, {
      method,
      headers: { 'content-type': 'application/vnd.schemaregistry.v1+json' },
      body: JSON.stringify(body),
    });
    const answer = (await response.json()) as { message?: string; version?: number };
    return { status: response.status, ...answer };
  };
  return {
    /** Events stay in the topic, so new consumers read old ones and old consumers read new ones. */
    requireCompatibility: (subject: string) =>
      call('PUT', `/config/${subject}`, { compatibility: 'FULL_TRANSITIVE' }),
    /** 409 when the change would break someone. */
    register: (subject: string, file: string) =>
      call('POST', `/subjects/${subject}/versions`, {
        schemaType: 'JSON',
        schema: readFileSync(new URL(`../schemas/${file}`, import.meta.url), 'utf8'),
      }),
  };
}
