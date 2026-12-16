# Environment variables

`@osquest/config` is the only package that reads `process.env` (the sole framework
exception is the `NEXT_RUNTIME` check in `apps/web/src/instrumentation.ts`, which is not
application configuration). Every variable is validated with zod at startup, and the
process exits with a message naming the missing or malformed variables. Values are never
included in error messages.

## Where env files live

| File | Committed | Purpose |
| --- | --- | --- |
| `.env.example` | yes | Local development placeholders. `pnpm dev` copies it to `.env` when `.env` is missing. |
| `.env` | no | Your local values. Existing shell/CI variables take precedence over this file. |
| `.env.test` | yes | Safe dummy values for tests, matching the CI Postgres service (`osquest_test`). |
| `.env.local`, `.env.*.local` | no | Ignored if you create them. |

Loading order when `loadWebEnv()` / `loadWorkerEnv()` is called without an explicit source:

1. The variable is already in `process.env` (shell, CI, or host) — it wins.
2. Otherwise the value from the repository root `.env` is used, if that file exists.
3. Otherwise the variable is missing and validation fails with an `EnvValidationError`.

In production (Vercel, Railway, Fly) there is no `.env` file or workspace marker on disk,
so the config package validates the host-provided environment directly.

## Runtime matrix

`webEnv` is exported by `@osquest/config/web`; `workerEnv` by `@osquest/config/worker`.
Both are frozen objects validated when their module is imported. Each schema strips
variables that belong to the other runtime, so a runtime only ever receives what it needs.

| Variable | Web | Worker | Format / notes |
| --- | --- | --- | --- |
| `DATABASE_URL` | required | required | `postgres://` or `postgresql://` URL. Local default: `postgresql://osquest:osquest@localhost:5432/osquest`. |
| `GITHUB_TOKENS` | not read | required | Comma-separated token pool, at least one token, no whitespace inside tokens, trimmed and deduplicated into `readonly string[]`. Never exposed to web code. |
| `AUTH_SECRET` | required | not read | At least 32 characters. Generate with `openssl rand -base64 32`. Used by Auth.js. |
| `AUTH_GITHUB_ID` | required | not read | GitHub OAuth app client ID. |
| `AUTH_GITHUB_SECRET` | required | not read | GitHub OAuth app client secret. |
| `RESEND_API_KEY` | required | not read yet | Resend API key for transactional email. The worker does not load it until worker-side notifications need email. |
| `ADMIN_GITHUB_IDS` | required | not read | Comma-separated numeric GitHub user IDs, at least one, trimmed and deduplicated. Kept as strings (never JS numbers) because GitHub IDs are bigint. |
| `REVALIDATE_SECRET` | required | required | At least 32 characters. Shared by the web revalidation endpoint and the worker that calls it. |
| `SITE_URL` | required | required | `http://` or `https://` URL. Trailing slashes are stripped. Local default: `http://localhost:3000`. |
| `LOG_LEVEL` | optional | optional | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, or `silent`. Defaults to `info`. |

### Why the split

- `apps/web` must never call the GitHub API directly, so it cannot see `GITHUB_TOKENS`.
- `apps/worker` has no auth, admin or email responsibilities yet, so it does not receive
  those secrets. If a later part needs one (for example worker-sent notification emails),
  update the worker schema, `.env.example`, and this document in the same commit.
- Web-only variables are absent from the worker config and vice versa. A missing variable
  for the other runtime is never an error.

## Usage

```ts
// apps/web server code (validated on first import, then frozen)
import { webEnv } from "@osquest/config/web";

// apps/worker code (validated on first import, then frozen)
import { workerEnv } from "@osquest/config/worker";

// Tests or scripts that want to validate an explicit object
import { EnvValidationError, parseWebEnv, parseWorkerEnv } from "@osquest/config";
```

- `apps/web/src/instrumentation.ts` calls `loadWebEnv()` when the Next.js server starts.
  `pnpm --filter @osquest/web dev` with a missing required variable exits immediately with
  a message such as:
  `Invalid web environment: AUTH_SECRET: is required. See docs/ENV.md.`
- `apps/worker/src/index.ts` imports `@osquest/config/worker` inside its entrypoint. A bad
  environment exits non-zero before the worker logs `ready`.
- Importing `@osquest/config` (the package root) does **not** validate anything eagerly; it
  only exports schemas, parsers, loaders and error types. Use the `./web`, `./worker` and
  `./test` subpaths for runtime-specific behaviour.

### `.env.test` loader

Tests should call `loadTestEnv()` from `@osquest/config/test` (or the package root) before
reading `process.env` or dynamically importing `@osquest/config/web` /
`@osquest/config/worker`:

```ts
import { loadTestEnv, parseWebEnv } from "@osquest/config";

loadTestEnv(); // loads <repo root>/.env.test, overriding ambient values by default
const env = parseWebEnv(process.env);
```

`loadTestEnv({ override: false })` keeps ambient values, and `loadTestEnv({ path })` loads a
different file. The default override makes tests deterministic and hermetic. `.env.test`
contains only fake credentials and is safe to commit.

## Adding a variable

In one commit:

1. Add it to the correct schema(s) in `packages/config/src/web-schema.ts` and/or
   `worker-schema.ts`.
2. Add a placeholder to `.env.example` (and `.env.test` if tests need it).
3. Document it in the table above and explain whether it is required in web, worker, or both.
4. Add a test in `packages/config/src/env.test.ts` covering the unhappy path.

## Security rules

- Never log env objects or raw values. `EnvValidationError` exposes `runtime`, `variables`
  and a message containing variable names and reasons only.
- Never commit `.env` or real secrets. Only `.env.example` and the fake `.env.test` values
  are tracked.
- Secrets are server-only. Anything exposed to browser bundles must use the `NEXT_PUBLIC_`
  prefix and must never contain credentials.
- Never store GitHub OAuth access tokens in the database (see root `AGENTS.md`).
