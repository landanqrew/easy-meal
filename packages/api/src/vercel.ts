// Vercel Function entry: adapts the Hono app to Node's (req, res) handler signature
import { getRequestListener } from '@hono/node-server'
import app from './app'

export default getRequestListener(app.fetch)
