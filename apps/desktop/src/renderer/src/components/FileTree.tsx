import { useMemo, useState, type ReactNode } from 'react'
import { cn } from '@awp/ui'

export interface TreeFile {
  path: string
  /** 文件名右侧的灰色目录提示 */
  hint?: string
  /** 行尾状态 / 标签 */
  right?: ReactNode
  iconText?: string
  iconClassName?: string
}

interface TreeNode {
  name: string
  path: string
  children: Map<string, TreeNode>
  file?: TreeFile
}

function buildTree(files: TreeFile[]): TreeNode {
  const root: TreeNode = { name: '', path: '', children: new Map() }
  for (const file of files) {
    const segments = file.path.split('/').filter(Boolean)
    let node = root
    segments.forEach((segment, index) => {
      const isLeaf = index === segments.length - 1
      const key = `${node.path}/${segment}`
      let child = node.children.get(segment)
      if (!child) {
        child = { name: segment, path: key, children: new Map() }
        node.children.set(segment, child)
      }
      if (isLeaf) child.file = file
      node = child
    })
  }
  return root
}

function FolderRow({
  node,
  depth,
  defaultOpen,
  onPick
}: {
  node: TreeNode
  depth: number
  defaultOpen: boolean
  onPick: (path: string) => void
}) {
  const [open, setOpen] = useState(defaultOpen)
  const children = [...node.children.values()]
  const files = children.filter((child) => child.file)
  const folders = children.filter((child) => !child.file)
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-[11.5px] text-slate-400 hover:bg-[var(--bg-hover)]"
        style={{ paddingLeft: 6 + depth * 12 }}
      >
        <span className="w-3 shrink-0 text-[9px] text-slate-600">{open ? '▾' : '▸'}</span>
        <span className="text-[12px] text-sky-500/80">▸</span>
        <span className="truncate text-slate-300">{node.name}</span>
      </button>
      {open && (
        <div>
          {folders.map((child) => (
            <FolderRow
              key={child.path}
              node={child}
              depth={depth + 1}
              defaultOpen={defaultOpen}
              onPick={onPick}
            />
          ))}
          {files.map((child) => (
            <FileRow
              key={child.path}
              file={child.file!}
              depth={depth + 1}
              onPick={onPick}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function FileRow({
  file,
  depth,
  onPick
}: {
  file: TreeFile
  depth: number
  onPick: (path: string) => void
}) {
  const name = file.path.split('/').pop() ?? file.path
  return (
    <button
      type="button"
      onClick={() => onPick(file.path)}
      className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left hover:bg-[var(--bg-hover)]"
      style={{ paddingLeft: 6 + depth * 12 }}
      title={file.path}
    >
      <span className="w-3 shrink-0" />
      <span
        className={cn(
          'grid size-3.5 shrink-0 place-items-center rounded-[3px] text-[8px] font-semibold',
          file.iconClassName ?? 'bg-[var(--bg-button)] text-slate-400'
        )}
      >
        {file.iconText ?? '·'}
      </span>
      <span className="min-w-0 truncate text-[11.5px] text-slate-300">{name}</span>
      {file.hint && (
        <span className="min-w-0 truncate text-[10.5px] text-slate-600">{file.hint}</span>
      )}
      <span className="ml-auto shrink-0 pl-2">{file.right}</span>
    </button>
  )
}

export function FileTree({
  files,
  onPick,
  defaultOpen = true
}: {
  files: TreeFile[]
  onPick: (path: string) => void
  defaultOpen?: boolean
}) {
  const tree = useMemo(() => buildTree(files), [files])
  const children = [...tree.children.values()]
  const rootFiles = children.filter((child) => child.file)
  const rootFolders = children.filter((child) => !child.file)
  return (
    <div className="space-y-px">
      {rootFolders.map((node) => (
        <FolderRow
          key={node.path}
          node={node}
          depth={0}
          defaultOpen={defaultOpen}
          onPick={onPick}
        />
      ))}
      {rootFiles.map((node) => (
        <FileRow key={node.path} file={node.file!} depth={0} onPick={onPick} />
      ))}
    </div>
  )
}
