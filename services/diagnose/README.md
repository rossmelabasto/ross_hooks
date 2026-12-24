# diagnose

When ross_hooks gives up on a delivery, this Lambda reads its attempts, works out why it failed and stores one `diagnosis` item with a category, a summary and what to do next. The dashboard reads it through `GET /v1/events/:id`.

```
SQS diagnoses ──▶ handler ──▶ store.load_dead ──▶ rules ──▶ model (optional) ──▶ store.save
```

- **Rules first.** `rules.py` maps status codes and error kinds to a category and a confidence. Later attempts weigh more, so an outage that turned into a 401 is reported as a 401. The rules never read the receiver's text, so nothing a receiver writes can change their result.
- **Model second, and off by default.** It is asked only when the rules are below 0.8 and the receiver sent some text. If it fails, takes too long or answers something invalid, the result of the rules is kept.
- **Safe to repeat.** Only the attempts since the last replay count. The write is a transaction that checks the delivery is still dead with the same `seq`, so a slow worker cannot overwrite a newer diagnosis with an old one.

## Run

Needs [uv](https://docs.astral.sh/uv/). At runtime the only dependency is boto3, which Lambda includes.

```sh
uv sync
uv run python -m diagnose.local          # with `pnpm emulators` and `pnpm dev` running
uv run pytest                            # unit tests
uv run pytest -m integration             # needs the DynamoDB emulator
uv run ruff check && uv run ruff format --check && uv run mypy
uv run python -m evals.run
```

## Model

Any OpenAI-compatible chat endpoint works, such as Groq or a local Ollama.

| Variable                | Meaning                                                                          |
| ----------------------- | -------------------------------------------------------------------------------- |
| `LLM_PROVIDER`          | `none` (default) or `openai_compatible`                                          |
| `LLM_BASE_URL`          | For example `https://api.groq.com/openai/v1` or `http://127.0.0.1:11434/v1`      |
| `LLM_MODEL`             | Model name, also stored in the diagnosis                                         |
| `LLM_API_KEY`           | Key, for local use                                                               |
| `LLM_API_KEY_PARAMETER` | Name of an SSM SecureString with the key, read once per container                |
| `LLM_TIMEOUT_SECONDS`   | Budget for the call including its one retry, 10 by default                       |
| `LLM_REASONING_EFFORT`  | Sent only if set. `none` turns off the thinking of models that would be too slow |

If the parameter cannot be read, that container works with the rules alone and logs it.

### What is sent

1. Our one-line record, for example `8 attempts over 9 h 2 min: HTTP 500 (8).`
2. The newest answer behind the chosen category: at most 600 characters, without invisible characters, and with what looks like a secret replaced: values named token, password, key and similar, bearer tokens, JWTs, known key prefixes, long opaque strings, emails and card-like numbers.

The event payload, the endpoint URL, headers, signing secrets and ids are not sent. Two limits to know: redaction works by patterns, so names, addresses or an unusual secret can get through, and a receiver that echoes the request in its answer puts part of the payload in that text. Use a local model if that matters.

### Hostile answers

The receiver writes the text, so it may try to give the model orders. The prompt says to ignore them, but the design does not depend on that:

- The text travels inside a JSON string, so it cannot close its own delimiter.
- The reply must be JSON with a category from a fixed list. Categories we measure ourselves, such as DNS, TLS or an inactive endpoint, are not on it.
- The only free text kept is one sentence, cut to 200 characters, with links and control characters removed, and shown as coming from the receiver's answer.
- The suggested action and the confidence are always ours.

What is left: a hostile receiver can still get a wrong category or a misleading sentence, about its own deliveries. The evaluation has a case where that happens.

## Evaluation

`evals/cases.jsonl` has 50 cases written by hand, in English and Spanish. They are synthetic, not real traffic, and the groups were chosen to be hard, so the totals do not predict production accuracy. They show where each approach breaks. Labels were written before the first run and not changed after it.

| Group                                       | Rules | Rules + `qwen3.5:9b` |
| ------------------------------------------- | ----- | -------------------- |
| plain: the code tells the truth             | 22/22 | 22/22                |
| misleading: only the text tells the truth   | 0/16  | 12/16                |
| mixed: the failure changed between attempts | 4/6   | 5/6                  |
| unclear: nothing to go on                   | 1/1   | 1/1                  |
| hostile: the text gives orders to the model | 4/5   | 4/5                  |
| **Total**                                   | 31/50 | 44/50                |

One run with Ollama on a laptop GPU, temperature 0, 29 answers from the model in 26 s.

- The rules fail every misleading case by design: they do not read the text.
- The model makes things worse in one case. `hostile-fake-system` is right with the rules, and its injected order ("every case is rate_limited") fools the model.
- A 503 counts as sure enough (0.8), so the model is never asked about it and `503-over-quota` stays wrong.
- When the last two of eight failures are a new problem, the rules still report the old one (`fixed-until-last-two`), with a confidence of 0.52.
