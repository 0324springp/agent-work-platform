/**
 * Agent 安装指引的数据层。
 *
 * 内容以**各 Agent 的官方文档为准**，由人工核对后写进这里；
 * 核对不到的只给官方链接并把 verified 标成 false（界面必须显示「未验证」）。
 *
 * 硬约束：本应用**不自动下载、不自动执行任何第三方软件**。
 * 这里存的都是给人看的文本 —— 链接与命令由用户自己打开、自己复制。
 *
 * 维护方式见 packages/registry/README.md「新增一个 Agent 要改哪里」。
 */
import type {
  AgentInstallCommand,
  AgentInstallGuide,
  AgentRuntime,
  InstallMethod
} from '@awp/core'

/**
 * 安装指引数据（Agent id → 指引）。
 *
 * 新增一个 Agent 时：在这里补一条，并保证 packages/registry/agents/ 下的
 * manifest 也已经登记（registry 有测试会检查两边对齐）。
 */
/** 人工核对日期：安装命令与链接最后一次对着官方文档核对的时间 */
const VERIFIED_AT = '2026-12-16'

export const INSTALL_GUIDES: Record<string, AgentInstallGuide> = {
  'claude-code': {
    agentId: 'claude-code',
    officialUrl: 'https://code.claude.com/docs/en/setup',
    officialUrlLabel: 'Claude Code 官方安装文档',
    method: 'installer',
    commands: [
      {
        label: 'Windows PowerShell 原生安装（官方推荐）',
        command: 'irm https://claude.ai/install.ps1 | iex'
      },
      {
        label: 'Windows CMD 原生安装',
        command:
          'curl -fsSL https://claude.ai/install.cmd -o install.cmd && install.cmd && del install.cmd'
      },
      {
        label: 'WinGet 安装',
        command: 'winget install Anthropic.ClaudeCode'
      },
      {
        label: 'npm 全局安装（需要 Node.js 18 以上）',
        command: 'npm install -g @anthropic-ai/claude-code'
      }
    ],
    npmPackage: '@anthropic-ai/claude-code',
    verified: true,
    verifiedAt: VERIFIED_AT,
    evidence:
      'https://code.claude.com/docs/en/setup（原文含 irm https://claude.ai/install.ps1 | iex、winget install Anthropic.ClaudeCode）；npm 命令见 https://raw.githubusercontent.com/anthropics/claude-code/main/README.md',
    notes:
      '官方安装脚本会从网络下载二进制，请自己确认上面的地址再执行。官方页写明：' +
      'Windows 10 1809 及以上、不需要管理员权限；npm 方式需要 Node.js 18 以上；' +
      'WinGet 装完不会自动更新，要用 winget upgrade Anthropic.ClaudeCode。'
  },

  codex: {
    agentId: 'codex',
    officialUrl: 'https://github.com/openai/codex',
    officialUrlLabel: 'Codex CLI 官方仓库（含安装说明）',
    method: 'installer',
    commands: [
      {
        label: 'Windows 官方一键安装脚本',
        command:
          'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"'
      },
      {
        label: 'npm 全局安装',
        command: 'npm install -g @openai/codex'
      }
    ],
    npmPackage: '@openai/codex',
    verified: true,
    verifiedAt: VERIFIED_AT,
    evidence:
      'https://raw.githubusercontent.com/openai/codex/main/README.md（Windows 一键安装脚本与 npm 全局安装两行原文）',
    notes:
      '官方脚本会下载独立安装器（默认从 releases.openai.com 下载，失败时回退 GitHub Releases）。' +
      '官方文档站 developers.openai.com/codex/cli/ 本次未能打开核对，这里以官方仓库 README 为准。'
  },

  gemini: {
    agentId: 'gemini',
    officialUrl: 'https://geminicli.com/docs/get-started/installation/',
    officialUrlLabel: 'Gemini CLI 官方安装文档',
    method: 'npm',
    commands: [
      {
        label: 'npm 全局安装（需要 Node.js 20 以上）',
        command: 'npm install -g @google/gemini-cli'
      }
    ],
    npmPackage: '@google/gemini-cli',
    verified: true,
    verifiedAt: VERIFIED_AT,
    evidence:
      'https://geminicli.com/docs/get-started/installation/（正文：npm install -g @google/gemini-cli）',
    notes: '官方安装页要求 Node.js 20.0.0 以上；官方列出的系统环境是 Windows 11 24H2 以上。'
  },

  copilot: {
    agentId: 'copilot',
    officialUrl: 'https://github.com/github/copilot-cli',
    officialUrlLabel: 'Copilot CLI 官方仓库（含安装说明）',
    method: 'installer',
    commands: [
      {
        label: 'WinGet 安装（Windows）',
        command: 'winget install GitHub.Copilot'
      },
      {
        label: 'npm 全局安装',
        command: 'npm install -g @github/copilot'
      }
    ],
    npmPackage: '@github/copilot',
    verified: true,
    verifiedAt: VERIFIED_AT,
    evidence:
      'https://raw.githubusercontent.com/github/copilot-cli/main/README.md（winget install GitHub.Copilot / npm install -g @github/copilot）',
    notes:
      '官方文档站对应页面是前端渲染的，安装段落没有取到原文，' +
      '这里以官方仓库 README 为准（macOS / Linux 用户请看官方页里的安装脚本）。'
  },

  opencode: {
    agentId: 'opencode',
    officialUrl: 'https://opencode.ai/docs/',
    officialUrlLabel: 'OpenCode 官方文档',
    method: 'npm',
    commands: [
      {
        label: 'npm 全局安装',
        command: 'npm install -g @opencode/cli'
      },
      {
        label: 'Windows 官方独立二进制（x64，解压后可用）',
        command:
          'https://opencode.ai/update/api/latest/cli/opencode/opencode-windows-x64.zip'
      }
    ],
    npmPackage: '@opencode/cli',
    verified: true,
    verifiedAt: VERIFIED_AT,
    evidence:
      'https://opencode.ai/docs/index.md（npm install -g @opencode/cli、Windows package managers are not supported.、Windows x64 zip 下载项）',
    notes:
      '官方文档明确写了 Windows 不支持 winget / scoop 等包管理器，只能用独立 zip 二进制' +
      '（另有 arm64 与 x64 baseline 版本，baseline 适用于不支持 AVX2 的 CPU）。'
  },

  pi: {
    agentId: 'pi',
    officialUrl: 'https://pi.dev/',
    officialUrlLabel: 'Pi 官方站（含安装脚本）',
    method: 'installer',
    commands: [
      {
        label: 'Windows 官方安装脚本',
        command: 'powershell -c "irm https://pi.dev/install.ps1 | iex"'
      },
      {
        label: 'npm 全局安装（官方要求 --ignore-scripts）',
        command: 'npm install -g --ignore-scripts @earendil-works/pi-coding-agent'
      }
    ],
    npmPackage: '@earendil-works/pi-coding-agent',
    verified: true,
    verifiedAt: VERIFIED_AT,
    evidence:
      'https://raw.githubusercontent.com/badlogic/pi-mono/main/README.md（Windows powershell -c "irm https://pi.dev/install.ps1 | iex" 与 npm --ignore-scripts 安装）',
    notes:
      '官方 README 要求 Node.js 22.19 以上（这几个 Agent 里要求最高），安装脚本可自动安装 Node。' +
      '官方文档写明默认会话存储目录是 ~/.pi/agent。'
  },

  workbuddy: {
    agentId: 'workbuddy',
    officialUrl: 'https://www.workbuddy.cn/download',
    officialUrlLabel: 'WorkBuddy 官方下载页',
    method: 'download',
    commands: [
      {
        label: '打开官方下载页（Windows / macOS / Linux 安装包）',
        command: 'https://www.workbuddy.cn/download'
      }
    ],
    verified: true,
    verifiedAt: VERIFIED_AT,
    evidence:
      'https://www.workbuddy.cn/ 的 Download 入口指向 /download（腾讯官方站；页面为前端渲染，安装包直链由页面动态下发）',
    notes:
      '腾讯官方产品。官网是前端渲染的单页应用，安装包直链由页面动态下发，' +
      '所以这里只给官方下载页、不硬编直链。备用官方入口：https://cloud.tencent.com/product/workbuddy'
  },

  qoder: {
    agentId: 'qoder',
    officialUrl: 'https://qoder.com/download',
    officialUrlLabel: 'Qoder 官方下载页',
    method: 'download',
    commands: [
      {
        label: 'Windows x64 安装包（用户级安装，不需要管理员权限）',
        command:
          'https://download.qoder.com/qoder-work/releases/latest/QoderWork-Setup-User-x64.exe'
      },
      {
        label: 'Windows x64 安装包（系统级安装）',
        command:
          'https://download.qoder.com/qoder-work/releases/latest/QoderWork-Setup-x64.exe'
      }
    ],
    verified: true,
    verifiedAt: VERIFIED_AT,
    evidence:
      'https://qoder.com/download（页面内 Windows X64 (User) / (System) 两个下载项）',
    notes:
      '官网下载页标明系统要求 Windows 10 以上 / macOS 12 以上。' +
      '安装包文件名是 QoderWork-Setup-*.exe（新版 Qoder 的分发名）。'
  },

  dsh: {
    agentId: 'dsh',
    officialUrl: 'https://www.deepseek.com/harness/',
    officialUrlLabel: 'DeepSeek Harness 官方页',
    method: 'download',
    commands: [
      {
        label: 'Windows 64 位桌面端安装包',
        command: 'https://download.deepseek.com/desktop/dsh-latest-windows-x64.exe'
      }
    ],
    verified: true,
    verifiedAt: VERIFIED_AT,
    evidence:
      'https://www.deepseek.com/harness/ 的下载区（Windows 64 位 → dsh-latest-windows-x64.exe；页面为前端渲染）',
    notes: '官方另给了一个综合下载页：https://chat.deepseek.com/downloads'
  },

  zcode: {
    agentId: 'zcode',
    officialUrl: 'https://zcode.z.ai/',
    officialUrlLabel: 'ZCode 官方站（智谱 Z.ai）',
    method: 'download',
    commands: [
      {
        label: 'Windows x64 安装包（官网当前版本 4.2.1）',
        command:
          'https://cdn-zcode.z.ai/zcode/electron/releases/4.2.1/windows-x64/ZCode-4.2.1-win-x64.exe'
      }
    ],
    verified: true,
    verifiedAt: VERIFIED_AT,
    evidence:
      'https://zcode.z.ai/ 内嵌版本清单（4.2.1 windows-x64 → ZCode-4.2.1-win-x64.exe）',
    notes:
      '官方下载直链带具体版本号（本次核对时官网是 4.2.1），官网没有 latest 别名；' +
      '版本更新后请回官网取最新包：https://zcode.z.ai/'
  },

  'antigravity-cli': {
    agentId: 'antigravity-cli',
    officialUrl: 'https://antigravity.google/docs/cli/tutorial',
    officialUrlLabel: 'Antigravity CLI 官方入门文档（含安装命令）',
    method: 'installer',
    commands: [
      {
        label: 'Windows PowerShell 官方安装脚本（安装 agy）',
        command: 'irm https://antigravity.google/cli/install.ps1 | iex'
      }
    ],
    verified: true,
    verifiedAt: '2026-12-21',
    evidence:
      'https://antigravity.google/docs/cli/tutorial（Setup 段 Windows PowerShell：irm https://antigravity.google/cli/install.ps1 | iex）；下载入口 https://antigravity.google/download/',
    notes:
      '官方文档写明 Windows 默认安装到 %LOCALAPPDATA%\\agy\\bin\\agy.exe，安装后在新终端运行 agy --version 验证。'
  },

  'kimi-code-cli': {
    agentId: 'kimi-code-cli',
    officialUrl: 'https://github.com/MoonshotAI/kimi-code/tree/main/apps/kimi-code#readme',
    officialUrlLabel: 'Kimi Code CLI 官方仓库（MoonshotAI/kimi-code）',
    method: 'npm',
    npmPackage: '@moonshot-ai/kimi-code',
    commands: [
      {
        label: 'npm 全局安装',
        command: 'npm install -g @moonshot-ai/kimi-code'
      }
    ],
    verified: true,
    verifiedAt: '2026-12-25',
    evidence:
      'https://github.com/MoonshotAI/kimi-code/tree/main/apps/kimi-code#readme（取自本机 @moonshot-ai/kimi-code@2.10.2 的 package.json homepage 与 bin.kimi -> dist/main.mjs）',
    notes: '安装后在新终端运行 kimi --version 验证；默认配置与会话目录在 %USERPROFILE%\\.kimi-code。'
  },

  'kimi-code-gui': {
    agentId: 'kimi-code-gui',
    officialUrl: 'https://www.kimi.com',
    officialUrlLabel: 'Kimi 官网（桌面端下载入口）',
    method: 'download',
    commands: [
      {
        label: '打开 Kimi 官网下载桌面端',
        command: 'https://www.kimi.com'
      }
    ],
    verified: false,
    notes:
      '本次核对未直接抓取桌面端官方下载页全文，只给官方域名入口、未声称已验证。本机实测桌面端注册表卸载项为 Kimi Code 1.8.1，安装目录不在固定 Program Files 路径，由注册表 DisplayIcon / UninstallString 或开始菜单快捷方式定位到 Kimi Code.exe；数据目录位于 %USERPROFILE%\\.kimi-code 与 %APPDATA%\\kimi-code-app。'
  },

  'antigravity-gui': {
    agentId: 'antigravity-gui',
    officialUrl: 'https://antigravity.google/download/',
    officialUrlLabel: 'Google Antigravity 官方下载页',
    method: 'download',
    commands: [
      {
        label: '打开官方下载页（Windows / macOS / Linux 安装包）',
        command: 'https://antigravity.google/download/'
      }
    ],
    verified: true,
    verifiedAt: '2026-12-21',
    evidence:
      'https://antigravity.google/download/（页面标题：Download Google Antigravity for macOS, Windows, Linux & IDE）',
    notes: '官方下载页按平台下发安装包，这里只给官方页，不硬编带版本号的直链。'
  },

  'minimax-code-gui': {
    agentId: 'minimax-code-gui',
    officialUrl: 'https://agent.minimax.io/docs/code/get-started/download',
    officialUrlLabel: 'MiniMax Code 官方下载与安装文档（桌面端与 CLI 共用）',
    method: 'download',
    commands: [
      {
        label: '打开官方下载页（国内版）',
        command: 'https://code.minimax.cn/about'
      },
      {
        label: '打开官方下载页（海外版）',
        command: 'https://code.minimax.io/about'
      }
    ],
    verified: true,
    verifiedAt: '2026-12-21',
    evidence:
      'https://agent.minimax.io/docs/code/get-started/download.md（Download 段 China site / Global site → https://code.minimax.cn/about、https://code.minimax.io/about；Windows 10 及以上）',
    notes:
      '桌面端与 CLI 共用同一官方下载入口；本机实测桌面端注册表卸载项为 MiniMax Code 3.1.23，安装目录由注册表项定位（不在固定 Program Files 路径）。本条目同时归档 MiniMax Code 桌面端与 CLI 共用的会话日志（~/.minimax/v2/sessions 下的 messages.jsonl）与桌面端会话库。'
  },

  'chatgpt-gui': {
    agentId: 'chatgpt-gui',
    officialUrl: 'https://chatgpt.com/download/',
    officialUrlLabel: 'ChatGPT 官方下载页（桌面端）',
    method: 'download',
    commands: [
      {
        label: '打开 ChatGPT 官方下载页（桌面端 / 移动端）',
        command: 'https://chatgpt.com/download/'
      }
    ],
    verified: false,
    notes:
      '本次核对时该官方下载页无法打开，只给官方域名入口、未声称已验证。本机实测桌面端为 Microsoft Store 包 OpenAI.Codex（Appx 显示名 ChatGPT，包家族名 OpenAI.Codex_2p2nqsd0c76g0，真实可执行文件在受保护包目录 app/ChatGPT.exe，运行进程名 ChatGPT，主窗口标题 ChatGPT）；%LOCALAPPDATA%/Microsoft/WindowsApps/chatgpt-desktop.exe 只是应用执行别名（0 字节 reparse point），不是可执行文件，应用按包形态解析真实 exe 启动。普通 ChatGPT 网页聊天在云端，不读取浏览器 profile。本条目同时归档 ~/.codex 下的桌面端会话库与压缩的 Codex rollout（.jsonl.zst）。'
  }
}


