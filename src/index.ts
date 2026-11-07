import { createApp } from './app'
import { utcDay } from './date'
import { applyRetention } from './retention'

const app = createApp({ now: () => new Date() })

export default {
  fetch: app.fetch,
  async scheduled(controller, env, _context): Promise<void> {
    await applyRetention(env.DB, utcDay(new Date(controller.scheduledTime)))
  },
} satisfies ExportedHandler<CloudflareBindings>
