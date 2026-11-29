/// <reference types="vite/client" />
interface ImportMetaEnv {
  /** mock (по умолчанию) — всё на подделке; http — живые методы идут на сервер, остальные на подделке. */
  readonly VITE_API?: 'mock' | 'http'
}
interface ImportMetaEnv {
  /** Адрес атласа: если задан, внизу меню появляется ссылка «Атлас». Хост в коде не держим. */
  readonly VITE_ATLAS_URL?: string
}
