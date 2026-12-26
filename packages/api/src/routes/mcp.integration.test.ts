// Runs the full OAuth flow and MCP tools against a real database: bun run test:mcp
import { describe, test, expect, beforeAll } from 'bun:test'
import { createHash, randomBytes } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const enabled = process.env.RUN_DB_INTEGRATION === '1'
const api = process.env.BETTER_AUTH_URL || 'http://localhost:3001'
const web = process.env.FRONTEND_URL || 'http://localhost:3000'
const redirectUri = 'http://127.0.0.1:8765/callback'
const resource = `${api}/api/mcp`

let request: (path: string, init?: RequestInit) => Promise<Response>

function postJson(path: string, body: unknown, headers: Record<string, string> = {}) {
  return request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: web, ...headers },
    body: JSON.stringify(body),
  })
}

async function createUser(name: string) {
  const email = `${name}-${randomBytes(6).toString('hex')}@test.com`
  const res = await postJson('/api/auth/sign-up/email', { name, email, password: 'password123' })
  const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  expect((await postJson('/api/households', { name: `${name} home` }, { Cookie: cookie })).status).toBe(201)
  return cookie
}

/** Registers a client and drives authorize -> consent, returning the redirect back to the client */
async function authorize(cookie: string, options: { accept?: boolean; resource?: string } = {}) {
  const registration = await postJson('/api/auth/oauth2/register', {
    client_name: 'Test client',
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: 'none',
  })
  const { client_id: clientId } = await registration.json()
  const verifier = randomBytes(32).toString('base64url')
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: 'mcp offline_access',
    state: 'state-1',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    resource: options.resource ?? resource,
  })
  const res = await request(`/api/auth/oauth2/authorize?${params}`, { headers: { Cookie: cookie }, redirect: 'manual' })
  const location = new URL(res.headers.get('location')!, api)
  if (location.pathname !== '/oauth/consent') return { clientId, verifier, callback: location }

  const consent = await postJson(
    '/api/auth/oauth2/consent',
    { accept: options.accept ?? true, oauth_query: location.search.slice(1) },
    { Cookie: cookie }
  )
  return { clientId, verifier, callback: new URL((await consent.json()).url) }
}

function requestToken(params: Record<string, string>) {
  return request('/api/auth/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ resource, ...params }).toString(),
  })
}

async function getTokens(cookie: string) {
  const { clientId, verifier, callback } = await authorize(cookie)
  const res = await requestToken({
    grant_type: 'authorization_code',
    code: callback.searchParams.get('code')!,
    client_id: clientId,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  })
  expect(res.status).toBe(200)
  const tokens = await res.json()
  return { clientId, accessToken: tokens.access_token as string, refreshToken: tokens.refresh_token as string }
}

async function connect(accessToken: string) {
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(resource), {
      requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
      fetch: (url, init) => request(new URL(url).pathname, init),
    })
  )
  return async (name: string, args: Record<string, unknown> = {}) => {
    const result = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] }
    const text = result.content[0].text
    return { isError: !!result.isError, text, data: result.isError ? undefined : JSON.parse(text).data }
  }
}

const initialize = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
}

