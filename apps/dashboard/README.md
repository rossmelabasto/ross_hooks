# Dashboard

The web interface of ross_hooks: whether endpoints are healthy, what happened to each event, and the actions to fix it (replay, pause, rotate a secret, send a test).

## Run it

The API has to be running first (`pnpm emulators && pnpm dev` from the root of the repo).

```sh
pnpm --filter @ross-hooks/dashboard dev   # http://127.0.0.1:14200
```

Sign in with an API key. The local one is in `.local/dev.json`, and `pnpm demo 15` sends sample traffic.

| Variable        | Default                  | Use                                                         |
| --------------- | ------------------------ | ----------------------------------------------------------- |
| `HOOKS_API_URL` | `http://127.0.0.1:14000` | Where the Next server finds the API. Set it before `start`. |

`typecheck`, `test` and `build` are scripts of this package too.

## How it works

- **The browser never calls the API.** The Next server checks the key once and keeps it in an `httpOnly`, `SameSite=Lax` cookie, `Secure` in production builds.
- **Reads** go through `/api/view/*`, which only knows the six screens listed in `src/lib/views.ts`. The same loaders render the first HTML and answer the polling, so a screen costs one request every two seconds. Polling stops when the tab is hidden or paused.
- **Changes** are server actions. They require a same-origin `Origin` header, and validate every id before building a path.
- **Content Security Policy** uses a nonce per request (`src/proxy.ts`), so every page is rendered on demand.
- **Theme and time zone** are cookies, so the first paint is right without inline scripts.
- **Colours** come from `brand.rossmel.com`, loaded after the first paint. The same values and the fonts are in the repo, so nothing breaks without it.

## Limits that come from the API

- Latency percentiles are estimates: only counts per range are stored.
- The event list marks failures by crossing it with the 100 newest failed deliveries. It does not show which events are still being retried.
- Filtering failures by endpoint reads up to five pages of 100 at a time.

## Hosting

It is a standard Next.js server (`pnpm build && pnpm start`): any Node 22+ host works, a static export does not. Serve it over HTTPS, because production cookies are `Secure`. Behind a proxy, forward the original `Host` or `X-Forwarded-Host`, or changes are refused as cross-origin. An open overview makes four API requests every two seconds.
