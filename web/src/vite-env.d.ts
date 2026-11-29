/// <reference types="vite/client" />
interface ImportMetaEnv {
  /** mock (по умолчанию) — всё на подделке; http — живые методы идут на сервер, остальные на подделке. */
  readonly VITE_API?: 'mock' | 'http'
}
