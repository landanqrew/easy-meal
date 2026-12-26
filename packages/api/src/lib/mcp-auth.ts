import { oauthProviderResourceClient } from '@better-auth/oauth-provider/resource-client'
import { isAPIError } from 'better-auth/api'
import { and, eq } from 'drizzle-orm'
import type { Context, Next } from 'hono'
import { db } from '../db'
import { oauthConsent } from '../db/auth-schema'
import { auth, mcpResourceUrl, mcpScopes } from './auth'

export type McpEnv = { Variables: { userId: string } }

const resourceServer = oauthProviderResourceClient(auth).getActions()

const mcpResourceMetadataUrl = new URL('/.well-known/oauth-protected-resource/api/mcp', mcpResourceUrl).href

export function getMcpResourceMetadata() {
  return resourceServer.getProtectedResourceMetadata({
    resource: mcpResourceUrl,
    scopes_supported: mcpScopes,
    bearer_methods_supported: ['header'],
    // requireMcpToken accepts plain bearer tokens only
    dpop_signing_alg_values_supported: undefined,
  })
}

/** Access tokens outlive a disconnect by up to an hour, so check the user's approval still stands */
async function isStillConnected(userId: string, clientId: string) {
  const consent = await db.query.oauthConsent.findFirst({
    columns: { id: true },
    where: and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId)),
  })
  return !!consent
}

export async function requireMcpToken(c: Context<McpEnv>, next: Next) {
  const token = c.req.header('authorization')?.match(/^Bearer (.+)$/i)?.[1]

  try {
    const payload = await resourceServer.verifyBearerToken(token, {
      verifyOptions: { audience: mcpResourceUrl },
      requiredScopes: ['mcp'],
    })
    if (!payload.sub || !(await isStillConnected(payload.sub, String(payload.azp)))) {
      return c.json({ error: 'invalid_token' }, 401, {
        'WWW-Authenticate': `Bearer error="invalid_token", resource_metadata="${mcpResourceMetadataUrl}"`,
      })
    }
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
