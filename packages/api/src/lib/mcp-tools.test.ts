import { describe, test, expect } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createMcpServer } from './mcp-tools'

const recipeId = '550e8400-e29b-41d4-a716-446655440000'

async function setup(response = Response.json({ data: {} })) {
  const calls: { method: string; path: string; body?: any }[] = []
  const server = createMcpServer(async (method, path, body) => {
    calls.push({ method, path, body })
    return response
  })
  const client = new Client({ name: 'test', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  const call = async (name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] }
  return { calls, client, call }
}

const recipe = {
  title: 'Soup',
  ingredients: [{ name: 'Salt', quantity: 1, unit: 'tsp' }],
  instructions: ['Boil', 'Serve'],
}

describe('MCP tools', () => {
  test('exposes no tools for deleting recipes, publishing or household membership', async () => {
    const { client } = await setup()
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual([
      'add_grocery_item',
      'add_to_meal_plan',
      'check_grocery_item',
      'create_grocery_list',
      'create_recipe',
      'get_grocery_list',
      'get_meal_plan',
      'get_recipe',
      'list_grocery_lists',
      'remove_from_meal_plan',
      'search_recipes',
      'update_recipe',
    ])
  })

  test('encodes search text into the query string', async () => {
    const { call, calls } = await setup()
    await call('search_recipes', { search: 'mac & cheese' })
    const params = new URL(calls[0].path, 'http://x').searchParams
    expect(params.get('search')).toBe('mac & cheese')
    expect(params.get('page')).toBe('1')
  })

  test('numbers instruction steps in the format the web app reads', async () => {
    const { call, calls } = await setup()
    await call('create_recipe', recipe)
    expect(calls[0].body.instructions).toEqual([
      { stepNumber: 1, text: 'Boil' },
      { stepNumber: 2, text: 'Serve' },
    ])
  })

  test('update_recipe sends only the fields that were given', async () => {
    const { call, calls } = await setup()
    await call('update_recipe', { recipeId, title: 'New' })
    expect(calls).toEqual([{ method: 'PATCH', path: `/api/recipes/${recipeId}`, body: { title: 'New' } }])
  })

  test('rejects duplicate ingredients before calling the API', async () => {
    const { call, calls } = await setup()
    const result = await call('create_recipe', {
      ...recipe,
      ingredients: [...recipe.ingredients, { name: 'salt', quantity: 2, unit: 'tsp' }],
    })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain('only once')
    expect(calls).toHaveLength(0)
  })

  test('rejects ids that could change the request path', async () => {
    const { call, calls } = await setup()
    const result = await call('get_recipe', { recipeId: '../users/me' })
    expect(result.isError).toBe(true)
    expect(calls).toHaveLength(0)
  })

  test('reports API errors as tool errors', async () => {
    const { call } = await setup(Response.json({ error: 'Recipe not found' }, { status: 404 }))
    const result = await call('get_recipe', { recipeId })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toBe('Recipe not found')
  })
})
