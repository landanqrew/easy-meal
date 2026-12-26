import { eq } from 'drizzle-orm'
import { db } from '../db'
import { user } from '../db/auth-schema'
import { auth } from './auth'

export async function getSession(c: any) {
  // MCP tools call routes in-process and pass the token's user as a Hono binding.
  // Bindings never come from the HTTP request, so callers cannot forge this.
  if (c.env?.mcpUserId) {
    return { user: { id: c.env.mcpUserId as string } }
  }
  return auth.api.getSession({ headers: c.req.raw.headers })
}

export async function getUserWithHousehold(userId: string) {
  return db.query.user.findFirst({
    where: eq(user.id, userId),
  })
}
