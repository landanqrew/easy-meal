import { Hono } from 'hono'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { requireMcpToken, type McpEnv } from '../lib/mcp-auth'
import { createMcpServer } from '../lib/mcp-tools'
import { rateLimit } from '../middleware/error-handler'

type Dispatch = (path: string, init: RequestInit, userId: string) => Response | Promise<Response>

/** @param dispatch Sends a request through the app in-process, authenticated as the given user */
export function createMcpRouter(dispatch: Dispatch) {
  const mcpRouter = new Hono<McpEnv>()

  mcpRouter.use('*', requireMcpToken)
  // Hosted MCP clients share IP addresses, so limit by user instead
  mcpRouter.use('*', rateLimit({ windowMs: 60 * 1000, max: 100, key: (c) => `mcp:${c.get('userId')}` }))

  // Stateless: serverless instances share no memory, so each request gets its own server
  mcpRouter.post('/', async (c) => {
    const userId = c.get('userId')
    const server = createMcpServer(async (method, path, body) =>
      dispatch(
        path,
        {
          method,
          ...(body !== undefined && {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
        },
        userId
      )
    )
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true })
    await server.connect(transport)
    return transport.handleRequest(c.req.raw)
  })

  // Without sessions there is no server-initiated stream to open or session to end
  mcpRouter.all('/', (c) => c.json({ error: 'Method not allowed' }, 405, { Allow: 'POST' }))

  return mcpRouter
}
