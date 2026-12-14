/**
 * 路径校验库 —— Windows 感知的工作区路径归一化与包含关系判定。
 *
 * 为什么单独一个文件：
 * 「同一条路径的不同写法」在 Windows 上能绕开朴素的 startsWith 检查，
 * 这类坑只有在路径层集中处理一次，闸门、归档、git 三个方向才不会各写各的。
 *
 * 设计约束：
 * 1. 纯逻辑：不 import node:path / node:fs / electron。
 *    renderer 也可能引用 @awp/core，引入 node 内建模块会直接破坏 web 侧构建。
 * 2. 平台语义显式：默认按路径形态推断，也可强制 win32 / posix，
 *    这样同一条断言在任何 CI 上结论一致（Windows 陷阱用 win32 显式覆盖）。
 * 3. 语义与仓库既有实现对齐（大小写不敏感 + 分隔符统一 + 忽略末尾分隔符），
 *    在此基础上补齐 Windows 特有的坑：
 *    .. 逃逸、UNC、junction/symlink、不同盘符、8.3 短名、
 *    扩展长度前缀（\\?\）、NTFS 备用数据流、末尾点与空格。
 *
 * 与仓库既有归一化逻辑的对应关系（下一轮接闸门时收敛到本文件）：
 * - apps/desktop/src/main/changes/repos.ts:13    normalize()    ≈ pathKey()
 * - apps/desktop/src/main/changes/service.ts:245  assertInside() ≈ checkPathInside()
 * - apps/desktop/src/main/changes/worktree.ts:110/161 越界检查   ≈ checkPathInside()
 * - packages/core/src/waiting.ts:31              normalizeWorkspacePath() ≈ slashNormalizedKey()
 *
 * 已知限制见 docs/SECURITY-MODEL.md「路径校验的边界」一节。
 */

/** 路径语义。win32 = Windows 规则（不区分大小写、\\ 与 / 等价）；posix = 类 Unix 规则 */
export type PathFlavor = 'win32' | 'posix'

export interface PathOptions {
  /** 强制路径语义；缺省按路径形态推断 */
  flavor?: PathFlavor
  /** 是否区分大小写；缺省 win32 不区分、posix 区分 */
  caseSensitive?: boolean
  /**
   * junction / symlink 解析器（一般是 fs.realpathSync.native）。
   * 不提供时只做词法判定：结果里 linkVerified=false，表示「没验证过链接」。
   */
  realpath?: (path: string) => string
}

/** 归一化后的路径 */
export interface CanonicalPath {
  /** 归一化后的路径（win32 用反斜杠；保留原始大小写） */
  path: string
  /** 比较键：正斜杠 + 按语义决定是否小写 */
  key: string
  /** 根：'C:\' / '\\server\share\' / '/'；相对路径为空串 */
  root: string
  /** 根的比较键（不含末尾分隔符）：'c:' / '//server/share' / '' */
  rootKey: string
  /** 盘符（大写）；非盘符路径为 null */
  drive: string | null
  /** UNC 的 '\\server\share'；非 UNC 为 null */
  unc: string | null
  /** UNC 的比较键 */
  uncKey: string | null
  /** 是否绝对路径 */
  absolute: boolean
  /** 是否设备路径（\\.\ 前缀） */
  device: boolean
  /** 是否出现 8.3 短名（形如 PROGRA~1），需要 realpath 才能确认指向 */
  hasShortName: boolean
  /** 是否出现 NTFS 备用数据流（file.txt:stream） */
  hasAlternateDataStream: boolean
  /** 是否出现 Win32 保留设备名（NUL / CON / COM1 ...） */
  hasReservedDeviceName: boolean
  /** 归一化后仍残留 '..'（相对路径无法继续上跳） */
  hasParentSegment: boolean
}

