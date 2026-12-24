import { Hono } from 'hono'
import { eq, and, not, desc, asc, ilike, or, count, inArray } from 'drizzle-orm'
import { db } from '../db'
import { recipes, recipeIngredients, ingredients, recipeTags, tags } from '../db/schema'
import { getSession, getUserWithHousehold } from '../lib/auth-helpers'
import { generateRecipe, extractRecipeFromPDF } from '../services/ai'
import { validate, createRecipeSchema, addTagToRecipeSchema } from '../lib/validators'
import type { RecipePreferences } from '@easy-meal/shared'

const recipesRouter = new Hono()

// POST /recipes/generate - Generate a new recipe with AI
recipesRouter.post('/generate', async (c) => {
  const session = await getSession(c)
  if (!session) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const currentUser = await getUserWithHousehold(session.user.id)
  if (!currentUser?.householdId) {
    return c.json({ error: 'You must be in a household to create recipes' }, 400)
  }

  try {
    const preferences = await c.req.json<RecipePreferences>()

    // Add user's dietary restrictions if not specified
    if (!preferences.dietaryRestrictions?.length && currentUser.dietaryRestrictions) {
      try {
        const restrictions = JSON.parse(currentUser.dietaryRestrictions)
        if (Array.isArray(restrictions) && restrictions.length > 0) {
          preferences.dietaryRestrictions = restrictions
        }
      } catch { /* ignored */ }
    }

    const recipe = await generateRecipe(preferences)
    return c.json({ data: recipe })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to generate recipe'
    return c.json({ error: message }, 500)
  }
})

// POST /recipes/import-pdf - Extract a recipe from an uploaded PDF
recipesRouter.post('/import-pdf', async (c) => {
  const session = await getSession(c)
  if (!session) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const currentUser = await getUserWithHousehold(session.user.id)
  if (!currentUser?.householdId) {
    return c.json({ error: 'You must be in a household to import recipes' }, 400)
  }

  try {
    const body = await c.req.parseBody()
    const file = body['file']

    if (!file || !(file instanceof File)) {
      return c.json({ error: 'No file uploaded' }, 400)
    }

    const allowedTypes = ['application/pdf', 'image/jpeg', 'image/png']
    if (!allowedTypes.includes(file.type)) {
      return c.json({ error: 'Only PDF, JPG, and PNG files are supported' }, 400)
    }

    const maxSize = 4 * 1024 * 1024 // 4MB, under Vercel's 4.5MB function request body limit
    if (file.size > maxSize) {
      return c.json({ error: 'File too large. Maximum size is 4MB.' }, 413)
    }

    const arrayBuffer = await file.arrayBuffer()
    const pdfBase64 = Buffer.from(arrayBuffer).toString('base64')

    // Fetch existing ingredient names for matching
    const existingIngredients = await db.query.ingredients.findMany({
      columns: { name: true },
    })
    const ingredientNames = existingIngredients.map((i) => i.name)

    const recipe = await extractRecipeFromPDF(pdfBase64, file.type, ingredientNames)
    return c.json({ data: recipe })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to extract recipe from PDF'
    if (message === 'No recipe found in the uploaded PDF') {
      return c.json({ error: message }, 422)
    }
    return c.json({ error: message }, 500)
  }
})

// POST /recipes - Save a generated recipe to the household
recipesRouter.post('/', async (c) => {
  const session = await getSession(c)
  if (!session) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const currentUser = await getUserWithHousehold(session.user.id)
  if (!currentUser?.householdId) {
    return c.json({ error: 'You must be in a household to save recipes' }, 400)
  }

  const body = await c.req.json()
  const parsed = validate(createRecipeSchema, body)
  if (!parsed.success) {
    return c.json({ error: parsed.error }, 400)
  }
  const { title, description, servings, prepTime, cookTime, cuisine, instructions, ingredients: recipeIngs, source, type } = parsed.data

  // Create the recipe
  const [recipe] = await db
    .insert(recipes)
    .values({
      householdId: currentUser.householdId,
      title,
      description,
      servings: servings || 4,
      prepTime,
      cookTime,
      cuisine,
      instructions: instructions || [],
      source,
      type,
      createdByUserId: session.user.id,
      updatedByUserId: session.user.id,
    })
    .returning()

  // Add ingredients if provided
  if (recipeIngs && Array.isArray(recipeIngs)) {
    for (const ing of recipeIngs) {
      // Find or create ingredient
      let ingredient = await db.query.ingredients.findFirst({
        where: eq(ingredients.name, ing.name.toLowerCase()),
      })

      if (!ingredient) {
        const [newIng] = await db
          .insert(ingredients)
          .values({
            name: ing.name.toLowerCase(),
            category: ing.category || 'other',
            createdByUserId: session.user.id,
            updatedByUserId: session.user.id,
          })
          .returning()
        ingredient = newIng
      }

      // Add recipe ingredient
      await db.insert(recipeIngredients).values({
        recipeId: recipe.id,
        ingredientId: ingredient.id,
        quantity: String(ing.quantity),
        unit: ing.unit,
        preparation: ing.preparation,
        createdByUserId: session.user.id,
        updatedByUserId: session.user.id,
      })
    }
  }

  return c.json({ data: recipe }, 201)
})

