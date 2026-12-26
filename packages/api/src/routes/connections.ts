import { Hono } from 'hono'
import { and, desc, eq } from 'drizzle-orm'
import { db } from '../db'
import { oauthClient, oauthConsent, oauthRefreshToken } from '../db/auth-schema'
import { mcpResourceUrl } from '../lib/auth'
import { getSession } from '../lib/auth-helpers'

const connectionsRouter = new Hono()

// GET /connections - List the apps the user has allowed to access their account
connectionsRouter.get('/', async (c) => {
  const session = await getSession(c)
  if (!session) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const apps = await db
    .select({
      clientId: oauthConsent.clientId,
      name: oauthClient.name,
      connectedAt: oauthConsent.createdAt,
    })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthConsent.clientId, oauthClient.clientId))
    .where(eq(oauthConsent.userId, session.user.id))
    .orderBy(desc(oauthConsent.createdAt))

  return c.json({ data: { mcpUrl: mcpResourceUrl, apps } })
})

// DELETE /connections/:clientId - Disconnect an app
connectionsRouter.delete('/:clientId', async (c) => {
  const session = await getSession(c)
  if (!session) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const clientId = c.req.param('clientId')
  const userId = session.user.id

  // Better Auth's delete-consent endpoint keeps refresh tokens valid, so remove both here
  const removed = await db.transaction(async (tx) => {
    await tx
      .delete(oauthRefreshToken)
      .where(and(eq(oauthRefreshToken.clientId, clientId), eq(oauthRefreshToken.userId, userId)))
    return tx
      .delete(oauthConsent)
      .where(and(eq(oauthConsent.clientId, clientId), eq(oauthConsent.userId, userId)))
      .returning({ id: oauthConsent.id })
  })

  if (removed.length === 0) {
    return c.json({ error: 'Connected app not found' }, 404)
  }

  return c.json({ data: { success: true } })
})

export default connectionsRouter
