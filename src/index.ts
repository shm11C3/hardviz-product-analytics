import { Hono } from 'hono'

const app = new Hono<{ Bindings: CloudflareBindings }>()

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

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<CloudflareBindings>
