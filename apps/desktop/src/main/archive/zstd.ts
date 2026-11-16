import { zstdDecompressSync } from 'node:zlib'

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

/**
 * dsh v4 会话是「多个 zstd frame 顺序拼接」的追加写文件。
 * Node 的 zstdDecompressSync 只解第一个 frame，因此这里按 magic 切帧逐段解压。
 */
export function decompressZstdFrames(input: Buffer): string {
  const starts: number[] = []
  let index = input.indexOf(ZSTD_MAGIC, 0)
  while (index !== -1) {
    starts.push(index)
    index = input.indexOf(ZSTD_MAGIC, index + ZSTD_MAGIC.length)
  }

  if (starts.length <= 1) {
    return zstdDecompressSync(input).toString('utf8')
  }

  const chunks: Buffer[] = []
  for (let i = 0; i < starts.length; i += 1) {
    const start = starts[i]
    const end = i + 1 < starts.length ? starts[i + 1] : input.length
    try {
      chunks.push(zstdDecompressSync(input.subarray(start, end)))
    } catch {
      // 压缩数据内部偶然出现 magic 时，切出来的片段可能不完整；
      // 从该帧起点解压整个后缀，Node 会只解出第一个完整 frame。
      try {
        chunks.push(zstdDecompressSync(input.subarray(start)))
      } catch {
        /* 这一帧确实损坏，跳过 */
      }
    }
  }
  return Buffer.concat(chunks).toString('utf8')
}

export function looksLikeZstd(input: Buffer): boolean {
  return input.length >= 4 && input.subarray(0, 4).equals(ZSTD_MAGIC)
}