describe.skipIf(!enabled)('MCP server', () => {
  let aliceCookie: string
  let alice: Awaited<ReturnType<typeof connect>>
  let bob: Awaited<ReturnType<typeof connect>>

  beforeAll(async () => {
    const { default: app } = await import('../app')
    // A unique address per request keeps the suite clear of the per-IP rate limits
    request = async (path, init) => {
      const headers = new Headers(init?.headers)
      headers.set('x-forwarded-for', `10.${randomBytes(3).join('.')}`)
      return app.request(`${api}${path}`, { ...init, headers })
    }
    aliceCookie = await createUser('alice')
    alice = await connect((await getTokens(aliceCookie)).accessToken)
    bob = await connect((await getTokens(await createUser('bob'))).accessToken)
  })

  test('discovery leads from the 401 challenge to the authorization server', async () => {
    const challenge = await postJson('/api/mcp', initialize)
    expect(challenge.status).toBe(401)
    const metadataUrl = challenge.headers.get('www-authenticate')!.match(/resource_metadata="([^"]+)"/)![1]

    const metadata = await (await request(new URL(metadataUrl).pathname)).json()
    expect(metadata.resource).toBe(resource)

    const issuer = new URL(metadata.authorization_servers[0])
    const server = await (await request(`/.well-known/oauth-authorization-server${issuer.pathname}`)).json()
    expect(server.issuer).toBe(issuer.href)
    expect(server.registration_endpoint).toBeString()
    expect(server.code_challenge_methods_supported).toEqual(['S256'])
  })

  test('rejects forged tokens, session cookies and spoofed identities', async () => {
    const forged = await postJson('/api/mcp', initialize, { Authorization: 'Bearer not.a.token' })
    expect(forged.status).toBe(401)
    expect((await postJson('/api/mcp', initialize, { Cookie: aliceCookie })).status).toBe(401)
    expect((await request('/api/recipes', { headers: { mcpUserId: 'someone' } })).status).toBe(401)
  })

  test('access tokens do not work on the regular API', async () => {
    const { accessToken } = await getTokens(aliceCookie)
    const res = await request('/api/recipes', { headers: { Authorization: `Bearer ${accessToken}` } })
    expect(res.status).toBe(401)
  })

  test('denied consent issues no code', async () => {
    const { callback } = await authorize(aliceCookie, { accept: false })
    expect(callback.searchParams.get('error')).toBe('access_denied')
    expect(callback.searchParams.get('code')).toBeNull()
  })

  test('refuses tokens for an unknown resource', async () => {
    const { callback } = await authorize(aliceCookie, { resource: 'https://evil.example/mcp' })
    expect(callback.searchParams.get('code')).toBeNull()
  })

  test('refresh tokens issue a working access token', async () => {
    const { clientId, refreshToken } = await getTokens(aliceCookie)
    const res = await requestToken({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId })
    expect(res.status).toBe(200)
    const callTool = await connect((await res.json()).access_token)
    expect((await callTool('list_grocery_lists')).isError).toBe(false)
  })

  test('disconnecting an app revokes its access and refresh tokens immediately', async () => {
    const { clientId, accessToken, refreshToken } = await getTokens(aliceCookie)
    const other = await getTokens(aliceCookie)
    const bearer = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json, text/event-stream' }
    expect((await postJson('/api/mcp', initialize, bearer)).status).toBe(200)

    const listed = await (await request('/api/connections', { headers: { Cookie: aliceCookie } })).json()
    expect(listed.data.apps.map((a: any) => a.clientId)).toContain(clientId)

    const disconnect = (cookie: string) =>
      request(`/api/connections/${clientId}`, { method: 'DELETE', headers: { Cookie: cookie } })
    expect((await disconnect(await createUser('carol'))).status).toBe(404)
    expect((await postJson('/api/mcp', initialize, bearer)).status).toBe(200)

    expect((await disconnect(aliceCookie)).status).toBe(200)
    const revoked = await postJson('/api/mcp', initialize, bearer)
    expect(revoked.status).toBe(401)
    expect(revoked.headers.get('www-authenticate')).toContain('resource_metadata=')
    const refresh = await requestToken({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId })
    expect(refresh.ok).toBe(false)

    const stillConnected = { ...bearer, Authorization: `Bearer ${other.accessToken}` }
    expect((await postJson('/api/mcp', initialize, stillConnected)).status).toBe(200)
  })

  test('recipe, meal plan and grocery tools work end to end', async () => {
    const created = await alice('create_recipe', {
      title: 'Pancakes',
      servings: 2,
      ingredients: [{ name: 'Eggs', quantity: 3, unit: 'piece', category: 'dairy' }],
      instructions: ['Mix', 'Fry'],
    })
    const recipeId = created.data.id

    expect((await alice('search_recipes', { search: 'pancake' })).data).toHaveLength(1)
    await alice('update_recipe', { recipeId, title: 'Fluffy pancakes' })
    const recipe = (await alice('get_recipe', { recipeId })).data
    expect(recipe.title).toBe('Fluffy pancakes')
    expect(recipe.ingredients).toHaveLength(1)

    const entry = (await alice('add_to_meal_plan', { recipeId, date: '2027-01-06', mealType: 'breakfast' })).data
    expect((await alice('get_meal_plan', { weekStart: '2027-01-04' })).data).toHaveLength(1)
    await alice('remove_from_meal_plan', { entryId: entry.id })
    expect((await alice('get_meal_plan', { weekStart: '2027-01-04' })).data).toHaveLength(0)

    const list = (await alice('create_grocery_list', { name: 'Shop', recipes: [{ recipeId, servings: 4 }] })).data
    expect(Number(list.items[0].quantity)).toBe(6)
    await alice('add_grocery_item', { listId: list.id, ingredientName: 'Milk', quantity: 1, unit: 'l' })
    await alice('check_grocery_item', { listId: list.id, itemId: list.items[0].id, isChecked: true })
    const items = (await alice('get_grocery_list', { listId: list.id })).data.items
    expect(items).toHaveLength(2)
    expect(items.filter((i: any) => i.isChecked)).toHaveLength(1)
  })

  test("another household's data cannot be read or changed", async () => {
    const recipeId = (await alice('create_recipe', { title: 'Secret', ingredients: [], instructions: [] })).data.id
    const list = (await alice('create_grocery_list', { name: 'Private', recipes: [{ recipeId, servings: 1 }] })).data
    const entry = (await alice('add_to_meal_plan', { recipeId, date: '2027-02-01', mealType: 'dinner' })).data

    expect((await bob('search_recipes')).data).toHaveLength(0)
    expect((await bob('list_grocery_lists')).data).toHaveLength(0)
    const attempts = [
      bob('get_recipe', { recipeId }),
      bob('update_recipe', { recipeId, title: 'Hacked' }),
      bob('add_to_meal_plan', { recipeId, date: '2027-02-01', mealType: 'dinner' }),
      bob('remove_from_meal_plan', { entryId: entry.id }),
      bob('get_grocery_list', { listId: list.id }),
      bob('create_grocery_list', { name: 'x', recipes: [{ recipeId, servings: 1 }] }),
      bob('add_grocery_item', { listId: list.id, ingredientName: 'x', quantity: 1, unit: 'g' }),
    ]
    for (const attempt of await Promise.all(attempts)) {
      expect(attempt.isError).toBe(true)
      expect(attempt.text).toContain('not found')
    }
    expect((await alice('get_recipe', { recipeId })).data.title).toBe('Secret')
  })
})
