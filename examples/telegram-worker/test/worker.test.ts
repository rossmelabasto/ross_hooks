import { generateSecret, sign } from '@ross-hooks/signature';
import { afterEach, expect, it, vi } from 'vitest';
import worker from '../src/index.ts';

const env = {
  WEBHOOK_SECRET: generateSecret(),
  TELEGRAM_BOT_TOKEN: 'token',
  TELEGRAM_CHAT_ID: '1',
};
const telegram = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'));
vi.stubGlobal('fetch', telegram);
afterEach(() => telegram.mockClear());

const post = (event: object, secret = env.WEBHOOK_SECRET) => {
  const body = JSON.stringify(event);
  const headers = { ...sign([secret], 'evt_1', Math.floor(Date.now() / 1000), body) };
  return worker.fetch(new Request('https://worker', { method: 'POST', headers, body }), env);
};
const failed = { type: 'deploy.failed', data: { project: 'ross_packages', url: 'https://run' } };

it('sends a readable message', async () => {
  expect((await post(failed)).status).toBe(200);
  const sent = JSON.parse(telegram.mock.calls[0]![1].body as string);
  expect(sent).toMatchObject({
    chat_id: '1',
    text: 'Falló un despliegue: ross_packages\nhttps://run',
  });
  expect(sent).not.toHaveProperty('parse_mode');
});

it('ignores requests that ross_hooks did not sign', async () => {
  expect((await post(failed, generateSecret())).status).toBe(401);
  expect(telegram).not.toHaveBeenCalled();
});

it('asks for a retry when Telegram fails, without showing the token', async () => {
  telegram.mockResolvedValueOnce(new Response('bad', { status: 500 }));
  const answer = await post({ type: 'anything.else', data: null });
  expect(answer.status).toBe(502);
  expect(await answer.text()).not.toContain('token');
});
