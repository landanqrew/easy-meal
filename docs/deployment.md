# Deployment Guide

Easy Meal deploys as a single Vercel project backed by a Neon Postgres database.

## How it works

`bun run build:vercel` (`scripts/build-vercel.ts`) writes Vercel's [Build Output API](https://vercel.com/docs/build-output-api/v3) layout to `.vercel/output/`:

| Output | Source | Served at |
|--------|--------|-----------|
| `static/` | Vite build of `packages/web` | `/*` (SPA fallback to `index.html`) |
| `functions/api.func/` | `packages/api/src/vercel.ts` bundled into one file | `/api/*` and `/health` |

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
2. Leave **Root Directory** as the repository root and set **Application Preset** to **Other**. Vercel may detect `packages/api` and `packages/web` and suggest the "Services" preset or separate projects; decline both, since `scripts/build-vercel.ts` builds everything into one deployment. `vercel.json` sets the install and build commands.
3. Add the environment variables below, then deploy.

Every push to `main` deploys to production; every other branch gets a preview deployment. CI (`.github/workflows/ci.yml`) still runs typecheck, lint and tests on GitHub.

## 3. Environment variables

| Variable | Environments | Value |
|----------|--------------|-------|
| `DATABASE_URL` | All | Neon **pooled** connection string |
| `BETTER_AUTH_SECRET` | All | `openssl rand -base64 32` |
| `GEMINI_API_KEY` | All | Google AI Studio API key |
| `GOOGLE_CLIENT_ID` | All | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | All | Google OAuth client secret |
| `BETTER_AUTH_URL` | Production | `https://your-domain` |
| `FRONTEND_URL` | Production | `https://your-domain` |
| `SENTRY_DSN` | Optional | Sentry DSN |

Leave `BETTER_AUTH_URL` and `FRONTEND_URL` unset for previews: the API falls back to the deployment's own `VERCEL_URL`.

Don't set `NODE_ENV`: during the build it makes `bun install` skip devDependencies (Vite), and Vercel already sets it to `production` for functions at runtime.

## 4. Google OAuth

In Google Cloud Console → Credentials, add to the OAuth client:

- **Authorized JavaScript origin**: `https://your-domain`
- **Authorized redirect URI**: `https://your-domain/api/auth/callback/google`

Preview URLs change per deployment, so Google sign-in only works on production. Email/password sign-in works on previews.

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