// GET /recipes - List recipes in the household (paginated when ?page= is provided)
recipesRouter.get('/', async (c) => {
  const session = await getSession(c)
  if (!session) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const currentUser = await getUserWithHousehold(session.user.id)
  if (!currentUser?.householdId) {
    return c.json({ error: 'You must be in a household to view recipes' }, 400)
  }

  const pageParam = c.req.query('page')
  const paginated = !!pageParam
  const page = Math.max(1, Number(pageParam) || 1)
  const limit = Math.min(50, Math.max(1, Number(c.req.query('limit')) || 20))
  const search = c.req.query('search')?.trim()
  const sort = c.req.query('sort')?.trim() || 'newest'
  const type = c.req.query('type')?.trim()
  const tag = c.req.query('tag')?.trim()
  const offset = (page - 1) * limit

  // Build dynamic where conditions
  const conditions = [eq(recipes.householdId, currentUser.householdId)]

  if (search) {
    conditions.push(
      or(
        ilike(recipes.title, `%${search}%`),
        ilike(recipes.description, `%${search}%`)
      )!
    )
  }

  if (type) {
    conditions.push(eq(recipes.type, type as any))
  }

  if (tag) {
    const taggedRecipeIds = db
      .select({ recipeId: recipeTags.recipeId })
      .from(recipeTags)
      .where(eq(recipeTags.tagId, tag))
    conditions.push(inArray(recipes.id, taggedRecipeIds))
  }

  const where = and(...conditions)

  // Build sort order
  const orderByClause = (() => {
    switch (sort) {
      case 'oldest': return [asc(recipes.createdAt)]
      case 'az': return [asc(recipes.title)]
      case 'za': return [desc(recipes.title)]
      case 'cooktime': return [asc(recipes.cookTime)]
      case 'servings': return [asc(recipes.servings)]
      default: return [desc(recipes.createdAt)]
    }
  })()

  const householdRecipes = await db.query.recipes.findMany({
    where,
    orderBy: orderByClause,
    with: {
      recipeTags: { with: { tag: true } },
      createdBy: true,
    },
    ...(paginated ? { limit, offset } : {}),
  })

  const data = householdRecipes.map((r) => ({
    id: r.id,
    title: r.title,
    description: r.description,
    servings: r.servings,
    prepTime: r.prepTime,
    cookTime: r.cookTime,
    cuisine: r.cuisine,
    source: r.source,
    type: r.type,
    isPublic: r.isPublic,
    copiedFromRecipeId: r.copiedFromRecipeId,
    createdAt: r.createdAt,
    createdBy: r.createdBy ? { id: r.createdBy.id, name: r.createdBy.name } : null,
    tags: r.recipeTags.map((rt) => ({
      id: rt.tag.id,
      name: rt.tag.name,
      color: rt.tag.color,
    })),
  }))

  if (!paginated) {
    return c.json({ data })
  }

  const [{ total }] = await db
    .select({ total: count() })
    .from(recipes)
    .where(where)

  return c.json({
    data,
    pagination: {
      page,
      limit,
      total: Number(total),
      totalPages: Math.ceil(Number(total) / limit),
    },
  })
})

