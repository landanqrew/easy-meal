import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { authClient, useSession } from '../lib/auth'
import { colors, radius, shadows } from '../lib/theme'

const permissions = [
  'View and edit your household’s recipes',
  'View and change your meal plan',
  'View, create and update grocery lists',
]

function getRedirectHost(redirectUri: string | null): string | null {
  if (!redirectUri) return null
  try {
    const url = new URL(redirectUri)
    return url.host || url.protocol
  } catch {
    return null
  }
}

export default function OAuthConsent() {
  const [params] = useSearchParams()
  const { data: session, isPending: sessionPending } = useSession()
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const clientId = params.get('client_id')
  const redirectHost = getRedirectHost(params.get('redirect_uri'))

  const { data: client, isPending: clientPending } = useQuery({
    queryKey: ['oauth-client', clientId],
    queryFn: async () => {
      const result = await authClient.$fetch<{ client_name?: string }>('/oauth2/public-client', {
        query: { client_id: clientId! },
      })
      if (result.error) throw new Error(result.error.message || 'Unknown app')
      return result.data
    },
    enabled: !!clientId && !!session,
    retry: false,
  })

  const respond = async (accept: boolean) => {
    setError('')
    setSubmitting(true)
    // On success the auth client redirects back to the app
    const result = await authClient.$fetch('/oauth2/consent', { method: 'POST', body: { accept } })
    if (result.error) {
      setError(result.error.message || 'This request has expired. Start again from the app you are connecting.')
      setSubmitting(false)
    }
  }

  if (sessionPending || (session && clientId && clientPending)) {
    return <div style={styles.container}>Loading...</div>
  }

  if (!session || !client) {
    return (
      <div style={styles.container}>
        <div className="auth-card" style={styles.card}>
          <h1 style={styles.title}>Can’t connect this app</h1>
          <p style={styles.text}>
            This request is invalid or has expired. Start again from the app you are connecting.
          </p>
        </div>
      </div>
    )
  }

  return (
    <div style={styles.container}>
      <div className="auth-card" style={styles.card}>
        <h1 style={styles.title}>Connect {client.client_name || 'an app'} to Easy Meal?</h1>
        <p style={styles.text}>Signed in as {session.user.email}</p>

        {error && <div className="error-message" role="alert">{error}</div>}

        <p style={styles.listHeading}>It will be able to:</p>
        <ul style={styles.list}>
          {permissions.map((permission) => (
            <li key={permission}>{permission}</li>
          ))}
        </ul>

        {redirectHost && (
          <p style={styles.notice}>
            You’ll be sent to <strong>{redirectHost}</strong>. App names aren’t verified, so only
            continue if you started this and recognize that address.
          </p>
        )}

        <div style={styles.actions}>
          <button className="btn-secondary" style={styles.button} disabled={submitting} onClick={() => respond(false)}>
            Cancel
          </button>
          <button className="btn-primary" style={styles.button} disabled={submitting} onClick={() => respond(true)}>
            {submitting ? 'Connecting...' : 'Allow access'}
          </button>
        </div>
      </div>
    </div>
  )
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    minHeight: '100vh',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: colors.bg,
    padding: '1rem',
  },
  card: {
    background: colors.surface,
    padding: '2.5rem 2rem',
    borderRadius: radius.lg,
    boxShadow: shadows.md,
    border: `1px solid ${colors.borderLight}`,
    width: '100%',
    maxWidth: '420px',
  },
  title: {
    margin: 0,
    fontSize: '1.5rem',
    fontWeight: 700,
    color: colors.text,
    letterSpacing: '-0.02em',
    overflowWrap: 'anywhere',
  },
  text: {
    color: colors.textSecondary,
    margin: '0.5rem 0 1.5rem',
  },
  listHeading: {
    margin: 0,
    fontWeight: 600,
    color: colors.text,
  },
  list: {
    margin: '0.5rem 0 1.5rem',
    paddingLeft: '1.25rem',
    color: colors.text,
    lineHeight: 1.7,
  },
  notice: {
    margin: '0 0 1.5rem',
    padding: '0.75rem',
    borderRadius: radius.sm,
    background: colors.warmBg,
    color: colors.text,
    fontSize: '0.875rem',
    overflowWrap: 'anywhere',
  },
  actions: {
    display: 'flex',
    gap: '0.75rem',
  },
  button: {
    flex: 1,
    padding: '0.75rem',
    fontSize: '1rem',
  },
}
