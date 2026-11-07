// Bindings declared in wrangler.jsonc. Kept by hand, like the download
// dashboard, so the file stays readable.
interface CloudflareBindings {
  DB: D1Database
  RATE_LIMITER: RateLimit
  /** `YYYY-MM`; read through goLiveMonth() in src/config.ts. */
  GO_LIVE_MONTH: string
}

declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import('./src/index')
  }
  interface Env extends CloudflareBindings {
    /** Migrations read by vitest.config.ts; present only in tests. */
    TEST_MIGRATIONS: import('cloudflare:test').D1Migration[]
  }
}
