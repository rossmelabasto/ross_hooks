# ross-hooks-mcp

Ask Claude, or any assistant that speaks MCP, what happened with your webhooks: "what failed today, and why?"

It reads from [ross_hooks](https://github.com/rossmelabasto/ross_hooks). It can also send failed deliveries again, only if you allow it.

## Set up

Not on npm yet. From a clone of the repository, with Node 22.18 or newer:

```bash
pnpm install && pnpm --filter ross-hooks-mcp run build
claude mcp add ross_hooks -s user \
  -e ROSS_HOOKS_URL=https://your-api.example.com \
  -e ROSS_HOOKS_KEY_FILE=$HOME/.config/ross-hooks/read-key \
  -- node "$PWD/packages/mcp/dist/cli.js"
```

The file has only the API key. Use a read-only one (`pnpm admin create-read-key <app id>`). To let the assistant send deliveries again, use a full key and add `--allow-replays` at the end.

## Tools

| Tool                                         | What it answers                                            |
| -------------------------------------------- | ---------------------------------------------------------- |
| `list_failed_deliveries`                     | What ran out of attempts, each with its diagnosis          |
| `get_event`                                  | One event: data, deliveries, latest attempts, diagnoses    |
| `list_events`, `list_endpoints`, `get_stats` | What was published, who receives it, hourly numbers        |
| `replay_delivery`, `replay_failed`           | Send one, or up to 100, again. Only with `--allow-replays` |

## What the assistant sees

- **Addresses of receivers are cut to the site.** In Slack or Discord the rest of the address works as a password. Signing secrets are never requested.
- **Text from other systems is marked as data.** A receiver can answer with anything, including orders for the model. Hidden characters are removed and long text is cut. This lowers the risk and does not remove it: that is why sending again is off by default.
- **The data of an event is shown** when the assistant opens it. If your events carry personal data, it goes to the model you use.
