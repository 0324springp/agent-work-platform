import { readFileSync } from 'node:fs'

/**
 * electron-builder 打包配置。
 *
 * 自动更新源是唯一需要外部信息的地方，集中在同目录的 update-feed.json：
 *   - url 为空  → 不写 publish 段，本次产物不含 latest.yml，自动更新不可用
 *   - url 有值  → 写 generic provider，electron-builder 会额外产出 latest.yml，
 *                  并把 provider/url 写进 resources/app-update.yml，
 *                  electron-updater 运行时自动读取，不需要在代码里再写一遍地址。
 */
const feed = JSON.parse(readFileSync(new URL('./update-feed.json', import.meta.url), 'utf8'))
const updateUrl = (feed.url || '').trim()

// 产物目录：默认 release/，可用 AWP_RELEASE_OUTPUT 换到别处
// （例如旧产物被别的程序占用、想保留多份构建时）
const outputDir = (process.env.AWP_RELEASE_OUTPUT || '../../release').trim()

const config = {
  appId: 'com.agentworkplatform.desktop',
  productName: 'AgentWorkPlatform',
  directories: {
    buildResources: 'build',
    output: outputDir
  },
  files: ['out/**/*', 'package.json'],
  extraResources: [
    {
      from: '../../native/agent-bridge/target/release/agent-bridge.exe',
      to: 'agent-bridge.exe'
    }
  ],
  asar: true,
  npmRebuild: false,
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }]
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true
  }
}

if (updateUrl) {
  config.publish = [{ provider: feed.provider || 'generic', url: updateUrl }]
} else {
  console.warn(
    '[electron-builder] update-feed.json 的 url 为空：本次产物不含 latest.yml，自动更新不可用。'
  )
}

export default config
