import { createWriteStream, type WriteStream } from 'node:fs'
import { join } from 'node:path'
import { getLogDir } from './env'

type Level = 'debug' | 'info' | 'warn' | 'error'

let stream: WriteStream | null = null

function getStream(): WriteStream {
  if (stream) return stream
  const day = new Date().toISOString().slice(0, 10)
  stream = createWriteStream(join(getLogDir(), `app-${day}.log`), { flags: 'a' })
  return stream
}

function write(level: Level, scope: string, message: string, extra?: unknown): void {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    scope,
    message,
    ...(extra === undefined ? {} : { extra })
  })
  // eslint-disable-next-line no-console
  console.log(`[${level}] [${scope}] ${message}`, extra === undefined ? '' : extra)
  getStream().write(line + '\n')
}

export function createLogger(scope: string) {
  return {
    debug: (message: string, extra?: unknown) => write('debug', scope, message, extra),
    info: (message: string, extra?: unknown) => write('info', scope, message, extra),
    warn: (message: string, extra?: unknown) => write('warn', scope, message, extra),
    error: (message: string, extra?: unknown) => write('error', scope, message, extra)
  }
}

export const logger = createLogger('app')
