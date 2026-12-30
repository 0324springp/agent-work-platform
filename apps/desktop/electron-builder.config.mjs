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
  // 产物文件名：不能用空格。
  //
  // GitHub 在保存 Release 资产时会对文件名做规范化（平台侧 sanitize_file_name），
  // 空格会被换成点：本地 "AgentWorkPlatform Setup 0.2.0.exe" 上传后变成
  // "AgentWorkPlatform.Setup.0.2.0.exe"，而 electron-builder 写进 latest.yml 的
  // path / files[].url 仍是带空格的名字 → electron-updater 拼出的下载地址 404。
  // 0.2.0 就翻车过一次，发布后靠人工重传 latest.yml 才恢复自动更新。
  //
  // 规则与依据见 scripts/lib/github-asset-name.mjs 顶部的说明。
  // 改这个名字时记得同步：scripts/verify-release-assets.mjs 会校验
  // 「上传后的真实资产名」与 latest.yml 里的 path / files[].url 逐字相同。
  artifactName: '${productName}-${version}-Setup.${ext}',
  directories: {
    buildResources: 'build',
    output: outputDir
  },
  files: ['out/**/*', 'package.json'],
  extraResources: [
    {
      from: '../../native/agent-bridge/target/release/agent-bridge.exe',
      to: 'agent-bridge.exe'
    },
    {
      from: 'build/icon.ico',
      to: 'icon.ico'
    },
    {
      from: 'build/icon.png',
      to: 'icon.png'
    }
  ],
  asar: true,
  npmRebuild: false,
  win: {
    icon: 'build/icon.ico',
    target: [{ target: 'nsis', arch: ['x64'] }]
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    installerIcon: 'build/icon.ico',
    uninstallerIcon: 'build/icon.ico',
    installerHeaderIcon: 'build/icon.ico'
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
