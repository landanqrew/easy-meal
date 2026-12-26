// Builds the web SPA and the Hono API into Vercel's Build Output API v3 layout:
// https://vercel.com/docs/build-output-api/v3
import { $ } from 'bun'
import { cp, mkdir, rm } from 'node:fs/promises'

const outputDir = '.vercel/output'
const functionDir = `${outputDir}/functions/api.func`

const securityHeaders = {
  'X-Frame-Options': 'SAMEORIGIN',
  'X-Content-Type-Options': 'nosniff',
  'X-XSS-Protection': '1; mode=block',
}

const routes = [
  { src: '/(.*)', headers: securityHeaders, continue: true },
  // Vite emits content-hashed filenames under /assets, so they never change
  { src: '/assets/(.*)', headers: { 'Cache-Control': 'public, max-age=31536000, immutable' }, continue: true },
  { src: '/api/(.*)', dest: '/api' },
  { src: '/health', dest: '/api' },
  // OAuth discovery for MCP clients
  { src: '/\\.well-known/oauth-(.*)', dest: '/api' },
  { handle: 'filesystem' },
  // SPA routing: anything that isn't a static file falls back to index.html
  { src: '/(.*)', dest: '/index.html' },
]

const functionConfig = {
  runtime: 'nodejs22.x',
  handler: 'index.mjs',
  launcherType: 'Nodejs',
  // Leave the request body unparsed so Hono can read it
  shouldAddHelpers: false,
  // AI generation and PDF import can take well over the default timeout
  maxDuration: 60,
}

async function writeJson(path: string, data: unknown) {
  await Bun.write(path, JSON.stringify(data, null, 2))
}

async function buildWeb() {
  await $`bun run --cwd packages/web build`
  await cp('packages/web/dist', `${outputDir}/static`, { recursive: true })
}

async function buildApi() {
  const result = await Bun.build({
    entrypoints: ['packages/api/src/vercel.ts'],
    target: 'node',
    format: 'esm',
    minify: true,
    sourcemap: 'linked',
    naming: 'index.mjs',
    outdir: functionDir,
    // Bun inlines NODE_ENV at bundle time and would otherwise default it to "development"
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  if (!result.success) {
    for (const log of result.logs) console.error(log)
    throw new Error('API bundle failed')
  }
  await writeJson(`${functionDir}/.vc-config.json`, functionConfig)
}

// Only production deployments migrate; previews and local builds never touch the database.
// A failed migration throws, failing the build so the previous deployment stays live.
async function migrateDatabase() {
  console.log('Applying database migrations')
  await $`bun run db:migrate`
}

const isProduction = process.env.VERCEL_ENV === 'production'
// drizzle.config.ts falls back to a localhost URL, so check before building rather than migrate the wrong database
if (isProduction && !process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL must be set for production builds: it is needed to run database migrations')
}

await rm(outputDir, { recursive: true, force: true })
await mkdir(functionDir, { recursive: true })
await buildWeb()
await buildApi()
await writeJson(`${outputDir}/config.json`, { version: 3, routes })
console.log(`Vercel build output written to ${outputDir}`)
if (isProduction) await migrateDatabase()
