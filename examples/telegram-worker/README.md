# Telegram alerts

A Cloudflare Worker that receives webhooks from ross_hooks, checks their signature and sends a Telegram message. It is what tells me when a deploy of my projects fails.

A repeated webhook would only repeat a message, so it does not keep the ids it has seen. A receiver that charges money or creates records must.

```bash
npx wrangler deploy
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID
npx wrangler secret put WEBHOOK_SECRET   # shown when the endpoint is created
```
