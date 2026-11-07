export interface AppEnv {
  Bindings: CloudflareBindings
}

export interface AppOptions {
  /** The Worker's clock; every day window and quality counter uses its UTC date. */
  now: () => Date
}
