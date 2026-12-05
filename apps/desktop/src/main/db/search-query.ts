/**
 * trigram 分词器能索引的最小词长。
 *
 * 比这更短的词无法进入索引，如果把它一起塞进 MATCH 表达式，整条查询会返回空集
 * （实测 "hello ab" 里只要有一个 2 字符词，命中就变成 0）。
 */
export const MIN_TRIGRAM_TOKEN = 3

export interface SearchQueryPlan {
  /** FTS5 MATCH 表达式；为 null 表示没有可索引的词，应当退回 LIKE */
  match: string | null
  /** 参与匹配的词 */
  tokens: string[]
  /** 因为太短而被剔除的词 */
  dropped: string[]
}

/**
 * 把用户输入变成 FTS5 查询计划。
 *
 * - 双引号是 FTS5 语法字符，先去掉
 * - 过短的词会被剔除，避免它们拖垮整条查询
 * - 全部词都过短时返回 null，调用方退回 LIKE 扫描
 */
export function planSearchQuery(query: string): SearchQueryPlan {
  const safe = query.replace(/"/g, ' ').replace(/\s+/g, ' ').trim()
  if (!safe) return { match: null, tokens: [], dropped: [] }

  const words = safe.split(' ')
  const tokens = words.filter((word) => word.length >= MIN_TRIGRAM_TOKEN)
  const dropped = words.filter((word) => word.length < MIN_TRIGRAM_TOKEN)
  if (tokens.length === 0) return { match: null, tokens: [], dropped }

  return {
    match: tokens.map((token) => '"' + token + '"').join(' AND '),
    tokens,
    dropped
  }
}