// GET /recipes/:id - Get a single recipe with full details
recipesRouter.get('/:id', async (c) => {
  const session = await getSession(c)
  if (!session) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const currentUser = await getUserWithHousehold(session.user.id)
  if (!currentUser?.householdId) {
    return c.json({ error: 'You must be in a household to view recipes' }, 400)
  }

  const recipeId = c.req.param('id')

  const recipe = await db.query.recipes.findFirst({
    where: and(
      eq(recipes.id, recipeId),
      eq(recipes.householdId, currentUser.householdId)
    ),
    with: {
      recipeIngredients: {
        with: {
          ingredient: true,
        },
      },
      recipeTags: {
        with: {
          tag: true,
        },
      },
      createdBy: true,
    },
  })

  if (!recipe) {
    return c.json({ error: 'Recipe not found' }, 404)
  }

  return c.json({
    data: {
      id: recipe.id,
      title: recipe.title,
      description: recipe.description,
      servings: recipe.servings,
      prepTime: recipe.prepTime,
      cookTime: recipe.cookTime,
      cuisine: recipe.cuisine,
      instructions: recipe.instructions,
      source: recipe.source,
      type: recipe.type,
      isPublic: recipe.isPublic,
      copiedFromRecipeId: recipe.copiedFromRecipeId,
      createdAt: recipe.createdAt,
      updatedAt: recipe.updatedAt,
      createdBy: recipe.createdBy ? { id: recipe.createdBy.id, name: recipe.createdBy.name } : null,
      ingredients: recipe.recipeIngredients.map((ri) => ({
        id: ri.ingredient.id,
        name: ri.ingredient.name,
        quantity: ri.quantity,
        unit: ri.unit,
        preparation: ri.preparation,
        category: ri.ingredient.category,
      })),
      tags: recipe.recipeTags.map((rt) => ({
        id: rt.tag.id,
        name: rt.tag.name,
        color: rt.tag.color,
      })),
    },
  })
})

// PATCH /recipes/:id - Update a recipe
recipesRouter.patch('/:id', async (c) => {
  const session = await getSession(c)
  if (!session) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const currentUser = await getUserWithHousehold(session.user.id)
  if (!currentUser?.householdId) {
    return c.json({ error: 'You must be in a household to edit recipes' }, 400)
  }

  const recipeId = c.req.param('id')

  // Verify recipe belongs to household
  const existing = await db.query.recipes.findFirst({
    where: and(
      eq(recipes.id, recipeId),
      eq(recipes.householdId, currentUser.householdId)
    ),
  })

  if (!existing) {
    return c.json({ error: 'Recipe not found' }, 404)
  }

  const body = await c.req.json()
  const { title, description, servings, prepTime, cookTime, cuisine, instructions, ingredients: recipeIngs, type } = body

  const updates: Record<string, any> = { updatedAt: new Date(), updatedByUserId: session.user.id }
  if (title !== undefined) updates.title = title
  if (description !== undefined) updates.description = description
  if (servings !== undefined) updates.servings = servings
  if (prepTime !== undefined) updates.prepTime = prepTime
  if (cookTime !== undefined) updates.cookTime = cookTime
  if (cuisine !== undefined) updates.cuisine = cuisine
  if (instructions !== undefined) updates.instructions = instructions
  if (type !== undefined) updates.type = type

  await db
    .update(recipes)
    .set(updates)
    .where(eq(recipes.id, recipeId))

  // Replace ingredients if provided
  if (recipeIngs && Array.isArray(recipeIngs)) {
    await db.delete(recipeIngredients).where(eq(recipeIngredients.recipeId, recipeId))

    for (const ing of recipeIngs) {
      let ingredient = await db.query.ingredients.findFirst({
        where: eq(ingredients.name, ing.name.toLowerCase()),
      })

      if (!ingredient) {
        const [newIng] = await db
          .insert(ingredients)
          .values({
            name: ing.name.toLowerCase(),
            category: ing.category || 'other',
            createdByUserId: session.user.id,
            updatedByUserId: session.user.id,
          })
          .returning()
        ingredient = newIng
      }

      await db.insert(recipeIngredients).values({
        recipeId,
        ingredientId: ingredient.id,
        quantity: String(ing.quantity),
        unit: ing.unit,
        preparation: ing.preparation,
        createdByUserId: session.user.id,
        updatedByUserId: session.user.id,
      })
    }
  }

  // Return full recipe with ingredients
  const fullRecipe = await db.query.recipes.findFirst({
    where: eq(recipes.id, recipeId),
    with: {
      recipeIngredients: {
        with: {
          ingredient: true,
        },
      },
      recipeTags: {
        with: {
          tag: true,
        },
      },
      createdBy: true,
    },
  })

  return c.json({
    data: {
      id: fullRecipe!.id,
      title: fullRecipe!.title,
      description: fullRecipe!.description,
      servings: fullRecipe!.servings,
      prepTime: fullRecipe!.prepTime,
      cookTime: fullRecipe!.cookTime,
      cuisine: fullRecipe!.cuisine,
      instructions: fullRecipe!.instructions,
      source: fullRecipe!.source,
      type: fullRecipe!.type,
      createdAt: fullRecipe!.createdAt,
      updatedAt: fullRecipe!.updatedAt,
      createdBy: fullRecipe!.createdBy ? { id: fullRecipe!.createdBy.id, name: fullRecipe!.createdBy.name } : null,
      ingredients: fullRecipe!.recipeIngredients.map((ri) => ({
        id: ri.ingredient.id,
        name: ri.ingredient.name,
        quantity: ri.quantity,
        unit: ri.unit,
        preparation: ri.preparation,
        category: ri.ingredient.category,
      })),
      tags: fullRecipe!.recipeTags.map((rt) => ({
        id: rt.tag.id,
        name: rt.tag.name,
        color: rt.tag.color,
      })),
    },
  })
})

