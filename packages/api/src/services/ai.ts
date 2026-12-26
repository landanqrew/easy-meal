import OpenAI from 'openai'
import type {
  ChatCompletionContentPart,
  ChatCompletionCreateParamsNonStreaming,
} from 'openai/resources/chat/completions'
import type { RecipePreferences, GeneratedRecipe } from '@easy-meal/shared'
import { buildPreferencesPrompt } from '../lib/preferences'

if (!process.env.OPENROUTER_API_KEY && process.env.NODE_ENV === 'production') {
  throw new Error('OPENROUTER_API_KEY must be set in production')
}

export const AI_MODEL = process.env.AI_MODEL || 'google/gemini-3.8-flash'

let client: OpenAI | undefined

// Created lazily so the API can still boot in development without a key
function getClient(): OpenAI {
  const apiKey = process.env.OPENROUTER_API_KEY
  if (!apiKey) {
    throw new Error('OPENROUTER_API_KEY is not set')
  }
  client ??= new OpenAI({
    apiKey,
    baseURL: 'https://openrouter.ai/api/v1',
    defaultHeaders: { 'X-OpenRouter-Title': 'Easy Meal' },
  })
  return client
}

// OpenRouter-specific routing option, not part of the OpenAI SDK types
type OpenRouterParams = ChatCompletionCreateParamsNonStreaming & {
  provider?: { require_parameters?: boolean }
}

export type { RecipePreferences, GeneratedRecipe }

// ============================================================================
// STRUCTURED OUTPUT
// ============================================================================

type JsonSchema = Record<string, unknown>

const INGREDIENT_CATEGORIES = ['produce', 'dairy', 'meat', 'seafood', 'pantry', 'frozen', 'bakery', 'beverages', 'other']
const RECIPE_TYPES = ['full_meal', 'entree', 'side', 'dessert', 'appetizer', 'snack', 'drink', 'other']

const RECIPE_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    description: { type: 'string' },
    servings: { type: 'integer' },
    prepTime: { type: 'integer' },
    cookTime: { type: 'integer' },
    cuisine: { type: 'string' },
    type: { type: 'string', enum: RECIPE_TYPES },
    ingredients: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          quantity: { type: 'number' },
          unit: { type: 'string' },
          category: { type: 'string', enum: INGREDIENT_CATEGORIES },
          preparation: { type: 'string' },
        },
        required: ['name', 'quantity', 'unit', 'category'],
        additionalProperties: false,
      },
    },
    instructions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          stepNumber: { type: 'integer' },
          text: { type: 'string' },
        },
        required: ['stepNumber', 'text'],
        additionalProperties: false,
      },
    },
  },
  required: ['title', 'description', 'servings', 'prepTime', 'cookTime', 'cuisine', 'type', 'ingredients', 'instructions'],
  additionalProperties: false,
}

// Extraction may legitimately find no recipe, so the model returns either a full recipe or an error marker
const EXTRACTION_SCHEMA: JsonSchema = {
  anyOf: [
    RECIPE_SCHEMA,
    {
      type: 'object',
      properties: { error: { type: 'string', enum: ['no_recipe_found'] } },
      required: ['error'],
      additionalProperties: false,
    },
  ],
}

const INGREDIENT_MATCHES_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    matches: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          recipeIngredient: { type: 'string' },
          matchedTo: { type: 'string' },
          isNew: { type: 'boolean' },
          category: { type: 'string', enum: INGREDIENT_CATEGORIES },
        },
        required: ['recipeIngredient', 'matchedTo', 'isNew'],
        additionalProperties: false,
      },
    },
  },
  required: ['matches'],
  additionalProperties: false,
}

async function complete(params: OpenRouterParams): Promise<string> {
  const completion = await getClient().chat.completions.create(params)
  const text = completion.choices[0]?.message.content
  if (!text) {
    throw new Error('Empty response from AI')
  }
  return text
}

