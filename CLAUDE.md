# Easy Meal

A web application that streamlines meal preparation — from AI-powered recipe creation to grocery list generation and community sharing.

## Tech Stack

- **Frontend**: React, TypeScript, Vite, TanStack Query
- **Backend**: Bun, Hono, TypeScript
- **Database**: PostgreSQL with Drizzle ORM
- **Auth**: Better Auth (email/password + Google OAuth)
- **AI**: OpenRouter (default model `google/gemini-3.8-flash`, override with `AI_MODEL`) via the `openai` SDK
- **Deployment**: Vercel — one project: static SPA + Hono as a Vercel Function (`scripts/build-vercel.ts`), Neon Postgres
- **Monorepo**: Bun workspaces (`packages/api`, `packages/web`, `packages/shared`)

## Architecture

```
packages/
├── api/          # Hono API server (Bun runtime, port 3001)
│   └── src/
│       ├── db/           # Drizzle schema and connection
│       ├── lib/          # Auth, AI, utilities
│       ├── middleware/   # Error handling, security
│       └── routes/       # API endpoints
├── web/          # React SPA (Vite, port 5173)
│   └── src/
│       ├── lib/          # Auth client, theme
│       └── pages/        # Page components
└── shared/       # Shared TypeScript types
```

## Commands

| Command | Description |
|---------|-------------|
| `bun run dev` | Start both API and web dev servers |
| `bun run typecheck` | TypeScript type checking |
| `bun run lint` | ESLint across all packages |
| `bun run db:push` | Push Drizzle schema to the local database (never production) |
| `bun run db:generate` | Generate a migration from schema changes |
| `bun run db:migrate` | Apply pending migrations (production builds run this automatically) |
| `bun run db:studio` | Open Drizzle Studio GUI |
| `bun run test` | Run unit tests (bun test) |
| `bun run test:mcp` | Run the MCP + OAuth integration tests (needs the database running) |
| `bun run build:vercel` | Build web + API into `.vercel/output` (Vercel Build Output API) |

Tests live in `packages/api/src/lib/*.test.ts` and cover pure utility functions (units, dates, invite codes, preferences).

## MCP Server

`/api/mcp` exposes recipes, meal plans and grocery lists to AI assistants. It is an OAuth-protected resource (Better Auth `oauthProvider`).
- Tools (`packages/api/src/lib/mcp-tools.ts`) call the existing API routes in-process, so household authorization stays in the routes; don't query the database from tools
- Those calls identify the user through the `mcpUserId` Hono binding, read in `getSession`; never set it from request data

## Design System

See `design.md` for the full design system. Key points:
- Warm, culinary-inspired aesthetic (terracotta, sage, earth tones)
- Background: `#FAF5E9` (creamy off-white), Primary: `#D08770` (terracotta)
- Theme defined in `packages/web/src/lib/theme.ts` and CSS variables in `packages/web/src/index.css`
- Soft shadows, rounded corners, "lift on hover" interaction pattern

## Constraints

- All recipes are household-scoped; enforce household authorization on all data access
- AI generation uses structured preference selection (not free-text prompts)
- Run `bun run test` to verify changes; also verify via typecheck
- Database runs on port 5433 (not default 5432) to avoid conflicts
- Schema changes need a migration: edit the schema, run `bun run db:generate`, commit the SQL. `db:push` is for local development only. Production deploys run `db:migrate` (see `docs/deployment.md`)
- The old code briefly runs against the new schema during a deploy, so removing or renaming a column takes two deploys (stop using it, then drop it). A Vercel rollback does not undo migrations

## Current Priorities

* ~~Complete Phase 7 (UI modernization — transitions, card designs, responsive layouts)~~ Done
* ~~Complete Phase 8 (chat-based recipe creation, custom wizard inputs)~~ Done
* ~~Fix typecheck JSX errors in the web package~~ Done
* ~~Add a test suite for critical functions~~ Done
