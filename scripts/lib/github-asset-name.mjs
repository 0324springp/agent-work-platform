/**
 * GitHub Release 资产名的服务端规范化规则（平台侧 sanitize_file_name）。
 *
 * 为什么需要它：GitHub 在保存 Release 资产时会对文件名做规范化，
 * 上传后拿到的资产名可能与本地文件名不一样。electron-updater 的 generic provider
 * 直接拿 latest.yml 里的 path / files[].url 拼下载地址，
 * 只要「线上资产名」和「latest.yml 里写的名字」差一个字，自动更新就会 404。
 *
 * 0.2.0 就踩过这个坑：本地文件 "AgentWorkPlatform Setup 0.2.0.exe" 上传后变成
 * "AgentWorkPlatform.Setup.0.2.0.exe"，而打包生成的 latest.yml 里写的还是带空格的名字，
 * 自动更新下载因此 404（发布后人工重传了 latest.yml 才恢复）。
 *
 * 依据（改这条规则前先看这里，不要凭印象扩）：
 *   1. https://github.com/cli/cli/issues/7024#issuecomment-1473622969
 *      GitHub CLI 维护者 mislav 转述平台侧 sanitize_file_name 的行为：
 *        - 把 Unicode 字形转写成拉丁字母；
 *        - 以 "." 开头的文件名加前缀 "default."；
 *        - 把 /[^a-z0-9\-_+@]+/i 的字符替换成 "."；
 *        - 连续的 "." 合并成一个，并去掉首尾的 "."。
 *   2. https://github.com/cli/cli/issues/10585
 *      GitHub 员工 williamartin（2025-03-17）确认服务端会替换文件名里的空白字符，
 *      该 issue 以 "not planned" 关闭，原话是 "this is how the platform works"。
 *   3. 本仓库实测（v0.2.0，release workflow run 49456964686，
 *      用 `gh release view v0.2.0 --json assets` 核对）：
 *        "AgentWorkPlatform Setup 0.2.0.exe"        → 线上 "AgentWorkPlatform.Setup.0.2.0.exe"
 *        "AgentWorkPlatform Setup 0.2.0.exe.sha256" → 线上 "AgentWorkPlatform.Setup.0.2.0.exe.sha256"
 *      与下面按第 1 条算出来的结果逐字一致。
 *   4. https://github.com/electron/forge/issues/3485（Electron 维护者）：
 *      GitHub 不允许文件名里出现连续的 "."；Forge 曾因此把同一个名字改了两遍。
 *
 * 平台规则里的「Unicode 转写」没有在这里镜像：转写结果依赖平台侧的音译表，
 * 本实现预测不了。遇到非 ASCII 文件名一律标记为「推不出来」，由调用方按失败处理。
 */

/** 平台白名单之外的整段字符（"." 本身也不在白名单里，会被换成 "."，等价于保留） */
const DISALLOWED_RUN = /[^0-9A-Za-z\-_+@]+/g

/**
 * 推算一个文件名上传后会被平台存成什么名字。
 *
 * @param {string} name 本地文件名
 * @returns {{ name: string|null, transliterated: boolean, notes: string[] }}
 *   name 为 null 表示推不出来（文件名含非 ASCII 字符，平台会转写，本实现不镜像）；
 *   notes 是给维护者看的原因说明。
 */
export function resolveGithubAssetName(name) {
  if (typeof name !== 'string' || name.length === 0) {
    return { name: null, transliterated: false, notes: ['资产名为空'] }
  }
  if (/[^\x00-\x7F]/.test(name)) {
    return {
      name: null,
      transliterated: true,
      notes: [
        '平台会把非 ASCII 字符转写成拉丁字母，本实现不镜像平台侧的音译表，推不出最终资产名'
      ]
    }
  }

  let out = name
  // 平台的第 2 步：以 "." 开头的文件名加前缀 "default."
  if (out.startsWith('.')) out = 'default.' + out
  // 平台的第 3 步：把白名单之外的整段字符替换成单个 "."。
  // "." 本身不在白名单里，所以连续的 "." 属于同一段非法字符，这一步同时完成了平台的第 4 步（合并连续 "."）。
  out = out.replace(DISALLOWED_RUN, '.')
  // 平台的第 5 步：去掉首尾的 "."
  out = out.replace(/^\.+/, '').replace(/\.+$/, '')

  const notes = []
  if (out.length === 0) notes.push('按平台规则规范化之后资产名为空')
  return { name: out, transliterated: false, notes }
}

/**
 * 文件名是否「原样安全」——即上传后平台不会改写它。
 *
 * 判据直接来自规则本身：规范化结果与原名逐字相同。
 * 目前项目里的资产名（安装包 / .blockmap / .sha256 / latest.yml / SHA256SUMS）都满足这条。
 */
export function isGithubSafeAssetName(name) {
  const resolved = resolveGithubAssetName(name)
  return !resolved.transliterated && resolved.name === name
}

/**
 * 列出「这个文件名会被平台改成什么」的说明，用于报错信息。
 */
export function describeGithubAssetName(name) {
  const resolved = resolveGithubAssetName(name)
  if (resolved.transliterated || resolved.name === null) {
    return `${name} → （无法推算：${resolved.notes.join('；')}）`
  }
  if (resolved.name === name) return `${name} → ${name}（原样保留）`
  return `${name} → ${resolved.name}（平台会改名）`
}