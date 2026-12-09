import type { MuqApi } from './index'

declare global {
  interface Window {
    muq: MuqApi
  }
}

export {}
