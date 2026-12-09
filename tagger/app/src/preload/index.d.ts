import type { TaggerApi } from './index'

declare global {
  interface Window {
    tagger: TaggerApi
  }
}

export {}