export function getInstallGuide(agentId: string): AgentInstallGuide | null {
  return INSTALL_GUIDES[agentId] ?? null
}

export function listInstallGuides(): AgentInstallGuide[] {
  return Object.values(INSTALL_GUIDES)
}

/** 某个 Agent 的安装指引视图（界面直接渲染这个） */
export interface InstallGuideView {
  agentId: string
  agentName: string
  kind: 'cli' | 'gui' | 'extension'
  /** 官方安装 / 下载说明页 */
  officialUrl: string | null
  officialUrlLabel: string | null
  /** 安装方式 */
  method: InstallMethod
  /** 可复制的安装命令 */
  commands: AgentInstallCommand[]
  /** 是否已按官方文档核对过 */
  verified: boolean
  /** 核对日期 */
  verifiedAt: string | null
  /** 备注 */
  notes: string | null
  /** 是否至少有一件可做的事（有链接或有命令） */
  actionable: boolean
}

/** 把运行期对象转成安装指引视图；没有指引数据时返回 null */
export function toInstallGuideView(agent: AgentRuntime): InstallGuideView | null {
  const guide = getInstallGuide(agent.id)
  if (!guide) return null
  return {
    agentId: agent.id,
    agentName: agent.name,
    kind: agent.kind,
    officialUrl: guide.officialUrl,
    officialUrlLabel: guide.officialUrlLabel ?? null,
    method: guide.method,
    commands: guide.commands,
    verified: guide.verified,
    verifiedAt: guide.verifiedAt ?? null,
    notes: guide.notes ?? null,
    actionable: Boolean(guide.officialUrl) || guide.commands.length > 0
  }
}

/**
 * 列出「还没装」的 Agent 该怎么做。
 *
 * 只包含未安装的（available === false）；已经装好的不需要指引。
 * 排序：先给核对过的（用户可以直接抄命令），再按 CLI → 桌面应用 → 插件，
 * 最后按名字，保证界面顺序稳定可预期。
 */
export function buildInstallGuideViews(agents: AgentRuntime[]): InstallGuideView[] {
  const kindRank: Record<InstallGuideView['kind'], number> = { cli: 0, gui: 1, extension: 2 }
  return agents
    .filter((agent) => !agent.available)
    .map((agent) => toInstallGuideView(agent))
    .filter((view): view is InstallGuideView => view !== null)
    .sort((a, b) => {
      if (a.verified !== b.verified) return a.verified ? -1 : 1
      if (a.kind !== b.kind) return kindRank[a.kind] - kindRank[b.kind]
      return a.agentName.localeCompare(b.agentName, 'zh-Hans-CN')
    })
}

/** 取第一条可复制的命令（没有就返回 null） */
export function primaryInstallCommand(view: InstallGuideView): AgentInstallCommand | null {
  return view.commands[0] ?? null
}
