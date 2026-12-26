import { oauthProviderResourceClient } from '@better-auth/oauth-provider/resource-client'
import { isAPIError } from 'better-auth/api'
import type { Context, Next } from 'hono'
import { auth, mcpResourceUrl, mcpScopes } from './auth'

export type McpEnv = { Variables: { userId: string } }

const resourceServer = oauthProviderResourceClient(auth).getActions()

export function getMcpResourceMetadata() {
  return resourceServer.getProtectedResourceMetadata({
    resource: mcpResourceUrl,
    scopes_supported: mcpScopes,
    bearer_methods_supported: ['header'],
    // requireMcpToken accepts plain bearer tokens only
    dpop_signing_alg_values_supported: undefined,
  })
}

export async function requireMcpToken(c: Context<McpEnv>, next: Next) {
  const token = c.req.header('authorization')?.match(/^Bearer (.+)$/i)?.[1]

  try {
    const payload = await resourceServer.verifyBearerToken(token, {
      verifyOptions: { audience: mcpResourceUrl },
      requiredScopes: ['mcp'],
    })
    if (!payload.sub) return c.json({ error: 'Token has no user' }, 401)
    c.set('userId', payload.sub)
  } catch (error) {
    if (!isAPIError(error)) throw error
    // Carries the WWW-Authenticate challenge that tells clients where to log in
    return new Response(JSON.stringify(error.body ?? { error: error.message }), {
      status: error.statusCode,
      headers: { ...Object.fromEntries(new Headers(error.headers)), 'Content-Type': 'application/json' },
    })
  }

  await next()
}
