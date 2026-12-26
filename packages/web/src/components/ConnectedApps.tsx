import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiDelete, apiFetch, queryKeys } from '../lib/api'
import { colors, radius } from '../lib/theme'

interface Connections {
  mcpUrl: string
  apps: { clientId: string; name: string | null; connectedAt: string }[]
}

export default function ConnectedApps() {
  const queryClient = useQueryClient()
  const { data, error } = useQuery({
    queryKey: queryKeys.connections,
    queryFn: () => apiFetch<Connections>('/api/connections'),
  })

  const disconnect = useMutation({
    mutationFn: (clientId: string) => apiDelete(`/api/connections/${encodeURIComponent(clientId)}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.connections }),
  })

  const handleDisconnect = (clientId: string, name: string) => {
    if (!confirm(`Disconnect ${name}? It will lose access to your household right away.`)) return
    disconnect.mutate(clientId)
  }

  const failure = error || disconnect.error

  return (
    <section style={styles.section}>
      <h2 style={styles.title}>Connected Apps</h2>
      {failure && <div className="error-message" role="alert">{failure.message}</div>}
      {data && (
        <>
          <p style={styles.hint}>
            To use Easy Meal from an AI assistant, add this address as a custom connector (MCP server):
          </p>
          <code style={styles.url}>{data.mcpUrl}</code>

          {data.apps.length === 0 ? (
            <p style={styles.hint}>No apps connected yet.</p>
          ) : (
            <ul style={styles.list}>
              {data.apps.map(({ clientId, name, connectedAt }) => {
                const appName = name || 'Unnamed app'
                return (
                  <li key={clientId} style={styles.item}>
                    <div style={styles.app}>
                      <div style={styles.name}>{appName}</div>
                      <div style={styles.date}>Connected {new Date(connectedAt).toLocaleDateString()}</div>
                    </div>
                    <button
                      className="btn-secondary"
                      style={styles.button}
                      disabled={disconnect.isPending}
                      aria-label={`Disconnect ${appName}`}
                      onClick={() => handleDisconnect(clientId, appName)}
                    >
                      Disconnect
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}
    </section>
  )
}

const styles: Record<string, React.CSSProperties> = {
  section: {
    marginTop: '2rem',
    paddingTop: '1.5rem',
    borderTop: `1px solid ${colors.borderLight}`,
  },
  title: {
    fontSize: '1.125rem',
    fontWeight: 700,
    margin: '0 0 1rem',
    color: colors.text,
  },
  hint: {
    fontSize: '0.875rem',
    color: colors.textSecondary,
    margin: '0 0 0.5rem',
  },
  url: {
    display: 'block',
    padding: '0.75rem',
    marginBottom: '1rem',
    borderRadius: radius.sm,
    background: colors.warmBg,
    color: colors.text,
    fontSize: '0.875rem',
    overflowWrap: 'anywhere',
  },
  list: {
    listStyle: 'none',
    margin: 0,
    padding: 0,
  },
  item: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '1rem',
    padding: '0.75rem 0',
  },
  app: {
    minWidth: 0,
  },
  name: {
    fontWeight: 600,
    color: colors.text,
    overflowWrap: 'anywhere',
  },
  date: {
    fontSize: '0.8125rem',
    color: colors.textSecondary,
  },
  button: {
    fontSize: '0.875rem',
    padding: '0.5rem 1rem',
    flexShrink: 0,
  },
}