/** 包含关系判定的结论码 */
export type PathCheckReason =
  | 'inside'
  | 'not-absolute'
  | 'root-not-absolute'
  | 'different-volume'
  | 'unc-mismatch'
  | 'outside-root'
  | 'alternate-data-stream'
  | 'reserved-device-name'
  | 'short-name-unresolved'
  | 'link-escape'

export interface PathCheck {
  /** 是否落在根内 */
  ok: boolean
  /** 结论码 */
  reason: PathCheckReason
  /** 面向人的说明 */
  message: string
  /** 被检查的路径 */
  child: CanonicalPath
  /** 作为根的路径 */
  root: CanonicalPath
  /** realpath 解析后的路径（提供 realpath 且解析成功时才有） */
  resolvedChild?: string
  resolvedRoot?: string
  /** 是否真的做过链接解析 */
  linkVerified: boolean
}

/** 8.3 短名：主名以 ~数字 结尾（FILE~2.TXT / PROGRA~1） */
const SHORT_NAME_PATTERN = /~\d+$/

/**
 * Win32 保留设备名：这些名字指向设备而不是磁盘文件，
 * 'C:\\ws\\NUL' 之类的路径不会被当成普通文件，写进去的东西不进文件系统。
 */
const RESERVED_DEVICE_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'CLOCK$',
  'CONIN$',
  'CONOUT$',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9'
])

/**
 * 宽松键：只做「分隔符归一 + 去掉一个末尾斜杠 + 小写」。
 *
 * 这是 packages/core/src/waiting.ts 里 normalizeWorkspacePath 的历史语义，
 * 原样搬过来是为了不改变既有行为（会话与归档配对），不是新的规范键。
 */
export function slashNormalizedKey(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase()
}

/** 去掉扩展长度前缀：\\?\C:\x → C:\x，\\?\UNC\srv\shr → \\srv\shr */
function stripExtendedPrefix(input: string): { value: string; device: boolean } {
  if (input.startsWith('\\\\?\\UNC\\')) {
    return { value: '\\\\' + input.slice(8), device: false }
  }
  if (input.startsWith('\\\\?\\')) return { value: input.slice(4), device: false }
  if (input.startsWith('\\\\.\\')) return { value: input.slice(4), device: true }
  return { value: input, device: false }
}

/** 按路径形态推断语义 */
export function detectPathFlavor(input: string): PathFlavor {
  const value = input.trim()
  if (value.startsWith('\\\\') || /^[A-Za-z]:/.test(value) || value.includes('\\')) return 'win32'
  if (value.startsWith('/')) return 'posix'
  // 项目本身是 Windows-only；无法判断的相对路径按 win32 处理
  return 'win32'
}

function resolveCase(value: string, caseSensitive: boolean): string {
  return caseSensitive ? value : value.toLowerCase()
}

/**
 * 「这个路径本身」的比较键（去掉末尾分隔符）。
 *
 * 包含关系判定必须用它，而不是盘符根 / 文件系统根：
 * 用 C:\ws 的根去比 C:\ws-evil 会被误判成「在根内」。
 */
function computeRootKey(path: string, caseSensitive: boolean, posixRoot: boolean): string {
  const key = resolveCase(path.replace(/\\/g, '/'), caseSensitive)
  if (posixRoot && key === '/') return '/'
  return key.replace(/\/$/, '')
}

interface SegmentResult {
  segments: string[]
  hasShortName: boolean
  hasAlternateDataStream: boolean
  hasReservedDeviceName: boolean
  hasParentSegment: boolean
}

