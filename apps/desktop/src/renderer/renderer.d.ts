import type { VelinApi } from '@velin/contracts/velin-api'

declare global {
  // Vite 在构建时从 apps/desktop/package.json 注入。
  const __VELIN_APP_VERSION__: string
  interface Window {
    velin: VelinApi
  }
}

export {}
