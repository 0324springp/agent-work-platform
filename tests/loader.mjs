import { existsSync } from 'node:fs'
import { dirname, resolve as resolvePath } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/**
 * Node 原生支持 .ts 的类型擦除，但 ESM 解析仍然要求显式扩展名。
 * 仓库内部用的是 Bundler 解析（允许省略扩展名），
 * 这个钩子补上 .ts / .tsx / /index.ts 的回退，让测试能直接加载源码。
 */
const CANDIDATES = ['', '.ts', '.tsx', '/index.ts', '/index.tsx']

export async function resolve(specifier, context, nextResolve) {
  // 测试主进程源码（bridge/client.ts 等）时没有 electron 运行时，
  // 提供一个最小 stub：client.ts 只用 app.isPackaged / getAppPath 与 BrowserWindow.getAllWindows。
  if (specifier === 'electron') {
    return {
      url: pathToFileURL(resolvePath(dirname(fileURLToPath(import.meta.url)), 'electron-stub.mjs')).href,
      shortCircuit: true,
      format: 'module'
    }
  }
  try {
    return await nextResolve(specifier, context)
  } catch (error) {
    if (specifier.startsWith('.') || specifier.startsWith('/')) {
      const parent = context.parentURL ? fileURLToPath(context.parentURL) : process.cwd()
      const base = resolvePath(dirname(parent), specifier)
      for (const suffix of CANDIDATES) {
        const candidate = base + suffix
        if (existsSync(candidate)) {
          return {
            url: pathToFileURL(candidate).href,
            shortCircuit: true,
            format: 'module-typescript'
          }
        }
      }
    }
    throw error
  }
}
