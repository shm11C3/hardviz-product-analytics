import { Hono } from 'hono'
import { batchesRoute } from './routes/batches'
import { publicRoute } from './routes/public'
import type { AppEnv, AppOptions } from './types'

export function createApp(options: AppOptions): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  app.route('/v1/batches', batchesRoute(options))
  app.route('/v1/public', publicRoute(options))

  app.notFound((context) => {
    context.header('Cache-Control', 'no-store')
    return context.json({ error: 'not_found' }, 404)
  })

  // The error is reported without the request: no body, header, or connection
  // metadata may reach the logs.
  app.onError((error, context) => {
    console.error(JSON.stringify({ message: error.message }))
    context.header('Cache-Control', 'no-store')
    return context.json({ error: 'internal_error' }, 500)
  })

  return app
}
