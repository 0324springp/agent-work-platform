/**
 * 发布资产的「清单」与「一致性比对」。
 *
 * 发布一次会带上去 5 个资产，它们之间必须互相自洽：
 *
 *   AgentWorkPlatform-0.2.0-Setup.exe            安装包
 *   AgentWorkPlatform-0.2.0-Setup.exe.blockmap   NSIS 差分更新用的 blockmap
 *   AgentWorkPlatform-0.2.0-Setup.exe.sha256    单文件校验（内容里的文件名 = 安装包资产名）
 *   latest.yml                                   自动更新清单（path / files[].url = 安装包资产名）
 *   SHA256SUMS                                   合并校验表（只列真正会发布的资产）
 *
 * 自洽要求（release workflow 里的门禁就查这几条）：
 *   1. 每个资产上传后的真实名字 = 本地文件名的 GitHub 规范化结果（脚本按平台规则算，不靠人记）；
 *   2. latest.yml 的 path、files[].url 与安装包资产名逐字相同；
 *   3. .sha256 内容里的文件名与安装包资产名逐字相同（不是 .sha256 自己的名字）；
 *   4. SHA256SUMS 只列真正会发布的资产，且每个文件名都能在资产清单里找到；
 *   5. latest.yml / SHA256SUMS 里提到的每个文件，都必须出现在 Release 资产清单里。
 */
import { resolveGithubAssetName } from './github-asset-name.mjs'

export const LATEST_YML_NAME = 'latest.yml'
export const CHECKSUMS_NAME = 'SHA256SUMS'

/**
 * 会作为 Release 资产发布的文件（顺序 = 上传顺序）。
 *
 * @param {string} installerName 安装包文件名
 */
export function publishedAssetNames(installerName) {
  return [
    installerName,
    `${installerName}.blockmap`,
    `${installerName}.sha256`,
    LATEST_YML_NAME,
    CHECKSUMS_NAME
  ]
}

/** SHA256SUMS 应包含的文件（合并校验表不列自己） */
export function checksummedAssetNames(installerName) {
  return publishedAssetNames(installerName).filter((name) => name !== CHECKSUMS_NAME)
}

/**
 * 解析 latest.yml 里用到的字段（只取校验需要的部分，不引 YAML 依赖）。
 */
export function parseLatestYml(text) {
  const unquote = (value) => value.replace(/^['"]|['"]$/g, '')
  const version = text.match(/^version:\s*(.+)$/m)?.[1]?.trim()
  const path = text.match(/^path:\s*(.+)$/m)?.[1]?.trim()
  const urls = []
  const re = /^\s*-\s*url:\s*(.+)$/gm
  let matched
  while ((matched = re.exec(text)) !== null) urls.push(unquote(matched[1].trim()))
  return {
    version: version ? unquote(version) : null,
    path: path ? unquote(path) : null,
    urls
  }
}

/** 解析 sha256sum 格式的一行：<hash>  <文件名> */
export function parseChecksumLine(line) {
  const matched = line.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/)
  if (!matched) return null
  return { hash: matched[1], name: matched[2].trim() }
}

/** 解析单文件 .sha256（取第一条非空行） */
export function parseSingleChecksum(text) {
  const line = text.split(/\r?\n/).find((item) => item.trim().length > 0) ?? ''
  return parseChecksumLine(line)
}

/** 解析 SHA256SUMS（逐行） */
export function parseChecksums(text) {
  const entries = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const parsed = parseChecksumLine(line)
    if (parsed) entries.push(parsed)
  }
  return entries
}

/**
 * 本地（上传前）一致性检查。
 *
 * 全部是纯函数：输入是产物目录里的文件内容与文件名列表，输出是逐条检查结果。
 *
 * @param {object} input
 * @param {string} input.installerName 安装包文件名
 * @param {string[]} input.existingFiles 产物目录里实际存在的文件名
 * @param {string|null} input.latestYmlText latest.yml 原文（缺失为 null）
 * @param {string|null} input.sha256Text 安装包 .sha256 原文（缺失为 null）
 * @param {string|null} input.sha256SumsText SHA256SUMS 原文（缺失为 null）
 */
