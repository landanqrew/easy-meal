# Easy Meal

A web application that streamlines meal preparation—from AI-powered recipe creation to grocery list generation.

## Features

- **AI Recipe Generation** - Create personalized recipes by selecting proteins, vegetables, cuisines, and cooking preferences
- **Recipe Organization** - Tag and organize recipes with custom tags
- **Household Sharing** - Share recipes with family members via invite codes
- **Grocery Lists** - Generate consolidated grocery lists from recipes with automatic ingredient aggregation and servings scaling
- **Mobile-Friendly** - Responsive design works on phones and tablets

## Tech Stack

- **Frontend**: React, TypeScript, Vite, TanStack Query
- **Backend**: Bun, Hono, TypeScript
- **Database**: PostgreSQL with Drizzle ORM
- **Authentication**: Better Auth (email/password + Google OAuth)
- **AI**: Gemini 3.8 Flash via OpenRouter
- **Deployment**: Vercel (static SPA + Hono as a Vercel Function), Neon Postgres

## Prerequisites

- [Bun](https://bun.sh/) v1.0+
- [Node.js](https://nodejs.org/) v20+ (for web package)
- [Docker](https://www.docker.com/) (for local PostgreSQL)
- [OpenRouter API key](https://openrouter.ai/keys) (for recipe generation)

## Local Development

### 1. Clone and Install

```bash
git clone https://github.com/yourusername/easy-meal.git
cd easy-meal
bun install
```

### 2. Start PostgreSQL

```bash
docker-compose up -d
```

This starts PostgreSQL on port 5433 (to avoid conflicts with local installations).

### 3. Configure Environment

```bash
cp packages/api/.env.example packages/api/.env
```

Edit `packages/api/.env`:

```env
# Database (default works with docker-compose)
DATABASE_URL=postgres://easymeal:easymeal_dev@localhost:5433/easymeal

# Better Auth (generate a random 32+ character string)
BETTER_AUTH_SECRET=your-secret-key-at-least-32-characters-long
BETTER_AUTH_URL=http://localhost:3001

# Frontend URL (for CORS)
FRONTEND_URL=http://localhost:5173

# AI via OpenRouter (get from https://openrouter.ai/keys)
OPENROUTER_API_KEY=your-openrouter-api-key

# Google OAuth (optional - get from https://console.cloud.google.com/apis/credentials)
GOOGLE_CLIENT_ID=your-google-client-id
GOOGLE_CLIENT_SECRET=your-google-client-secret
```

### 4. Set Up Database

```bash
cd packages/api
bun run db:push
```

### 5. Start Development Servers

In separate terminals:

```bash
# Terminal 1: API server (http://localhost:3001)
cd packages/api
bun run dev

# Terminal 2: Web server (http://localhost:5173)
cd packages/web
npm run dev
```

### 6. Open the App

Visit [http://localhost:5173](http://localhost:5173) in your browser.

## Project Structure

```
easy-meal/
├── packages/
│   ├── api/          # Backend API (Bun + Hono)
│   │   ├── src/
│   │   │   ├── db/           # Database schema and connection
│   │   │   ├── lib/          # Auth, AI, utilities
│   │   │   ├── middleware/   # Error handling, security
│   │   │   └── routes/       # API endpoints
│   ├── web/          # Frontend (React + Vite)
│   │   ├── src/
│   │   │   ├── lib/          # Auth client
│   │   │   └── pages/        # React components
│   └── shared/       # Shared TypeScript types
├── docs/
│   └── deployment.md # Detailed deployment guide
├── scripts/
│   └── build-vercel.ts # Builds web + API into Vercel's build output
├── docker-compose.yml
├── vercel.json
└── project-plan.md   # Project roadmap
```

## Available Scripts

### API (`packages/api`)

| Command | Description |
|---------|-------------|
| `bun run dev` | Start development server with hot reload |
| `bun run db:push` | Push schema changes to database |
| `bun run db:studio` | Open Drizzle Studio (database GUI) |

### Web (`packages/web`)

| Command | Description |
|---------|-------------|
| `npm run dev` | Start development server |
| `npm run build` | Build for production |
| `npm run preview` | Preview production build |

## API Endpoints

### Authentication
- `POST /api/auth/sign-up` - Register new user
- `POST /api/auth/sign-in` - Login
- `GET /api/auth/session` - Get current session

### Users
- `GET /api/users/profile` - Get user profile
- `PATCH /api/users/profile` - Update profile

### Households
- `POST /api/households` - Create household
- `POST /api/households/join` - Join via invite code
- `GET /api/households/current` - Get current household

### Recipes
- `POST /api/recipes/generate` - Generate recipe with AI
- `POST /api/recipes` - Save recipe
- `GET /api/recipes` - List household recipes
- `GET /api/recipes/:id` - Get recipe details
- `DELETE /api/recipes/:id` - Delete recipe

### Grocery Lists
- `POST /api/grocery-lists` - Create from recipes
- `GET /api/grocery-lists` - List all grocery lists
- `GET /api/grocery-lists/:id` - Get list with items
- `PATCH /api/grocery-lists/:id/items/:itemId` - Toggle item checked

## Deployment to Vercel

The web app and API deploy together as one Vercel project: Vercel serves the Vite build as static files and runs the Hono API as a Vercel Function under `/api/*`.

1. Create a [Neon](https://neon.tech) database and push the schema with its direct connection string:
   ```bash
   DATABASE_URL="DIRECT_NEON_URL" bun run db:push
   ```
2. Import the repository in Vercel (root directory = repository root; `vercel.json` configures the build).
3. Set the environment variables below and deploy. Pushes to `main` deploy to production.

For detailed instructions, including migrating data from Cloud SQL, see [docs/deployment.md](docs/deployment.md).

### Environment Variables (Production)

| Variable | Description |
|----------|-------------|
| `DATABASE_URL` | Neon pooled connection string |
| `BETTER_AUTH_SECRET` | Session signing secret |
| `BETTER_AUTH_URL` | Public URL (production only; previews use `VERCEL_URL`) |
| `FRONTEND_URL` | Public URL (production only) |
| `OPENROUTER_API_KEY` | OpenRouter API key |
| `AI_MODEL` | (Optional) OpenRouter model id, defaults to `google/gemini-3.8-flash` |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth credentials |
| `SENTRY_DSN` | (Optional) Error tracking |

## Contributing

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## License

MIT