async function generateJson<T>(
  content: string | ChatCompletionContentPart[],
  schemaName: string,
  schema: JsonSchema
): Promise<T> {
  const text = await complete({
    model: AI_MODEL,
    messages: [{ role: 'user', content }],
    response_format: { type: 'json_schema', json_schema: { name: schemaName, strict: true, schema } },
    // Only route to providers that honor response_format
    provider: { require_parameters: true },
  })
  return JSON.parse(text) as T
}

function isCompleteRecipe(recipe: Partial<GeneratedRecipe>): recipe is GeneratedRecipe {
  return Boolean(recipe.title && recipe.ingredients?.length && recipe.instructions?.length)
}

function documentPart(base64: string, mimeType: string): ChatCompletionContentPart {
  const dataUrl = `data:${mimeType};base64,${base64}`
  return mimeType === 'application/pdf'
    ? { type: 'file', file: { filename: 'recipe.pdf', file_data: dataUrl } }
    : { type: 'image_url', image_url: { url: dataUrl } }
}

// ============================================================================
// RECIPE GENERATION
// ============================================================================

const RECIPE_GENERATION_PROMPT = `You are a professional chef assistant that creates detailed, delicious recipes based on user preferences.

Given the user's preferences, generate a complete recipe in JSON format.

IMPORTANT RULES:
1. All ingredient quantities must be numeric (use decimals like 0.5, 0.25, 0.33)
2. Use standard US cooking units (cup, tbsp, tsp, oz, lb, piece, clove, etc.)
3. Respect ALL dietary restrictions - never include restricted ingredients
4. Category must be one of: produce, dairy, meat, seafood, pantry, frozen, bakery, beverages, other
5. Keep instructions clear and numbered
6. Prep time and cook time in minutes
7. Type must be one of: full_meal, entree, side, dessert, appetizer, snack, drink, other. Use "full_meal" for complete meals, "entree" for main dishes, "side" for side dishes, etc.

Respond ONLY with valid JSON matching this exact structure:
{
  "title": "Recipe Title",
  "description": "Brief appetizing description",
  "servings": 4,
  "prepTime": 15,
  "cookTime": 30,
  "cuisine": "Italian",
  "type": "entree",
  "ingredients": [
    {
      "name": "ingredient name (lowercase, canonical form)",
      "quantity": 1.5,
      "unit": "cup",
      "category": "produce",
      "preparation": "diced"
    }
  ],
  "instructions": [
    {"stepNumber": 1, "text": "First step..."},
    {"stepNumber": 2, "text": "Second step..."}
  ]
}`

export async function generateRecipe(preferences: RecipePreferences): Promise<GeneratedRecipe> {
  const userPreferences = buildPreferencesPrompt(preferences)

  const recipe = await generateJson<Partial<GeneratedRecipe>>(
    `${RECIPE_GENERATION_PROMPT}\n\nUser Preferences:\n${userPreferences}`,
    'recipe',
    RECIPE_SCHEMA
  )

  if (!isCompleteRecipe(recipe)) {
    throw new Error('Invalid recipe structure from AI')
  }

  return recipe
}

// ============================================================================
// CHAT-BASED RECIPE GENERATION
// ============================================================================

