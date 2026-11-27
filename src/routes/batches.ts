import { Hono } from 'hono'
import { goLiveMonth } from '../config'
import { MAX_BODY_BYTES } from '../contract'
import { utcDay } from '../date'
import { incrementQuality, ingestBatch } from '../ingest/store'
import { validateBatch } from '../ingest/validate'
import type { AppEnv, AppOptions } from '../types'

/**
 * Reads at most `limit` bytes of the body. Returns null as soon as the
 * declared or actual length exceeds it, without buffering the rest.
 */
async function readCappedBody(request: Request, limit: number): Promise<Uint8Array | null> {
  const declared = request.headers.get('Content-Length')
  if (declared !== null && Number(declared) > limit) return null
  if (request.body === null) return new Uint8Array()

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }

  const body = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return body
}

/** The body as JSON, or undefined when it is not valid UTF-8 JSON. */
function parseJson(body: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
  } catch {
    return undefined
  }
}

/**
 * Whether the request declares a JSON body. A browser sends `text/plain`,
 * form, and multipart bodies cross-origin without a CORS preflight, and this
 * route answers no preflight, so requiring `application/json` keeps any web
 * page from making its visitors' browsers post batches. It does not stop a
 * non-browser client, which can send any header.
 */
function isJsonContentType(request: Request): boolean {
  const value = request.headers.get('Content-Type')
  if (value === null) return false
  const mediaType = value.split(';', 1)[0] ?? ''
  return mediaType.trim().toLowerCase() === 'application/json'
}

/**
 * The connection's address, which keys the edge rate limit and is used for
 * nothing else: it is neither stored nor logged.
 */
function rateLimitKey(request: Request): string {
  return request.headers.get('CF-Connecting-IP') ?? 'unknown'
}

/**
 * POST /v1/batches: rate limit, media type, body cap, strict validation, then
 * ingest. Each handled response (202, 400, 413, 415, 429) increments a quality counter for
 * the UTC day of receipt; a thrown error, such as a malformed GO_LIVE_MONTH,
 * answers 500 and is not counted.
 */
export function batchesRoute(options: AppOptions): Hono<AppEnv> {
  const route = new Hono<AppEnv>()

  // No request body or header is logged on any path below.
  route.post('/', async (context) => {
    context.header('Cache-Control', 'no-store')
    const db = context.env.DB
    const today = utcDay(options.now())
    // Read first: a malformed var fails the request before anything is counted.
    const launchMonth = goLiveMonth(context.env)

    const { success } = await context.env.RATE_LIMITER.limit({
      key: rateLimitKey(context.req.raw),
    })
    if (!success) {
      await incrementQuality(db, today, 'rate_limited')
      return context.json({ error: 'rate_limited' }, 429)
    }

    if (!isJsonContentType(context.req.raw)) {
      await incrementQuality(db, today, 'unsupported_media_type')
      return context.json({ error: 'unsupported_media_type' }, 415)
    }

    const body = await readCappedBody(context.req.raw, MAX_BODY_BYTES)
    if (body === null) {
      await incrementQuality(db, today, 'too_large')
      return context.json({ error: 'too_large' }, 413)
    }

    const result = validateBatch(parseJson(body), today, launchMonth)
    if (!result.ok) {
      await incrementQuality(db, today, result.reason)
      return context.json({ error: result.reason }, 400)
    }

    // A repeated batch id is acknowledged the same way, so a client whose
    // response was lost can retry without being counted twice.
    await ingestBatch(db, result.batch, today)
    return context.json({ status: 'accepted' }, 202)
  })

  return route
}
