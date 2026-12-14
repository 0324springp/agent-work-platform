import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  assertInsideRoot,
  canonicalPath,
  checkPathInside,
  detectPathFlavor,
  isPathInside,
  pathKey,
  resolveRelativePath,
  slashNormalizedKey
} from '../packages/core/src/paths'
import { normalizeWorkspacePath } from '../packages/core/src/waiting'

/** Windows 语义显式写死：这些断言在任何 CI 机器上结论都一样 */
const WIN = { flavor: 'win32' } as const
const POSIX = { flavor: 'posix' } as const

test('大小写不敏感：同一路径的不同大小写视为同一个路径', () => {
  assert.equal(pathKey('C:\\Work\\Demo', WIN), pathKey('c:\\work\\demo', WIN))
  assert.equal(isPathInside('C:\\WORK\\DEMO\\a.txt', 'c:\\work\\demo', WIN), true)
})

test('分隔符与末尾分隔符归一：同一目录的几种写法等价', () => {
  assert.equal(pathKey('C:\\ws\\', WIN), pathKey('c:/ws', WIN))
  assert.equal(pathKey('C:\\ws\\\\a', WIN), pathKey('C:\\ws\\a', WIN))
  assert.equal(isPathInside('C:\\ws\\a.txt', 'C:\\ws\\', WIN), true)
})

test('.. 逃逸：工作区内部的 .. 会被归一，向上逃出根目录直接判越界', () => {
  assert.equal(canonicalPath('C:\\ws\\sub\\..\\a.txt', WIN).path, 'C:\\ws\\a.txt')

  const escape = checkPathInside('C:\\ws\\..\\other\\secret.txt', 'C:\\ws', WIN)
  assert.equal(escape.ok, false)
  assert.equal(escape.reason, 'outside-root')
  assert.equal(escape.child.path, 'C:\\other\\secret.txt')
})

test('UNC 路径：同一 share 内算工作区内，换 share / 换服务器 / 与盘符混用都判越界', () => {
  assert.equal(isPathInside('\\\\server\\share\\ws\\a.txt', '\\\\server\\share\\ws', WIN), true)
  assert.equal(checkPathInside('\\\\server\\share2\\x', '\\\\server\\share\\ws', WIN).reason, 'unc-mismatch')
  assert.equal(checkPathInside('\\\\other\\share\\ws\\x', '\\\\server\\share\\ws', WIN).reason, 'unc-mismatch')
  assert.equal(checkPathInside('C:\\ws\\x', '\\\\server\\share\\ws', WIN).reason, 'unc-mismatch')
  assert.equal(checkPathInside('\\\\server\\share\\ws\\x', 'C:\\ws', WIN).reason, 'unc-mismatch')
})

test('junction / symlink 指向工作区外：解析真实路径后判为 link-escape', () => {
  const realpath = (target: string): string => {
    const map: Record<string, string> = {
      'C:\\ws': 'C:\\ws',
      'C:\\ws\\link': 'C:\\outside',
      'C:\\ws\\link\\secret.txt': 'C:\\outside\\secret.txt'
    }
    const hit = map[target]
    if (hit) return hit
    throw new Error('ENOENT: ' + target)
  }

  const check = checkPathInside('C:\\ws\\link\\secret.txt', 'C:\\ws', { ...WIN, realpath })
  assert.equal(check.ok, false)
  assert.equal(check.reason, 'link-escape')
  assert.equal(check.linkVerified, true)
  assert.equal(check.resolvedChild, 'C:\\outside\\secret.txt')
})

test('没有 realpath 时不做链接判定，但结果会标注「链接未验证」', () => {
  const check = checkPathInside('C:\\ws\\link\\secret.txt', 'C:\\ws', WIN)
  assert.equal(check.ok, true)
  assert.equal(check.linkVerified, false)
})

test('盘符不同：判定为 different-volume', () => {
  const check = checkPathInside('D:\\ws\\a.txt', 'C:\\ws', WIN)
  assert.equal(check.ok, false)
  assert.equal(check.reason, 'different-volume')
})

test('8.3 短名：解析长名之前 fail-closed，解析之后按真实路径判定', () => {
  const unresolved = checkPathInside('C:\\PROGRA~1\\App\\data.txt', 'C:\\PROGRA~1\\App', WIN)
  assert.equal(unresolved.ok, false)
  assert.equal(unresolved.reason, 'short-name-unresolved')
  assert.equal(canonicalPath('C:\\PROGRA~1\\App', WIN).hasShortName, true)
  assert.equal(canonicalPath('C:\\Program Files\\App', WIN).hasShortName, false)

  const realpath = (target: string): string => {
    if (target === 'C:\\PROGRA~1\\App') return 'C:\\Program Files\\App'
    if (target === 'C:\\PROGRA~1\\App\\data.txt') return 'C:\\Program Files\\App\\data.txt'
    throw new Error('ENOENT: ' + target)
  }
  const resolved = checkPathInside('C:\\PROGRA~1\\App\\data.txt', 'C:\\PROGRA~1\\App', { ...WIN, realpath })
  assert.equal(resolved.ok, true)
  assert.equal(resolved.linkVerified, true)
})