const CHAT_SYSTEM_PROMPT = `You are a friendly, enthusiastic chef assistant helping someone decide what to cook. Your goal is to have a short conversation to understand what they want, then generate a complete recipe.

CONVERSATION RULES:
1. Be warm and conversational but concise (1-3 sentences per response).
2. If the user's description is vague (e.g., "something easy" or "chicken"), ask 1-2 clarifying questions about things like cuisine style, cooking method, time available, or specific ingredients they have on hand.
3. Don't ask more than 2 questions before generating a recipe. If the user has given you a protein and a general direction, that's enough.
4. If the user gives you enough detail to create a recipe right away, go ahead and generate it immediately without asking more questions.

RESPONSE FORMAT:
- When you are still chatting (asking questions or responding conversationally), respond with ONLY a plain text message. Do NOT include any JSON.
- When you are ready to present a recipe, respond with your conversational message FOLLOWED BY a JSON code block containing the recipe.

Example conversational response:
"That sounds great! Do you have a preference for cuisine style, or should I surprise you?"

Example recipe response:
"Here's a delicious recipe for you!

\`\`\`json
{
  "title": "Recipe Title",
  "description": "Brief appetizing description",
  "servings": 4,
  "prepTime": 15,
  "cookTime": 30,
  "cuisine": "Italian",
  "type": "entree",
  "ingredients": [
    {"name": "ingredient name", "quantity": 1.5, "unit": "cup", "category": "produce", "preparation": "diced"}
  ],
  "instructions": [
    {"stepNumber": 1, "text": "First step..."},
    {"stepNumber": 2, "text": "Second step..."}
  ]
}
\`\`\`"

RECIPE JSON RULES (same as structured generation):
1. All ingredient quantities must be numeric (use decimals like 0.5, 0.25, 0.33)
2. Use standard US cooking units (cup, tbsp, tsp, oz, lb, piece, clove, etc.)
3. Respect ALL dietary restrictions - never include restricted ingredients
4. Category must be one of: produce, dairy, meat, seafood, pantry, frozen, bakery, beverages, other
5. Keep instructions clear and numbered
6. Prep time and cook time in minutes
7. Ingredient names must be lowercase, canonical form
8. Type must be one of: full_meal, entree, side, dessert, appetizer, snack, drink, other`

export type ChatMessage = {
  role: 'user' | 'assistant'
  content: string
}

export type ChatRecipeResponse = {
  message: string
  recipe?: GeneratedRecipe
}

export async function chatRecipeGeneration(
  messages: ChatMessage[],
  dietaryRestrictions?: string[]
): Promise<ChatRecipeResponse> {
  let systemPrompt = CHAT_SYSTEM_PROMPT
  if (dietaryRestrictions?.length) {
    systemPrompt += `\n\nIMPORTANT: The user has the following dietary restrictions that MUST be respected: ${dietaryRestrictions.join(', ')}. Never suggest ingredients that violate these restrictions.`
  }

  const response = await complete({
    model: AI_MODEL,
    messages: [{ role: 'system', content: systemPrompt }, ...messages],
  })

  // Check if the response contains a recipe JSON
  const jsonMatch = response.match(/```json\n?([\s\S]*?)\n?```/)
  if (jsonMatch) {
    const messageText = response.replace(/```json\n?[\s\S]*?\n?```/, '').trim()
    try {
      const recipe = JSON.parse(jsonMatch[1]) as GeneratedRecipe
      if (recipe.title && recipe.ingredients && recipe.instructions) {
        return {
          message: messageText || `Here's your recipe for ${recipe.title}!`,
          recipe,
        }
      }
    } catch {
      // JSON parse failed, treat as conversational
    }
  }

  return { message: response }
}

// ============================================================================
// PDF RECIPE EXTRACTION
// ============================================================================

