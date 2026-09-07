# Server configuration: YAML plus environment

Status: implemented (September 2026).

The server (`packages/server`) reads one YAML file, `config.yml`, with `${VAR}`
expansion for secrets. Validation is hand-written in `src/config.ts` and produces
specific error messages. Five settings bypass the file entirely and are read straight
from the environment in four different places: `PORT`, `DATA_DIR`, `DATABASE_URL`,
`CONFIG` and `ALLOW_INSECURE`.

That falls short of 12-factor in three ways:

- A value can only come from the environment if the file names it with `${VAR}`. You
  cannot override `publicUrl` or turn a provider off for one deployment without editing
  the file.
- `${VAR}` has no default syntax, so a checked-in file fails unless every variable is
  set, even for local runs.
- The environment-only settings are undocumented and unvalidated, and there is no way
  to print the effective configuration.

This plan keeps the file, adds an environment overlay on top of it, and moves every
setting into one schema.

## Decisions

### No configuration library

There is no pydantic-settings equivalent for Node. `convict` comes closest, but its
schema language has no discriminated unions and no maps with user-chosen keys, and
`auth.providers` is exactly that. `zod-config` and `node-config` bring their own file
layout or unclear nested-env support. Zod is already a root dependency and handles the
union and the map; the environment overlay is a short function of our own.

### Precedence

Lowest to highest:

1. Built-in defaults.
2. `config.yml` (path in `CONFIG`, default `packages/server/config.yml`).
3. Environment variables with the `AI_CHAT_` prefix.

Environment always wins. The prefix matches the desktop app's `AI_CHAT_DATA_DIR`.

Three names stay accepted without the prefix because hosting platforms set them by
convention: `PORT`, `DATABASE_URL` and `CONFIG`. The prefixed form (`AI_CHAT_PORT`)
wins over the bare one if both are set. `ALLOW_INSECURE=1` is removed; it becomes
`AI_CHAT_ALLOW_INSECURE=true`.

### Environment variable naming

- `__` (two underscores) separates path segments: `AI_CHAT_AUTH__PROVIDERS__MICROSOFT__CLIENT_SECRET`
  sets `auth.providers.microsoft.clientSecret`.
- Within a segment, upper snake case maps to the schema's camelCase key by comparing
  with case and underscores removed: `CLIENT_SECRET` matches `clientSecret`,
  `ALLOWED_DOMAINS` matches `allowedDomains`. Matching is schema-driven, so a segment
  that matches no key is an error at startup, not a silent no-op.
- Under `auth.providers` the segment is a provider id. It matches an id from the file
  by the same normalisation (`MY_SSO` matches `my-sso`); if none matches, a new
  provider is created with the segment lowercased. That lets an env-only deployment
  define a provider from scratch.
- Values are strings and are coerced by the schema leaf they land on: booleans accept
  `true`/`false`/`1`/`0`; numbers must parse; string lists (`admins`,
  `allowedDomains`) are comma-separated and trimmed; strings are taken verbatim. A
  variable that addresses a non-leaf (`AI_CHAT_AUTH`) is an error.
- `${VAR}` expansion applies to file values only, never to overlay values.

### `${VAR}` gains a default

`${VAR:-default}` uses the default when `VAR` is unset. `${VAR}` without a default
still fails when unset, since a silently empty secret is worse than a crash.

### Which base applies without a file

Today "no file" means development defaults: password sign-in with open self-signup on
`http://localhost`, insecure allowed. That stays, but only when no `AI_CHAT_*` variable
is set other than the three runtime ones (`AI_CHAT_PORT`, `AI_CHAT_DATABASE_URL`,
`AI_CHAT_DATA_DIR`) and their bare aliases. As soon as any other `AI_CHAT_*` variable
is present the base is the production defaults, the same as an empty file: no provider
enabled, https required, self-signup off. An env-only container therefore has to enable
a provider explicitly and can never inherit open self-signup by accident. The startup
log line names the base that was used.

### One schema for everything

`port`, `dataDir`, `databaseUrl` and `allowInsecure` move into `ServerConfig`. `CONFIG`
stays outside: it is the bootstrap variable that locates the file. `drizzle.config.ts`
keeps reading `DATABASE_URL` directly because drizzle-kit runs outside the server
process; the README says so.

Both the file and the overlay are validated with `.strict()`, so an unknown key in
either is an error. Today unknown file keys are ignored.

Derived values (issuer from a Microsoft tenant or Auth0 domain, default labels,
lowercased header names and domains) are computed in a transform after validation, so
`ServerConfig` keeps its current shape and no consumer changes.

### Printing the effective configuration

`pnpm --filter @ai-chat-tool/server admin config` prints the merged result as YAML with
secrets redacted. Secrets are the schema leaves marked with `.meta({ secret: true })`:
`clientSecret`, `smtp.pass`, and the password inside `databaseUrl`. Each top-level key
is annotated with where it came from (default, file, env) so a wrong override is
visible without reading code.

## Implementation steps

1. **Schema.** Rewrite `src/config.ts` around a zod schema: the top-level object, the
   provider discriminated union on `kind`, `z.record` for `auth.providers`. Keep every
   current error message that carries a path (`config: auth.providers.x: clientId is
   required`) by mapping zod issues to the same format. Add `${VAR:-default}` to
   `expandEnv`. Export `z.infer` types under the existing names.
2. **Overlay.** New `src/config-env.ts`: collect `AI_CHAT_*` and the three bare
   aliases, walk the schema to resolve each path with the normalisation rules above,
   coerce by leaf type, and deep-merge onto the file object. Returns the merged object
   plus a per-top-level-key source map for the print command.
3. **Consumers.** Replace the `process.env` reads in `src/index.ts`, `src/cli.ts`,
   `src/db/index.ts` (`databaseUrl()`) and `scripts/import-sqlite.ts` with fields from
   `loadConfig()`. `loadConfig` no longer takes a port argument.
4. **Print command.** Add `config` to the admin CLI (`src/cli.ts`).
5. **Tests.** Add `node --test` for the server package (`pnpm --filter
   @ai-chat-tool/server test`) covering: precedence, key normalisation, provider id
   matching and creation from env, coercion of each leaf type, unknown key rejection,
   `${VAR:-default}`, and the dev-versus-production base rule. These are pure
   functions, so no database is needed.
6. **Docs.** Update the header of `config.example.yml` with the naming rules and one
   example per rule, the server section of `README.md`, and the Server bullet in
   `CLAUDE.md` (settings are added to the schema in `src/config.ts`, never read from
   `process.env` elsewhere).

## Out of scope

- Reloading configuration without a restart.
- Command-line flags. The CLI takes subcommands, not settings.
- A `.env` file loader. Docker, compose and every platform already inject variables;
  a developer who wants one can use `node --env-file`.