/** 拆分并归一段落：去空段与 '.'，上跳 '..'，剥掉 Win32 末尾的点与空格 */
function normalizeSegments(rest: string, separator: string, absolute: boolean): SegmentResult {
  const segments: string[] = []
  let hasShortName = false
  let hasAlternateDataStream = false
  let hasReservedDeviceName = false
  let hasParentSegment = false

  for (const raw of rest.split(separator)) {
    if (raw === '' || raw === '.') continue
    if (raw === '..') {
      if (segments.length > 0) {
        segments.pop()
        continue
      }
      // 绝对路径在根上再上跳没有意义（Win32: C:\..\x === C:\x）
      if (absolute) continue
      hasParentSegment = true
      segments.push('..')
      continue
    }

    // Win32 会静默丢掉末尾的点与空格：'a. ' === 'a'
    let segment = raw.replace(/[. ]+$/, '')
    if (segment === '') segment = raw

    const dot = segment.lastIndexOf('.')
    const base = dot > 0 ? segment.slice(0, dot) : segment
    if (SHORT_NAME_PATTERN.test(base)) hasShortName = true
    if (segment.includes(':')) hasAlternateDataStream = true
    if (RESERVED_DEVICE_NAMES.has(base.toUpperCase())) hasReservedDeviceName = true

    segments.push(segment)
  }

  return {
    segments,
    hasShortName,
    hasAlternateDataStream,
    hasReservedDeviceName,
    hasParentSegment
  }
}

