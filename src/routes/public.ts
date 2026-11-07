import { Hono } from 'hono'
import { goLiveMonth } from '../config'
import { utcDay } from '../date'
import { activeInstallations } from '../public/active-installations'
import { dayRange, InvalidQuery, monthRange } from '../public/common'
import { featureUsage } from '../public/feature-usage'
import { retention } from '../public/retention'
import { stateFlags } from '../public/state-flags'
import type { AppEnv, AppOptions } from '../types'

/** Aggregates change at most a few times an hour; let the edge and browsers reuse them. */
const PUBLIC_CACHE_CONTROL = 'public, max-age=300'

/**
 * GET routes under /v1/public. Each reads aggregate tables only and answers
 * 400 `invalid_query` for a bad range or period kind.
 */
export function publicRoute(options: AppOptions): Hono<AppEnv> {
  const route = new Hono<AppEnv>()

  // Aggregate rows only, readable from any origin, such as the project website.
  route.use('*', async (context, next) => {
    await next()
    context.header('Access-Control-Allow-Origin', '*')
    if (context.res.ok) context.header('Cache-Control', PUBLIC_CACHE_CONTROL)
  })

  route.onError((error, context) => {
    if (!(error instanceof InvalidQuery)) throw error
    context.header('Cache-Control', 'no-store')
    return context.json({ error: 'invalid_query' }, 400)
  })

  route.get('/active-installations', async (context) => {
    const today = utcDay(options.now())
    const query = context.req.query()
    const periodKind = query.period ?? 'day'
    if (periodKind !== 'day' && periodKind !== 'month') throw new InvalidQuery()
    const range = periodKind === 'day' ? dayRange(query, today) : monthRange(query, today)
    return context.json(
      await activeInstallations(context.env.DB, periodKind, range, today, goLiveMonth(context.env)),
    )
  })

  route.get('/retention', async (context) => {
    const today = utcDay(options.now())
    const range = monthRange(context.req.query(), today)
    return context.json(await retention(context.env.DB, range, today, goLiveMonth(context.env)))
  })

  route.get('/feature-usage', async (context) => {
    const today = utcDay(options.now())
    const range = dayRange(context.req.query(), today)
    return context.json(await featureUsage(context.env.DB, range, today))
  })

  route.get('/state-flags', async (context) => {
    const today = utcDay(options.now())
    const range = dayRange(context.req.query(), today)
    return context.json(await stateFlags(context.env.DB, range, today))
  })

  return route
}
