// Bindings declared in wrangler.jsonc. Kept by hand, like the download
// dashboard, so the file stays readable.
// biome-ignore lint/suspicious/noEmptyInterface: bindings are added with the features that use them
interface CloudflareBindings {}

declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import('./src/index')
  }
  interface Env extends CloudflareBindings {}
}
