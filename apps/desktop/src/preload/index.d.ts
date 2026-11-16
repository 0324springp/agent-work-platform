import type { AwpApi } from '@awp/core'

declare global {
  interface Window {
    awp: AwpApi
  }
}

export {}