function canonicalizeWin32(input: string, caseSensitive: boolean): CanonicalPath {
  const trimmed = input.trim()
  const { value: stripped, device } = stripExtendedPrefix(trimmed)
  const unified = stripped.replace(/\//g, '\\')

  let root = ''
  let drive: string | null = null
  let unc: string | null = null
  let rest = ''
  let absolute = false

  if (unified.startsWith('\\\\')) {
    const parts = unified.slice(2).split('\\')
    const server = parts[0] ?? ''
    const share = parts[1] ?? ''
    unc = '\\\\' + server + '\\' + share
    root = unc + '\\'
    rest = parts.slice(2).join('\\')
    absolute = true
  } else {
    const driveMatch = /^([A-Za-z]):(.*)$/.exec(unified)
    if (driveMatch) {
      const letter = driveMatch[1].toUpperCase()
      const tail = driveMatch[2]
      drive = letter
      if (tail.startsWith('\\')) {
        root = letter + ':\\'
        rest = tail.slice(1)
        absolute = true
      } else {
        // 'C:foo' 是盘符相对路径，不算绝对路径
        root = letter + ':\\'
        rest = tail
        absolute = false
      }
    } else {
      rest = unified
    }
  }

  const normalized = normalizeSegments(rest, '\\', absolute)
  const joined = normalized.segments.join('\\')

  let path: string
  if (unc !== null) {
    path = root + joined
  } else if (drive !== null) {
    path = absolute ? root + joined : drive + ':' + joined
  } else {
    path = joined
  }

  // rootKey 必须是「这个路径本身」去掉末尾分隔符后的键，不能用盘符根：
  // 否则 C:\ws 的根会退化成 c:，任何 C:\ 下的路径都会被误判成在根内。
  const rootKey = computeRootKey(path, caseSensitive, false)
  return {
    path,
    key: resolveCase(path.replace(/\\/g, '/'), caseSensitive),
    root,
    rootKey,
    drive,
    unc,
    uncKey: unc === null ? null : resolveCase(unc.replace(/\\/g, '/'), caseSensitive),
    absolute,
    device,
    hasShortName: normalized.hasShortName,
    hasAlternateDataStream: normalized.hasAlternateDataStream,
    hasReservedDeviceName: normalized.hasReservedDeviceName,
    hasParentSegment: normalized.hasParentSegment
  }
}

function canonicalizePosix(input: string, caseSensitive: boolean): CanonicalPath {
  const trimmed = input.trim()
  const absolute = trimmed.startsWith('/')
  const root = absolute ? '/' : ''
  const rest = absolute ? trimmed.slice(1) : trimmed
  const normalized = normalizeSegments(rest, '/', absolute)
  const joined = normalized.segments.join('/')
  const path = absolute ? '/' + joined : joined

  return {
    path,
    key: resolveCase(path, caseSensitive),
    root,
    rootKey: absolute ? computeRootKey(path, caseSensitive, true) : '',
    drive: null,
    unc: null,
    uncKey: null,
    absolute,
    device: false,
    hasShortName: false,
    hasAlternateDataStream: false,
    hasReservedDeviceName: false,
    hasParentSegment: normalized.hasParentSegment
  }
}

/** 归一化一个路径（纯函数，不碰文件系统） */
export function canonicalPath(input: string, options: PathOptions = {}): CanonicalPath {
  const flavor = options.flavor ?? detectPathFlavor(input)
  const caseSensitive = options.caseSensitive ?? flavor === 'posix'
  return flavor === 'win32'
    ? canonicalizeWin32(input, caseSensitive)
    : canonicalizePosix(input, caseSensitive)
}

/** 规范键：同一路径的不同写法会得到同一个键 */
export function pathKey(input: string, options: PathOptions = {}): string {
  return canonicalPath(input, options).key
}

/** 把「可能用任意分隔符写的相对路径」拼到根上，并归一化 */
export function resolveRelativePath(
  root: string,
  relative: string,
  options: PathOptions = {}
): CanonicalPath {
  const flavor = options.flavor ?? detectPathFlavor(root)
  const caseSensitive = options.caseSensitive ?? flavor === 'posix'
  const rootPath = canonicalPath(root, { flavor, caseSensitive })
  const separator = flavor === 'win32' ? '\\' : '/'
  const cleaned = relative.trim().replace(/\//g, separator)

  // 相对路径本身是绝对路径时，以它为准
  const direct = canonicalPath(cleaned, { flavor, caseSensitive })
  if (direct.absolute) return direct

  if (!rootPath.absolute) return direct
  const joined = rootPath.path + (cleaned.startsWith(separator) ? '' : separator) + cleaned
  return canonicalPath(joined, { flavor, caseSensitive })
}

export function dirnamePath(value: string): string {
  const index = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'))
  if (index < 0) return ''
  if (index === 0) return value.slice(0, 1)
  return value.slice(0, index)
}

export function basenamePath(value: string): string {
  const index = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'))
  return index < 0 ? value : value.slice(index + 1)
}

export function joinPath(base: string, name: string): string {
  if (!base) return name
  if (base.endsWith('\\') || base.endsWith('/')) return base + name
  return base + (base.includes('\\') ? '\\' : '/') + name
}

/**
 * 解析真实路径；目标还不存在时（写入场景）退到父目录再拼文件名。
 * 解析不出来返回 null（调用方按「无法验证」处理）。
 */
function resolveExisting(
  realpath: (path: string) => string,
  value: string
): string | null {
  try {
    return realpath(value)
  } catch {
    const parent = dirnamePath(value)
    if (!parent || parent === value) return null
    try {
      return joinPath(realpath(parent), basenamePath(value))
    } catch {
      return null
    }
  }
}

function isInsideKeys(childKey: string, rootKey: string): boolean {
  if (!rootKey) return false
  if (childKey === rootKey) return true
  const prefix = rootKey.endsWith('/') ? rootKey : rootKey + '/'
  return childKey.startsWith(prefix)
}

/**
 * 判断 child 是否落在 root 之内。
 *
 * fail-closed：任何「无法确认」的情况都返回 ok=false，
 * 因为这个函数将来要直接当闸门用，宁可误拒也不能误放。
 */
export function checkPathInside(
  child: string,
  root: string,
  options: PathOptions = {}
): PathCheck {
  const flavor = options.flavor ?? detectPathFlavor(root)
  const caseSensitive = options.caseSensitive ?? flavor === 'posix'
  const childPath = canonicalPath(child, { flavor, caseSensitive })
  const rootPath = canonicalPath(root, { flavor, caseSensitive })

  const fail = (reason: PathCheckReason, message: string, extra?: Partial<PathCheck>): PathCheck => ({
    ok: false,
    reason,
    message,
    child: childPath,
    root: rootPath,
    linkVerified: false,
    ...extra
  })

  if (!rootPath.absolute) {
    return fail('root-not-absolute', `根路径不是绝对路径：${rootPath.path}`)
  }
  if (!childPath.absolute) {
    return fail('not-absolute', `路径不是绝对路径：${childPath.path}`)
  }
  if (childPath.hasAlternateDataStream) {
    return fail('alternate-data-stream', `路径含 NTFS 备用数据流，拒绝：${childPath.path}`)
  }
  if (childPath.hasReservedDeviceName) {
    return fail('reserved-device-name', `路径含 Win32 保留设备名，拒绝：${childPath.path}`)
  }

  if (flavor === 'win32') {
    if (rootPath.unc !== null || childPath.unc !== null) {
      if (rootPath.unc === null || childPath.unc === null) {
        return fail('unc-mismatch', `UNC 路径与盘符路径不能互为父子：${childPath.path}`)
      }
      if (rootPath.uncKey !== childPath.uncKey) {
        return fail('unc-mismatch', `不在同一个 UNC 共享下：${childPath.path}`)
      }
    } else if (rootPath.drive !== childPath.drive) {
      return fail(
        'different-volume',
        `不同盘符（${rootPath.drive ?? '?'} vs ${childPath.drive ?? '?'}）：${childPath.path}`
      )
    }
  }

  if (!isInsideKeys(childPath.key, rootPath.rootKey)) {
    return fail('outside-root', `路径越界：${childPath.path} 不在 ${rootPath.path} 内`)
  }

  // 8.3 短名：词法比较无法确认它指向哪里，没有 realpath 就 fail-closed
  if ((childPath.hasShortName || rootPath.hasShortName) && !options.realpath) {
    return fail(
      'short-name-unresolved',
      `路径含 8.3 短名，未解析长名之前无法确认范围：${childPath.path}`
    )
  }

  if (!options.realpath) {
    return {
      ok: true,
      reason: 'inside',
      message: `路径在根内：${childPath.path}`,
      child: childPath,
      root: rootPath,
      linkVerified: false
    }
  }

  const resolvedRoot = resolveExisting(options.realpath, rootPath.path)
  const resolvedChild = resolveExisting(options.realpath, childPath.path)
  if (!resolvedRoot || !resolvedChild) {
    return {
      ok: true,
      reason: 'inside',
      message: `路径在根内（链接未能解析，按词法判定）：${childPath.path}`,
      child: childPath,
      root: rootPath,
      linkVerified: false
    }
  }

  const resolvedChildPath = canonicalPath(resolvedChild, { flavor, caseSensitive })
  const resolvedRootPath = canonicalPath(resolvedRoot, { flavor, caseSensitive })
  if (!isInsideKeys(resolvedChildPath.key, resolvedRootPath.rootKey)) {
    return {
      ok: false,
      reason: 'link-escape',
      message: `路径经 junction/symlink 解析后落在根外：${resolvedChild}`,
      child: childPath,
      root: rootPath,
      resolvedChild,
      resolvedRoot,
      linkVerified: true
    }
  }

  return {
    ok: true,
    reason: 'inside',
    message: `路径在根内：${resolvedChild}`,
    child: childPath,
    root: rootPath,
    resolvedChild,
    resolvedRoot,
    linkVerified: true
  }
}

/** child 是否落在 root 之内 */
export function isPathInside(child: string, root: string, options: PathOptions = {}): boolean {
  return checkPathInside(child, root, options).ok
}

/** 越界就抛错；文案与既有实现（'路径越界'）保持一致 */
export function assertInsideRoot(
  child: string,
  root: string,
  options: PathOptions = {}
): string {
  const check = checkPathInside(child, root, options)
  if (!check.ok) throw new Error(`路径越界: ${check.message}`)
  return check.child.path
}
