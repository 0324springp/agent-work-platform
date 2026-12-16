import { AGENT_MANIFESTS } from '@awp/registry'

/**
 * P2-6：首次运行隐私告知的正文数据。
 *
 * 文案规则（开发计划 §5.3 的告知义务）：
 * - 只描述当前行为，不写承诺式 / 法律式表述；
 * - 读取路径清单从 AGENT_MANIFESTS 的 discover 配置生成 ——
 *   改 manifest 就会同步改告知，不会出现「文档说一套、代码做一套」；
 * - 联网事实以代码为准：唯一的对外请求是自动更新检查（正式版才有，可在设置里关）。
 */

/** 从 manifest 的 discover globs 提取用户能看懂的目录（%VAR% 与 ~ 保留原样） */
export function archiveSourceDirs(): Array<{ agentId: string; label: string }> {
  const out: Array<{ agentId: string; label: string }> = []
  for (const manifest of AGENT_MANIFESTS) {
    const globs = manifest.discover
      .filter((source) => source.parser)
      .flatMap((source) => source.globs)
    if (globs.length === 0) continue
    // 取每条 glob 的第一个目录段（通配符之前），去重后展示
    const dirs = [...new Set(globs.map((glob) => glob.split('/')[0]))]
    out.push({ agentId: manifest.id, label: dirs.join('、') })
  }
  return out
}

/** 告知页的三段固定文案（渲染层直接引用，PRIVACY.md 与这里保持同一口径） */
export const PRIVACY_FACTS = {
  what: '为了把历史会话聚进一个工作台，本应用会读取上述目录里的会话记录文件，解析后存进本机自己的数据库（%APPDATA%\\AgentWorkPlatform\\data\\）。它不修改、不移动、不删除这些源文件。',
  stays: '解析结果只存在你这台电脑的硬盘上。没有服务端、没有账号、没有遥测、没有崩溃上报；除了下面说的更新检查，本应用不主动发起任何网络请求。',
  network: '唯一的对外网络请求：正式版本的自动更新检查（启动约 15 秒后向更新源发一次普通 HTTPS GET，只取版本清单，不带任何本机数据）。可以在 设置 → 自动更新 里关掉；开发版和预发布版不做这件事。',
  thirdParty: '工作台会启动第三方 Agent 进程。这些工具自己可能联网、上传数据——那是它们的行为，本应用不代理也不拦截，请自行查看各工具的隐私说明。',
  offBehavior: '选择「关闭」后：应用不再读取任何第三方会话文件，已导入的归档会话与搜索索引会被清空；历史页只显示本应用自己创建的会话。工作区、终端、diff 审阅、Agent 拉起等其余功能全部正常。之后可以随时在 设置 → 隐私 里重新开启。',
  onBehavior: '选择「开启」后：应用按上面的清单读取会话文件并存进本机数据库，供历史回放与全文搜索使用。随时可以在 设置 → 隐私 里关闭，关闭即清空已导入的数据。'
}
