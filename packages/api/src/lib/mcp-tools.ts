import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { ingredientCategory, mealType, recipeType, groceryListStatus } from './validators'

/** Calls an existing API route as the authenticated user */
export type CallApi = (method: string, path: string, body?: unknown) => Promise<Response>

const id = z.uuid()
const date = z.iso.date()
const minutes = z.number().int().min(0)

const recipeIngredients = z
  .array(
    z.object({
      name: z.string().trim().min(1).max(255),
      quantity: z.number().min(0).max(999_999),
      unit: z.string().trim().max(50).describe('e.g. "cup", "g", "whole"'),
      category: ingredientCategory.default('other').describe('Grocery aisle'),
      preparation: z.string().max(100).optional().describe('e.g. "diced"'),
    })
  )
  // recipe_ingredients is unique per recipe and ingredient
  .refine((items) => new Set(items.map((i) => i.name.toLowerCase())).size === items.length, {
    message: 'Each ingredient may appear only once; combine duplicates into one entry',
  })

const recipeFields = {
  title: z.string().trim().min(1).max(255),
  description: z.string(),
  servings: z.number().int().min(1),
  prepTime: minutes.describe('Minutes'),
  cookTime: minutes.describe('Minutes'),
  cuisine: z.string().max(100),
  type: recipeType,
  ingredients: recipeIngredients,
  instructions: z.array(z.string().min(1)).describe('Ordered steps, without numbering'),
}

function toInstructionSteps(steps: string[]) {
  return steps.map((text, index) => ({ stepNumber: index + 1, text }))
}

async function toToolResult(response: Response) {
  const body = await response.json()
  const text = response.ok ? JSON.stringify(body) : body.error || 'Request failed'
  return { content: [{ type: 'text' as const, text }], isError: !response.ok }
}