export function checkLocalAssetConsistency(input) {
  const checks = []
  const add = (name, ok, detail) => {
    checks.push({ name, status: ok ? 'PASS' : 'FAIL', detail })
    return ok
  }

  const installerName = input.installerName
  const expectedNames = publishedAssetNames(installerName)

  // 1) 每个待发布文件：本地名 → GitHub 存储名
  const assetNames = []
  for (const localName of expectedNames) {
    const resolved = resolveGithubAssetName(localName)
    if (resolved.transliterated || resolved.name === null) {
      add(`资产名安全 · ${localName}`, false, resolved.notes.join('；'))
      assetNames.push({ localName, assetName: null })
      continue
    }
    const safe = resolved.name === localName
    add(
      `资产名安全 · ${localName}`,
      safe,
      safe
        ? '上传后原样保留'
        : `平台会把它改成「${resolved.name}」，与 latest.yml 里的名字对不上；请把 electron-builder 的 artifactName 改成不含空格等字符的名字`
    )
    assetNames.push({ localName, assetName: resolved.name })
  }

  const installerAssetName = assetNames[0]?.assetName ?? null
  const blockmapAssetName = assetNames[1]?.assetName ?? null
  const sha256AssetName = assetNames[2]?.assetName ?? null

  // 2) 文件是否都在产物目录里
  for (const localName of expectedNames) {
    const present = input.existingFiles.includes(localName)
    add(
      `产物存在 · ${localName}`,
      present,
      present ? '文件在产物目录里' : '产物目录里找不到这个文件'
    )
  }

  // 3) latest.yml 的 path / files[].url
  if (input.latestYmlText == null) {
    add('latest.yml path', false, '缺少 latest.yml')
  } else {
    const yml = parseLatestYml(input.latestYmlText)
    add(
      'latest.yml path',
      yml.path !== null && yml.path === installerAssetName,
      `latest.yml 写的是 ${yml.path ?? '（缺失）'}，安装包资产名是 ${installerAssetName ?? '（推不出来）'}`
    )
    const urls = yml.urls
    const badUrl = urls.find((url) => url !== installerAssetName)
    add(
      'latest.yml files[].url',
      urls.length > 0 && badUrl === undefined,
      urls.length === 0
        ? 'latest.yml 里没有 files[].url'
        : badUrl !== undefined
          ? `files[].url 里有 ${badUrl}，与安装包资产名 ${installerAssetName ?? '（推不出来）'} 不一致`
          : `${urls.length} 项，全部等于 ${installerAssetName}`
    )
  }

  // 4) .sha256 内容里的文件名 = 它所校验的 exe 的资产名
  if (input.sha256Text == null) {
    add('安装包 .sha256 文件名', false, '缺少安装包的 .sha256 校验文件')
  } else {
    const parsed = parseSingleChecksum(input.sha256Text)
    if (!parsed) {
      add('安装包 .sha256 文件名', false, '校验文件格式无法解析')
    } else {
      add(
        '安装包 .sha256 文件名',
        parsed.name === installerAssetName,
        `校验文件里写的是 ${parsed.name}，应当是安装包资产名 ${installerAssetName ?? '（推不出来）'}`
      )
    }
  }

  // 5) SHA256SUMS：只列真正会发布的资产，且每个名字都能在资产清单里找到
  if (input.sha256SumsText == null) {
    add('SHA256SUMS 条目', false, '缺少 SHA256SUMS')
  } else {
    const entries = parseChecksums(input.sha256SumsText)
    const listed = entries.map((entry) => entry.name)
    const expectedListed = checksummedAssetNames(installerName)
    const extra = listed.filter((name) => !expectedListed.includes(name))
    const missing = expectedListed.filter((name) => !listed.includes(name))
    add(
      'SHA256SUMS 条目',
      extra.length === 0 && missing.length === 0,
      extra.length > 0 || missing.length > 0
        ? [
            extra.length > 0 ? `多列了不发布的文件：${extra.join('、')}` : '',
            missing.length > 0 ? `漏列了：${missing.join('、')}` : ''
          ]
            .filter(Boolean)
            .join('；')
        : `${listed.length} 项，全部是本次会发布的资产`
    )
    // SHA256SUMS 里的名字必须是「上传后的真实资产名」
    const renamed = listed.filter((name) => {
      const resolved = resolveGithubAssetName(name)
      return resolved.name !== name
    })
    add(
      'SHA256SUMS 文件名与资产名一致',
      renamed.length === 0,
      renamed.length === 0
        ? '逐字一致'
        : `这些名字上传后会被平台改名：${renamed.join('、')}`
    )
  }

  // 6) 资产清单自身自洽：blockmap / .sha256 的名字都由安装包名派生
  const expectedBlockmap = `${installerAssetName}.blockmap`
  const expectedSha256 = `${installerAssetName}.sha256`
  add(
    '资产清单自洽',
    blockmapAssetName === expectedBlockmap && sha256AssetName === expectedSha256,
    blockmapAssetName === expectedBlockmap && sha256AssetName === expectedSha256
      ? `blockmap 与 .sha256 的名字都由安装包名派生`
      : `期望 blockmap=${expectedBlockmap}、.sha256=${expectedSha256}，实际 blockmap=${blockmapAssetName}、.sha256=${sha256AssetName}`
  )

  return { checks, problems: checks.filter((check) => check.status === 'FAIL') }
}

/**
 * 线上（上传后）一致性检查：真实资产名 vs 期望资产名。
 *
 * @param {object} input
 * @param {string[]} input.expectedAssetNames 期望出现在 Release 里的资产名
 * @param {string[]} input.remoteAssetNames 线上真实资产名
 */
export function checkRemoteAssetConsistency(input) {
  const checks = []
  const add = (name, ok, detail) => {
    checks.push({ name, status: ok ? 'PASS' : 'FAIL', detail })
  }

  const expected = input.expectedAssetNames
  const remote = input.remoteAssetNames

  for (const name of expected) {
    add(
      `线上资产 · ${name}`,
      remote.includes(name),
      remote.includes(name) ? '与期望逐字一致' : '线上没有这个资产，或名字不是逐字相同'
    )
  }

  const extra = remote.filter((name) => !expected.includes(name))
  add(
    '线上多余资产',
    extra.length === 0,
    extra.length === 0 ? '没有多余资产' : `线上多了：${extra.join('、')}`
  )

  return { checks, problems: checks.filter((check) => check.status === 'FAIL') }
}