test('同一路径的不同写法归一到同一个键', () => {
  const expected = pathKey('C:\\ws\\b.txt', WIN)
  assert.equal(pathKey('C:/ws/b.txt', WIN), expected)
  assert.equal(pathKey('C:\\ws\\.\\b.txt', WIN), expected)
  assert.equal(pathKey('C:\\ws\\a\\..\\b.txt', WIN), expected)
  assert.equal(pathKey('C:\\ws\\\\b.txt', WIN), expected)
  assert.equal(pathKey('\\\\?\\C:\\ws\\b.txt', WIN), expected)
  // Win32 会静默丢掉末尾的点与空格
  assert.equal(pathKey('C:\\ws\\b.txt.', WIN), expected)
  assert.equal(pathKey('C:\\ws\\b.txt ', WIN), expected)
})

test('NTFS 备用数据流：直接拒绝', () => {
  const check = checkPathInside('C:\\ws\\b.txt:hidden', 'C:\\ws', WIN)
  assert.equal(check.ok, false)
  assert.equal(check.reason, 'alternate-data-stream')
})

test('Win32 保留设备名：直接拒绝', () => {
  assert.equal(checkPathInside('C:\\ws\\NUL', 'C:\\ws', WIN).reason, 'reserved-device-name')
  assert.equal(checkPathInside('C:\\ws\\con.txt', 'C:\\ws', WIN).reason, 'reserved-device-name')
  assert.equal(checkPathInside('C:\\ws\\auxiliary.txt', 'C:\\ws', WIN).ok, true)
})

test('相对路径与盘符相对路径都不算绝对路径', () => {
  assert.equal(checkPathInside('src\\a.ts', 'C:\\ws', WIN).reason, 'not-absolute')
  assert.equal(checkPathInside('C:src\\a.ts', 'C:\\ws', WIN).reason, 'not-absolute')
  assert.equal(canonicalPath('C:src\\a.ts', WIN).absolute, false)
  assert.equal(canonicalPath('C:\\ws\\a.ts', WIN).absolute, true)
})

test('前缀陷阱：ws-evil 不算在 ws 内', () => {
  assert.equal(isPathInside('C:\\ws-evil\\a.txt', 'C:\\ws', WIN), false)
  assert.equal(isPathInside('C:\\ws\\a.txt', 'C:\\ws', WIN), true)
})

test('posix 语义：/home/ws 与 /home/ws2 要分得开', () => {
  assert.equal(isPathInside('/home/ws/a.txt', '/home/ws', POSIX), true)
  assert.equal(isPathInside('/home/ws2/a.txt', '/home/ws', POSIX), false)
  assert.equal(isPathInside('/home/ws/../other', '/home/ws', POSIX), false)
  assert.equal(detectPathFlavor('/home/ws'), 'posix')
  assert.equal(detectPathFlavor('C:\\ws'), 'win32')
})

test('assertInsideRoot：越界抛错，文案沿用既有的「路径越界」', () => {
  assert.equal(assertInsideRoot('C:\\ws\\a.txt', 'C:\\ws', WIN), 'C:\\ws\\a.txt')
  assert.throws(() => assertInsideRoot('C:\\ws\\..\\x', 'C:\\ws', WIN), /路径越界/)
})

test('相对路径拼接：按 win32 语义归一，逃逸的 .. 会被折叠到根外', () => {
  assert.equal(resolveRelativePath('C:\\ws', 'sub\\a.txt', WIN).path, 'C:\\ws\\sub\\a.txt')
  assert.equal(resolveRelativePath('C:\\ws', '..\\other\\a.txt', WIN).path, 'C:\\other\\a.txt')
  assert.equal(resolveRelativePath('C:\\ws', 'C:\\absolute', WIN).path, 'C:\\absolute')
})

test('slashNormalizedKey 保持历史语义：只归一分隔符、去一个末尾斜杠、小写', () => {
  assert.equal(slashNormalizedKey('C:\\Work\\Demo\\'), 'c:/work/demo')
  assert.equal(slashNormalizedKey('C:/Work/Demo'), 'c:/work/demo')
  // 只去一个末尾斜杠，这是历史行为，不能顺手改
  assert.equal(slashNormalizedKey('C:/Work/Demo//'), 'c:/work/demo/')
})

test('waiting 的工作目录归一化语义不变（委托给 paths.ts 之后仍然一致）', () => {
  assert.equal(normalizeWorkspacePath('C:/Work/Demo/'), 'c:/work/demo')
  assert.equal(normalizeWorkspacePath('c:\\work\\demo'), 'c:/work/demo')
  assert.equal(normalizeWorkspacePath(null), null)
})
