import { Hono } from 'hono'
// cors import removed - handling CORS manually
import { sql } from 'drizzle-orm'
import { oauthProviderAuthServerMetadata } from '@better-auth/oauth-provider'
import type { HealthResponse } from '@easy-meal/shared'
import { db } from './db'
import { auth } from './lib/auth'
import { getMcpResourceMetadata } from './lib/mcp-auth'
import { initSentry } from './lib/sentry'
import { errorHandler, rateLimit } from './middleware/error-handler'
import { requestSizeLimit } from './middleware/security'
import users from './routes/users'
import households from './routes/households'
import recipes from './routes/recipes'
import tags from './routes/tags'
import recipeLists from './routes/recipe-lists'
import groceryLists from './routes/grocery-lists'
import mealPlans from './routes/meal-plans'
import chat from './routes/chat'
import discover from './routes/discover'
import checkins from './routes/checkins'
import connections from './routes/connections'
import { createMcpRouter } from './routes/mcp'

// Initialize error tracking
initSentry()

type Bindings = {
  /** Set only when an MCP tool dispatches a request in-process */
  mcpUserId?: string
}

const app = new Hono<{ Bindings: Bindings }>()

// CORS headers helper
const addCorsHeaders = (response: Response, origin: string): Response => {
  const headers = new Headers(response.headers)
  headers.set('Access-Control-Allow-Origin', origin)
  headers.set('Access-Control-Allow-Credentials', 'true')
  headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
  headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With')
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

// Handle ALL OPTIONS requests first (CORS preflight)
app.options('*', (c) => {
  const origin = c.req.header('origin') || '*'
  console.log('OPTIONS preflight for:', c.req.path, 'from origin:', origin)
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Max-Age': '86400',
    },
  })
})

// Add CORS headers to all responses
app.use('*', async (c, next) => {
  await next()
  const origin = c.req.header('origin') || '*'
  c.res.headers.set('Access-Control-Allow-Origin', origin)
  c.res.headers.set('Access-Control-Allow-Credentials', 'true')
})

// Global error handler
app.use('*', errorHandler)

// Request size limit (1MB; PDF import enforces its own 4MB limit)
app.use('/api/*', async (c, next) => {
  if (c.req.path === '/api/recipes/import-pdf') return next()
  return requestSizeLimit(1024 * 1024)(c, next)
})

// Rate limiting for API routes (100 requests per minute)
const rateLimitByIp = rateLimit({ windowMs: 60 * 1000, max: 100 })
app.use('/api/*', async (c, next) => {
  // The MCP router applies its own per-user limit
  if (c.req.path === '/api/mcp' || c.env?.mcpUserId) return next()
  return rateLimitByIp(c, next)
})

// Mount Better Auth handler
app.on(['POST', 'GET'], '/api/auth/*', async (c) => {
  const origin = c.req.header('origin') || '*'
  console.log('Auth request:', c.req.method, c.req.path, 'from origin:', origin)

  const response = await auth.handler(c.req.raw)
  return addCorsHeaders(response, origin)
})

// OAuth discovery for MCP clients (RFC 9728 and RFC 8414)
const authServerMetadata = oauthProviderAuthServerMetadata(auth)
app.get('/.well-known/oauth-protected-resource/api/mcp', async (c) => c.json(await getMcpResourceMetadata()))
app.get('/.well-known/oauth-authorization-server/api/auth', (c) => authServerMetadata(c.req.raw))

// Mount API routes
app.route('/api/users', users)
app.route('/api/households', households)
app.route('/api/recipes', recipes)
app.route('/api/tags', tags)
app.route('/api/recipe-lists', recipeLists)
app.route('/api/grocery-lists', groceryLists)
app.route('/api/meal-plans', mealPlans)
app.route('/api/chat', chat)
app.route('/api/discover', discover)
app.route('/api/checkins', checkins)
app.route('/api/connections', connections)
app.route('/api/mcp', createMcpRouter((path, init, userId) => app.request(path, init, { mcpUserId: userId })))

// Request logging in production
if (process.env.NODE_ENV === 'production') {
  app.use('*', async (c, next) => {
    const start = Date.now()
    await next()
    const duration = Date.now() - start
    console.log(
      JSON.stringify({
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        duration,
        timestamp: new Date().toISOString(),
      })
    )
  })
}

app.get('/health', async (c) => {
  // Test database connection
  let dbStatus = 'disconnected'
  try {
    await db.execute(sql`SELECT 1`)
    dbStatus = 'connected'
  } catch {
    dbStatus = 'error'
  }

  const response: HealthResponse = {
    status: 'ok',
    timestamp: new Date().toISOString(),
  }
  return c.json({ ...response, database: dbStatus })
})

export default app
