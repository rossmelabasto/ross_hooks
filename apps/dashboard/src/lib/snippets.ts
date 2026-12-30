export const NODE_SNIPPET = `import { createHmac, timingSafeEqual } from 'node:crypto';

// rawBody: the request body as text, before JSON.parse
export function verifyWebhook(secret, headers, rawBody) {
  const id = headers['webhook-id'];
  const timestamp = headers['webhook-timestamp'];
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!id || !(age <= 300)) return false;

  const key = Buffer.from(secret.replace('whsec_', ''), 'base64');
  if (key.length === 0) throw new Error('The webhook secret is empty');
  const expected = createHmac('sha256', key)
    .update(\`\${id}.\${timestamp}.\${rawBody}\`)
    .digest();

  return (headers['webhook-signature'] ?? '').split(' ').some((item) => {
    const [version, value] = item.split(',');
    const received = Buffer.from(value ?? '', 'base64');
    return version === 'v1' && received.length === expected.length
      && timingSafeEqual(received, expected);
  });
}
`;

export const PYTHON_SNIPPET = `import base64, hashlib, hmac, time

# raw_body: the request body as bytes, before json.loads
def verify_webhook(secret: str, headers, raw_body: bytes) -> bool:
    msg_id = headers.get("webhook-id", "")
    timestamp = headers.get("webhook-timestamp", "")
    if not msg_id or not timestamp.isdigit():
        return False
    if abs(time.time() - int(timestamp)) > 300:
        return False

    key = base64.b64decode(secret.removeprefix("whsec_"))
    if not key:
        raise ValueError("The webhook secret is empty")
    signed = f"{msg_id}.{timestamp}.".encode() + raw_body
    digest = hmac.new(key, signed, hashlib.sha256).digest()
    expected = "v1," + base64.b64encode(digest).decode()

    received = headers.get("webhook-signature", "").split(" ")
    return any(hmac.compare_digest(expected.encode(), item.encode()) for item in received)
`;

export const sendEventSnippet = (apiUrl: string) => `curl -X POST ${apiUrl}/v1/events \\
  -H "Authorization: Bearer $ROSS_HOOKS_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: invoice-1042-paid" \\
  -d '{"type":"invoice.paid","data":{"invoiceId":"INV-1042","total":120}}'
`;

export const beatSnippet = (
  apiUrl: string,
) => `curl -X POST ${apiUrl}/v1/heartbeats/nightly-backup \\
  -H "Authorization: Bearer $ROSS_HOOKS_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"everyMinutes":1440,"graceMinutes":60}'
`;
