import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

describe('worker', () => {
  it('answers an unknown path with an uncacheable JSON 404', async () => {
    const response = await exports.default.fetch('https://analytics.hardviz.com/unknown')

    expect(response.status).toBe(404)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.json()).toEqual({ error: 'not_found' })
  })
})
