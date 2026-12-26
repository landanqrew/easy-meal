# Deployment Guide

Easy Meal deploys as a single Vercel project backed by a Neon Postgres database.

## How it works

`bun run build:vercel` (`scripts/build-vercel.ts`) writes Vercel's [Build Output API](https://vercel.com/docs/build-output-api/v3) layout to `.vercel/output/`:

| Output | Source | Served at |
|--------|--------|-----------|
| `static/` | Vite build of `packages/web` | `/*` (SPA fallback to `index.html`) |
| `functions/api.func/` | `packages/api/src/vercel.ts` bundled into one file | `/api/*`, `/health` and `/.well-known/oauth-*` |

The frontend and API share one origin, so auth cookies work without CORS or a proxy. The API function runs on Node.js 22 with a 60 second timeout; the Bun server (`packages/api/src/index.ts`) is still used for local development.

## 1. Create the Neon database

1. Create a project at [neon.tech](https://neon.tech) (or through the Neon integration in the Vercel marketplace).
2. Copy both connection strings from the Neon dashboard:
   - **Pooled** (host contains `-pooler`): used by the app at runtime and by production builds to run migrations.
   - **Direct** (no `-pooler`): used for data migration.

Both need `?sslmode=require`.

### Migrating data from Cloud SQL

```bash
# Dump from Cloud SQL (via Cloud SQL Auth Proxy on localhost:5432)
pg_dump --no-owner --no-acl -Fc \
  "postgresql://easymeal:PASSWORD@localhost:5432/easymeal" > easymeal.dump

# Restore into Neon using the DIRECT connection string
pg_restore --no-owner --no-acl -d "DIRECT_NEON_URL" easymeal.dump
```

For a fresh database there is nothing to do: the first production deployment creates the schema by running the migrations (see [Database migrations](#database-migrations)).

## 2. Create the Vercel project

1. Import the GitHub repository in Vercel.
2. Leave **Root Directory** as the repository root. `vercel.json` sets the install and build commands and disables framework detection.
3. Add the environment variables below, then deploy.

Every push to `main` deploys to production and applies pending database migrations; every other branch gets a preview deployment. CI (`.github/workflows/ci.yml`) still runs typecheck, lint and tests on GitHub.

## 3. Environment variables

| Variable | Environments | Value |
|----------|--------------|-------|
| `DATABASE_URL` | All | Neon **pooled** connection string. Production builds need it too, to run migrations |
| `BETTER_AUTH_SECRET` | All | `openssl rand -base64 32` |
| `OPENROUTER_API_KEY` | All | OpenRouter API key (API fails to start in production without it) |
| `AI_MODEL` | Optional | OpenRouter model id; defaults to `google/gemini-3.8-flash` |
| `GOOGLE_CLIENT_ID` | All | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | All | Google OAuth client secret |
| `BETTER_AUTH_URL` | Production | `https://your-domain` |
| `FRONTEND_URL` | Production | `https://your-domain` |
| `NODE_ENV` | All | `production` |
| `SENTRY_DSN` | Optional | Sentry DSN |

Leave `BETTER_AUTH_URL` and `FRONTEND_URL` unset for previews: the API falls back to the deployment's own `VERCEL_URL`.

## 4. Google OAuth

In Google Cloud Console → Credentials, add to the OAuth client:

- **Authorized JavaScript origin**: `https://your-domain`
- **Authorized redirect URI**: `https://your-domain/api/auth/callback/google`

Preview URLs change per deployment, so Google sign-in only works on production. Email/password sign-in works on previews.

## 5. MCP server

AI assistants connect to `https://your-domain/api/mcp`. They register themselves, then send the user through the normal login and a consent page (OAuth 2.1), so there are no keys to configure.

- **Database**: the OAuth tables (`jwks` and `oauth_*`) are created by migration `0003`, applied on deploy.
- **URLs**: `BETTER_AUTH_URL` determines the MCP server's identity, and `FRONTEND_URL` where the login and consent pages live. Changing `BETTER_AUTH_URL` invalidates existing connections.
- **Access**: a connection can act on the user's whole household. Access tokens last 1 hour and are renewed with refresh tokens valid for 30 days. Users can disconnect an app from their profile page, which cuts off its access immediately.

To connect from Claude Code:

```bash
claude mcp add --transport http easy-meal https://your-domain/api/mcp
```

## Database migrations

Production builds apply pending migrations from `packages/api/drizzle` with `bun run db:migrate`, after the build succeeds and before the deployment goes live. Only builds with `VERCEL_ENV=production` migrate; previews and local builds never do. A failed migration fails the build, so the previous deployment keeps serving. A production build without `DATABASE_URL` fails immediately.

- **`db:push` is for local development only.** Never run it against production.
- **To change the schema**, edit `packages/api/src/db/*.ts`, run `bun run db:generate`, review the generated SQL and commit it with the code. CI fails if the schema changed without a matching migration.
- **Migrations must work with the code that is already live.** The previous deployment keeps serving while the new build migrates, so for a moment the old code runs against the new schema. Removing or renaming a column therefore takes two deploys: first ship code that no longer uses the column, then ship the migration that drops or renames it.
- Migration history lives in `drizzle.__drizzle_migrations`.

## Limits to know

- **Uploads**: Vercel caps function request bodies at 4.5 MB, so recipe import accepts files up to 4 MB.
- **Rate limiting** is in-memory per function instance, so it is best-effort rather than a global limit.
- **Timeouts**: AI routes must finish within the function's 60 second `maxDuration` (set in `scripts/build-vercel.ts`).

## Testing the build locally

```bash
bun run build:vercel
# Serve the bundled function with plain Node
node -e "import('./.vercel/output/functions/api.func/index.mjs').then(m => require('http').createServer(m.default).listen(4010))"
curl localhost:4010/health
```

## Rollback

In the Vercel dashboard, open a previous production deployment and choose **Instant Rollback**.

A rollback only changes the code: migrations that already ran stay applied, so the rolled-back code runs against the newer schema. To undo a migration, write a new migration that reverses it, or restore the database from a Neon branch.
