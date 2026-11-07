import { createApp } from './app'

const app = createApp({ now: () => new Date() })

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<CloudflareBindings>