export function createMcpServer(callApi: CallApi) {
  const server = new McpServer(
    { name: 'easy-meal', version: '1.0.0' },
    {
      instructions:
        "Manage the user's household recipes, weekly meal plan and grocery lists. Changes are visible to everyone in the household.",
    }
  )
  const call: (...args: Parameters<CallApi>) => ReturnType<typeof toToolResult> = async (...args) =>
    toToolResult(await callApi(...args))

  const readOnly = { readOnlyHint: true, openWorldHint: false }
  const additive = { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
  const destructive = { readOnlyHint: false, destructiveHint: true, openWorldHint: false }

  // ── Recipes ───────────────────────────────────────────────
  server.registerTool(
    'search_recipes',
    {
      title: 'Search recipes',
      description: "Search the household's saved recipes. Returns summaries; use get_recipe for ingredients and steps.",
      inputSchema: {
        search: z.string().optional().describe('Matches title or description. Omit to list all.'),
        type: recipeType.optional(),
        sort: z.enum(['newest', 'oldest', 'az', 'za', 'cooktime', 'servings']).default('newest'),
        page: z.number().int().min(1).default(1),
        limit: z.number().int().min(1).max(50).default(20),
      },
      annotations: readOnly,
    },
    ({ search, type, sort, page, limit }) => {
      const params = new URLSearchParams({ sort, page: String(page), limit: String(limit) })
      if (search) params.set('search', search)
      if (type) params.set('type', type)
      return call('GET', `/api/recipes?${params}`)
    }
  )

  server.registerTool(
    'get_recipe',
    {
      title: 'Get recipe',
      description: 'Get one recipe with its ingredients and instructions.',
      inputSchema: { recipeId: id },
      annotations: readOnly,
    },
    ({ recipeId }) => call('GET', `/api/recipes/${recipeId}`)
  )

  server.registerTool(
    'create_recipe',
    {
      title: 'Create recipe',
      description: 'Save a new recipe to the household.',
      inputSchema: {
        ...recipeFields,
        description: recipeFields.description.optional(),
        servings: recipeFields.servings.default(4),
        prepTime: recipeFields.prepTime.optional(),
        cookTime: recipeFields.cookTime.optional(),
        cuisine: recipeFields.cuisine.optional(),
        type: recipeFields.type.default('full_meal'),
      },
      annotations: additive,
    },
    ({ instructions, ...recipe }) =>
      call('POST', '/api/recipes', {
        ...recipe,
        instructions: toInstructionSteps(instructions),
        source: 'ai_generated',
      })
  )

  server.registerTool(
    'update_recipe',
    {
      title: 'Update recipe',
      description:
        'Change fields of an existing recipe. Omitted fields are kept. Ingredients and instructions are replaced as a whole, so send the full list.',
      inputSchema: { recipeId: id, ...z.object(recipeFields).partial().shape },
      annotations: destructive,
    },
    ({ recipeId, instructions, ...changes }) =>
      call('PATCH', `/api/recipes/${recipeId}`, {
        ...changes,
        ...(instructions && { instructions: toInstructionSteps(instructions) }),
      })
  )

  // ── Meal plan ─────────────────────────────────────────────
  server.registerTool(
    'get_meal_plan',
    {
      title: 'Get meal plan',
      description: 'Get the meals planned for the 7 days starting at weekStart.',
      inputSchema: {
        weekStart: date.optional().describe('YYYY-MM-DD. Defaults to Monday of the current week (UTC).'),
      },
      annotations: readOnly,
    },
    ({ weekStart }) => call('GET', `/api/meal-plans${weekStart ? `?weekStart=${weekStart}` : ''}`)
  )

  server.registerTool(
    'add_to_meal_plan',
    {
      title: 'Add to meal plan',
      description: 'Plan a saved recipe for a date and meal. A meal can hold several recipes.',
      inputSchema: { recipeId: id, date: date.describe('YYYY-MM-DD'), mealType },
      annotations: additive,
    },
    (entry) => call('POST', '/api/meal-plans', entry)
  )

  server.registerTool(
    'remove_from_meal_plan',
    {
      title: 'Remove from meal plan',
      description: 'Remove one planned meal. The recipe itself is kept.',
      inputSchema: { entryId: id.describe('The meal plan entry id from get_meal_plan, not the recipe id') },
      annotations: destructive,
    },
    ({ entryId }) => call('DELETE', `/api/meal-plans/${entryId}`)
  )

  // ── Groceries ─────────────────────────────────────────────
  server.registerTool(
    'list_grocery_lists',
    {
      title: 'List grocery lists',
      description: "List the household's grocery lists, without their items.",
      inputSchema: { status: groceryListStatus.optional() },
      annotations: readOnly,
    },
    ({ status }) => call('GET', `/api/grocery-lists${status ? `?status=${status}` : ''}`)
  )

  server.registerTool(
    'get_grocery_list',
    {
      title: 'Get grocery list',
      description: 'Get a grocery list with its items.',
      inputSchema: { listId: id },
      annotations: readOnly,
    },
    ({ listId }) => call('GET', `/api/grocery-lists/${listId}`)
  )

  server.registerTool(
    'create_grocery_list',
    {
      title: 'Create grocery list',
      description:
        'Create a grocery list from recipes. Quantities are scaled to the servings, combined across recipes, and converted to US units where possible.',
      inputSchema: {
        name: z.string().trim().min(1).max(255),
        recipes: z
          .array(z.object({ recipeId: id, servings: z.number().int().min(1) }))
          .min(1)
          .refine((items) => new Set(items.map((r) => r.recipeId)).size === items.length, {
            message: 'Each recipe may appear only once; add up its servings instead',
          }),
      },
      annotations: additive,
    },
    (list) => call('POST', '/api/grocery-lists', list)
  )

  server.registerTool(
    'add_grocery_item',
    {
      title: 'Add grocery item',
      description: 'Add a single item to a grocery list.',
      inputSchema: {
        listId: id,
        ingredientName: z.string().trim().min(1).max(255),
        quantity: z.number().min(0).max(999_999),
        unit: z.string().trim().min(1).max(50).describe('e.g. "whole" for countable items'),
      },
      annotations: additive,
    },
    ({ listId, quantity, ...item }) =>
      call('POST', `/api/grocery-lists/${listId}/items`, { ...item, quantity: String(quantity) })
  )

  server.registerTool(
    'check_grocery_item',
    {
      title: 'Check grocery item',
      description: 'Check or uncheck an item on a grocery list.',
      inputSchema: { listId: id, itemId: id, isChecked: z.boolean() },
      annotations: { ...additive, idempotentHint: true },
    },
    ({ listId, itemId, isChecked }) =>
      call('PATCH', `/api/grocery-lists/${listId}/items/${itemId}`, { isChecked })
  )

  return server
}
