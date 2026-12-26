import { describe, expect, test } from 'bun:test'
import type { GeneratedRecipe } from '@easy-meal/shared'
import { chatRecipeGeneration, extractRecipeFromPDF, generateRecipe, normalizeIngredients } from './ai'

// Live calls through OpenRouter: opt in with `bun run test:integration` (requires OPENROUTER_API_KEY)
const enabled = Boolean(process.env.RUN_AI_INTEGRATION && process.env.OPENROUTER_API_KEY)
const AI_TIMEOUT_MS = 60_000

const INGREDIENT_CATEGORIES = ['produce', 'dairy', 'meat', 'seafood', 'pantry', 'frozen', 'bakery', 'beverages', 'other']

function expectValidRecipe(recipe: GeneratedRecipe) {
  expect(recipe.title.length).toBeGreaterThan(0)
  expect(recipe.servings).toBeGreaterThan(0)
  expect(recipe.ingredients.length).toBeGreaterThan(0)
  expect(recipe.instructions.length).toBeGreaterThan(0)
  for (const ingredient of recipe.ingredients) {
    expect(typeof ingredient.quantity).toBe('number')
    expect(INGREDIENT_CATEGORIES).toContain(ingredient.category)
  }
}

// Builds a single-page PDF with one line of Helvetica text per entry
function buildTextPdf(lines: string[]): string {
  const escape = (s: string) => s.replace(/[\\()]/g, '\\$&')
  const text = lines.map((line) => `(${escape(line)}) '`).join('\n')
  const stream = `BT /F1 12 Tf 14 TL 50 760 Td\n${text}\nET`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ]

  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((body, i) => {
    const offset = pdf.length
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`
    return offset
  })
  const xrefOffset = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  pdf += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`

  return Buffer.from(pdf, 'latin1').toString('base64')
}

describe.skipIf(!enabled)('AI service (live OpenRouter)', () => {
  test('generateRecipe returns a structured recipe honoring preferences', async () => {
    const recipe = await generateRecipe({
      protein: 'chicken',
      cuisine: 'Mexican',
      mealType: 'dinner',
      servings: 2,
      dietaryRestrictions: ['dairy-free'],
    })

    expectValidRecipe(recipe)
  }, AI_TIMEOUT_MS)

  test('chatRecipeGeneration returns a recipe when given enough detail', async () => {
    const result = await chatRecipeGeneration([
      { role: 'user', content: 'Quick chicken stir fry for 2. I have rice and broccoli. Just give me the recipe now.' },
    ])

    expect(result.message.length).toBeGreaterThan(0)
    expect(result.recipe).toBeDefined()
    expectValidRecipe(result.recipe!)
  }, AI_TIMEOUT_MS)

  test('chatRecipeGeneration carries conversation history', async () => {
    const result = await chatRecipeGeneration([
      { role: 'user', content: 'I want something with salmon.' },
      { role: 'assistant', content: 'Sounds great! Any cuisine preference, and how much time do you have?' },
      { role: 'user', content: 'Japanese, 30 minutes, serves 2. Give me the recipe now.' },
    ])

    expect(result.recipe).toBeDefined()
    expectValidRecipe(result.recipe!)
    expect(JSON.stringify(result.recipe).toLowerCase()).toContain('salmon')
  }, AI_TIMEOUT_MS)

  test('extractRecipeFromPDF extracts a recipe and reuses existing ingredient names', async () => {
    const pdf = buildTextPdf([
      'Grandma\'s Pancakes',
      'Serves 4. Prep 10 minutes. Cook 15 minutes.',
      'Ingredients:',
      '1 1/2 cups all-purpose flour',
      '2 large eggs',
      '1 1/4 cups whole milk',
      '2 tbsp granulated sugar',
      'Instructions:',
      '1. Whisk the dry ingredients together.',
      '2. Beat in the eggs and milk until smooth.',
      '3. Cook 1/4 cup portions on a hot griddle until golden.',
    ])

    const recipe = await extractRecipeFromPDF(pdf, 'application/pdf', ['flour', 'egg', 'milk', 'sugar'])

    expectValidRecipe(recipe)
    expect(recipe.title.toLowerCase()).toContain('pancake')
    const names = recipe.ingredients.map((i) => i.name)
    expect(names).toContain('egg')
    expect(names).toContain('flour')
  }, AI_TIMEOUT_MS)

  test('extractRecipeFromPDF rejects a document with no recipe', async () => {
    const pdf = buildTextPdf([
      'Quarterly Facilities Report',
      'The parking garage will be repainted next month.',
      'Please use the north entrance during construction.',
    ])

    await expect(extractRecipeFromPDF(pdf, 'application/pdf', [])).rejects.toThrow('No recipe found in the uploaded PDF')
  }, AI_TIMEOUT_MS)

  test('normalizeIngredients matches to existing names and flags new ones', async () => {
    const matches = await normalizeIngredients(['diced roma tomatoes', 'pancetta'], ['tomato', 'basil'])

    const tomato = matches.find((m) => m.recipeIngredient === 'diced roma tomatoes')
    expect(tomato).toMatchObject({ matchedTo: 'tomato', isNew: false })
    const pancetta = matches.find((m) => m.recipeIngredient === 'pancetta')
    expect(pancetta).toMatchObject({ isNew: true, category: 'meat' })
  }, AI_TIMEOUT_MS)
})