// POST /recipes/:id/publish - Toggle public visibility
recipesRouter.post('/:id/publish', async (c) => {
  const session = await getSession(c)
  if (!session) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const currentUser = await getUserWithHousehold(session.user.id)
  if (!currentUser?.householdId) {
    return c.json({ error: 'You must be in a household' }, 400)
  }

  const recipeId = c.req.param('id')

  const existing = await db.query.recipes.findFirst({
    where: and(
      eq(recipes.id, recipeId),
      eq(recipes.householdId, currentUser.householdId)
    ),
  })

  if (!existing) {
    return c.json({ error: 'Recipe not found' }, 404)
  }

  const [updated] = await db
    .update(recipes)
    .set({
      isPublic: not(recipes.isPublic),
      updatedAt: new Date(),
      updatedByUserId: session.user.id,
    })
    .where(eq(recipes.id, recipeId))
    .returning({ id: recipes.id, isPublic: recipes.isPublic })

  return c.json({ data: updated })
})

// DELETE /recipes/:id - Delete a recipe
recipesRouter.delete('/:id', async (c) => {
  const session = await getSession(c)
  if (!session) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const currentUser = await getUserWithHousehold(session.user.id)
  if (!currentUser?.householdId) {
    return c.json({ error: 'You must be in a household to delete recipes' }, 400)
  }

  const recipeId = c.req.param('id')

  // Verify recipe belongs to household
  const existing = await db.query.recipes.findFirst({
    where: and(
      eq(recipes.id, recipeId),
      eq(recipes.householdId, currentUser.householdId)
    ),
  })

  if (!existing) {
    return c.json({ error: 'Recipe not found' }, 404)
  }

  await db.delete(recipes).where(eq(recipes.id, recipeId))

  return c.json({ data: { message: 'Recipe deleted' } })
})

// POST /recipes/:id/tags - Add a tag to a recipe
recipesRouter.post('/:id/tags', async (c) => {
  const session = await getSession(c)
  if (!session) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const currentUser = await getUserWithHousehold(session.user.id)
  if (!currentUser?.householdId) {
    return c.json({ error: 'You must be in a household' }, 400)
  }

  const recipeId = c.req.param('id')
  const parsed = validate(addTagToRecipeSchema, await c.req.json())
  if (!parsed.success) {
    return c.json({ error: parsed.error }, 400)
  }
  const { tagId } = parsed.data

  // Verify recipe and tag belong to household
  const recipe = await db.query.recipes.findFirst({
    where: and(eq(recipes.id, recipeId), eq(recipes.householdId, currentUser.householdId)),
  })
  const tag = await db.query.tags.findFirst({
    where: and(eq(tags.id, tagId), eq(tags.householdId, currentUser.householdId)),
  })

  if (!recipe || !tag) {
    return c.json({ error: 'Recipe or tag not found' }, 404)
  }

  // Check if already tagged
  const existing = await db.query.recipeTags.findFirst({
    where: and(eq(recipeTags.recipeId, recipeId), eq(recipeTags.tagId, tagId)),
  })

  if (existing) {
    return c.json({ error: 'Tag already added' }, 400)
  }

  await db.insert(recipeTags).values({
    recipeId,
    tagId,
    createdByUserId: session.user.id,
    updatedByUserId: session.user.id,
  })

  return c.json({ data: { message: 'Tag added' } }, 201)
})

// DELETE /recipes/:id/tags/:tagId - Remove a tag from a recipe
recipesRouter.delete('/:id/tags/:tagId', async (c) => {
  const session = await getSession(c)
  if (!session) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const recipeId = c.req.param('id')
  const tagId = c.req.param('tagId')

  await db.delete(recipeTags).where(
    and(eq(recipeTags.recipeId, recipeId), eq(recipeTags.tagId, tagId))
  )

  return c.json({ data: { message: 'Tag removed' } })
})

export default recipesRouter