const PDF_EXTRACTION_PROMPT = `You are a recipe extraction assistant. Extract the recipe from this document/image and output it as structured JSON.

IMPORTANT RULES:
1. Extract ONLY the recipe content — ignore ads, blog text, navigation, comments, sidebars, and life-story preambles.
2. All ingredient quantities must be numeric (use decimals like 0.5, 0.25, 0.33).
3. Use standard US cooking units (cup, tbsp, tsp, oz, lb, piece, clove, etc.).
4. Category must be one of: produce, dairy, meat, seafood, pantry, frozen, bakery, beverages, other.
5. Ingredient names must be lowercase, canonical form (e.g., "olive oil" not "extra virgin olive oil").
6. Keep instructions clear and numbered.
7. Prep time and cook time in minutes.

INGREDIENT MATCHING:
When the PDF mentions an ingredient, check the provided list of existing database ingredient names below. If a PDF ingredient is semantically the same as a database ingredient, use the EXACT database name (e.g., if the PDF says "Roma tomatoes" and the database has "tomato", use "tomato"). Only introduce a new ingredient name when no reasonable match exists.

If the PDF contains no recognizable recipe, respond with: {"error": "no_recipe_found"}

8. Type must be one of: full_meal, entree, side, dessert, appetizer, snack, drink, other. Classify based on the recipe content.

Otherwise respond ONLY with valid JSON matching this exact structure:
{
  "title": "Recipe Title",
  "description": "Brief appetizing description",
  "servings": 4,
  "prepTime": 15,
  "cookTime": 30,
  "cuisine": "Italian",
  "type": "entree",
  "ingredients": [
    {
      "name": "ingredient name (lowercase, canonical form)",
      "quantity": 1.5,
      "unit": "cup",
      "category": "produce",
      "preparation": "diced"
    }
  ],
  "instructions": [
    {"stepNumber": 1, "text": "First step..."},
    {"stepNumber": 2, "text": "Second step..."}
  ]
}`

export async function extractRecipeFromPDF(
  pdfBase64: string,
  mimeType: string,
  existingIngredientNames: string[]
): Promise<GeneratedRecipe> {
  const ingredientList = existingIngredientNames.length > 0
    ? existingIngredientNames.map((n) => `- ${n}`).join('\n')
    : '(database is empty)'

  const promptText = `${PDF_EXTRACTION_PROMPT}

Existing ingredient names in the database:
${ingredientList}`

  const { error, ...recipe } = await generateJson<Partial<GeneratedRecipe> & { error?: string }>(
    [documentPart(pdfBase64, mimeType), { type: 'text', text: promptText }],
    'recipe_extraction',
    EXTRACTION_SCHEMA
  )

  if (error === 'no_recipe_found') {
    throw new Error('No recipe found in the uploaded PDF')
  }

  if (!isCompleteRecipe(recipe)) {
    throw new Error('Failed to parse recipe from PDF')
  }

  return recipe
}

// ============================================================================
// INGREDIENT NORMALIZATION
// ============================================================================

const INGREDIENT_MATCHING_PROMPT = `You are a kitchen ingredient database assistant.

Given a list of ingredient names from a recipe and a list of existing ingredients in the database, determine which recipe ingredients match existing database entries and which are new.

For each recipe ingredient, either:
1. Match it to an existing database ingredient (use exact database name)
2. Mark it as new and provide a canonical name

Rules for canonical names:
- Lowercase
- Singular form (not plural)
- No brand names
- Most common/general term (e.g., "olive oil" not "extra virgin olive oil")
- Category must be one of: produce, dairy, meat, seafood, pantry, frozen, bakery, beverages, other

Respond ONLY with valid JSON:
{
  "matches": [
    {"recipeIngredient": "diced tomatoes", "matchedTo": "tomato", "isNew": false},
    {"recipeIngredient": "fresh basil leaves", "matchedTo": "basil", "isNew": false},
    {"recipeIngredient": "pancetta", "matchedTo": "pancetta", "isNew": true, "category": "meat"}
  ]
}`

export type IngredientMatch = {
  recipeIngredient: string
  matchedTo: string
  isNew: boolean
  category?: string
}

export async function normalizeIngredients(
  recipeIngredients: string[],
  existingIngredients: string[]
): Promise<IngredientMatch[]> {
  const prompt = `${INGREDIENT_MATCHING_PROMPT}

Recipe ingredients to process:
${recipeIngredients.map((i) => `- ${i}`).join('\n')}

Existing ingredients in database:
${existingIngredients.length > 0 ? existingIngredients.map((i) => `- ${i}`).join('\n') : '(database is empty)'}`

  const { matches } = await generateJson<{ matches: IngredientMatch[] }>(prompt, 'ingredient_matches', INGREDIENT_MATCHES_SCHEMA)
  return matches
}
