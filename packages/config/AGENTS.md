# packages/config

This package is the only place that reads process.env.
- Export one zod schema per runtime (webEnv, workerEnv) and a typed, frozen config object.
- Fail fast: if a required variable is missing or malformed, throw at startup with the variable name (never its value).
- Secrets are never exported to client bundles. Only variables prefixed NEXT_PUBLIC_ may be read in browser code.
- Adding a variable means updating the schema, .env.example and docs/ENV.md in the same commit.
