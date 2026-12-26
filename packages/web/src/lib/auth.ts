import type { BetterAuthClientPlugin } from 'better-auth/client'
import { createAuthClient } from 'better-auth/react'
import { oauthProviderClient } from '@better-auth/oauth-provider/client'

// The plugin's full inferred type is too large for TypeScript to emit; only these fields are needed
type OAuthClientPlugin = Pick<BetterAuthClientPlugin, 'fetchPlugins'> & { id: 'oauth-provider-client' }

export const authClient = createAuthClient({
  baseURL: window.location.origin,
  // Forwards the signed OAuth query from the page URL so sign-in resumes a pending authorization
  plugins: [oauthProviderClient() as OAuthClientPlugin],
})

export const { signIn, signUp, signOut, useSession } = authClient

/** True when the auth client is already redirecting to continue an OAuth authorization */
export function isOAuthRedirect(data: unknown): boolean {
  return (data as { redirect?: boolean } | null)?.redirect === true
}
