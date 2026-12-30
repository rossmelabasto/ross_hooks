import { SignatureError, verify } from '@ross-hooks/signature';

export interface Env {
  WEBHOOK_SECRET: string;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_CHAT_ID: string;
}

interface Event {
  type: string;
  data: { project?: string; url?: string; message?: string } | null;
}

const TITLES: Record<string, string> = {
  'deploy.failed': 'Falló un despliegue',
  'ci.failed': 'Fallaron las pruebas',
  'release.failed': 'Falló un lanzamiento',
  'job.failed': 'Falló una tarea',
  'heartbeat.missed': 'No dio señales',
  'heartbeat.recovered': 'Volvió a dar señales',
  'webhook.test': 'Prueba de ross_hooks',
};

export function describe({ type, data }: Event): string {
  const title = TITLES[type] ?? type;
  const heading = data?.project ? `${title}: ${data.project}` : title;
  return [heading, data?.message, data?.url].filter(Boolean).join('\n').slice(0, 4000);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== 'POST') return new Response('POST only', { status: 405 });
    // The signature covers the exact bytes, so check it before parsing.
    const body = await request.text();
    try {
      verify(env.WEBHOOK_SECRET, request.headers, body);
    } catch (error) {
      if (!(error instanceof SignatureError)) throw error;
      return new Response(error.reason, { status: 401 });
    }

    // Plain text: with a parse mode, the content of an event could break or alter the message.
    const answer = await fetch(
      `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          chat_id: env.TELEGRAM_CHAT_ID,
          text: describe(JSON.parse(body) as Event),
          link_preview_options: { is_disabled: true },
        }),
      },
    );
    // Any failure answers 502, and ross_hooks tries again later.
    return answer.ok
      ? new Response('sent')
      : new Response(`Telegram answered ${answer.status}`, { status: 502 });
  },
};
