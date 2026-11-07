import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

// Tests run inside workerd through Miniflare, with the bindings declared in
// wrangler.jsonc, so storage behaves like the deployed Worker's.
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.jsonc' } })],
  test: {
    include: ['tests/**/*.test.ts'],
  },
})
