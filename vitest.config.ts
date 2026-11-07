import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'
import { unstable_readConfig } from 'wrangler'

const WRANGLER_CONFIG = './wrangler.jsonc'

// Tests run inside workerd through Miniflare, with the bindings declared in
// wrangler.jsonc, so D1 behaves like the deployed database. The migrations are
// read here, in Node.js, and applied inside the runtime by tests/setup.ts.
export default defineConfig(async () => {
  const migrations = await readD1Migrations('./migrations')
  // The plugin also loads .dev.vars, which may hold a local preview override.
  // Tests pin the vars to the values production reads from wrangler.jsonc.
  const { vars } = unstable_readConfig({ config: WRANGLER_CONFIG })

  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: WRANGLER_CONFIG },
        miniflare: { bindings: { ...vars, TEST_MIGRATIONS: migrations } },
      }),
    ],
    test: {
      include: ['tests/**/*.test.ts'],
      setupFiles: ['./tests/setup.ts'],
    },
  }
})
