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
   - **Pooled** (host contains `-pooler`): used by the app at runtime.
   - **Direct** (no `-pooler`): used for schema changes and data migration.

Both need `?sslmode=require`.

### Migrating data from Cloud SQL

```bash
# Dump from Cloud SQL (via Cloud SQL Auth Proxy on localhost:5432)
pg_dump --no-owner --no-acl -Fc \
  "postgresql://easymeal:PASSWORD@localhost:5432/easymeal" > easymeal.dump

# Restore into Neon using the DIRECT connection string
pg_restore --no-owner --no-acl -d "DIRECT_NEON_URL" easymeal.dump
```

For a fresh database, push the schema instead:

```bash
DATABASE_URL="DIRECT_NEON_URL" bun run db:push
```

## 2. Create the Vercel project

1. Import the GitHub repository in Vercel.
2. Leave **Root Directory** as the repository root. `vercel.json` sets the install and build commands and disables framework detection.
3. Add the environment variables below, then deploy.

Every push to `main` deploys to production; every other branch gets a preview deployment. CI (`.github/workflows/ci.yml`) still runs typecheck, lint and tests on GitHub.

## 3. Environment variables

| Variable | Environments | Value |
|----------|--------------|-------|
| `DATABASE_URL` | All | Neon **pooled** connection string |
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

- **Database**: the OAuth tables must exist before clients can connect. For an existing database, run `db:push` against the **direct** connection string and review the changes it lists; they should only add the `jwks` and `oauth_*` tables.
- **URLs**: `BETTER_AUTH_URL` determines the MCP server's identity, and `FRONTEND_URL` where the login and consent pages live. Changing `BETTER_AUTH_URL` invalidates existing connections.
- **Access**: a connection can act on the user's whole household. Access tokens last 1 hour and are renewed with refresh tokens valid for 30 days. Users can disconnect an app from their profile page, which cuts off its access immediately.

To connect from Claude Code:

```bash
claude mcp add --transport http easy-meal https://your-domain/api/mcp
```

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
