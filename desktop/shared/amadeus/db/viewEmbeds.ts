import { CODE_MASK, outsideCodeSpans } from '../links'
import { isBlockEmbedAt, mapDbLines } from './rewriteDbRefs'

/** Visit only rendered database embeds. A regular wikilink's pipe introduces its display label. */
export function mapViewEmbeds(source: string, selector: string, replace: (ref: string) => string | undefined): string {
  if (!source.includes(selector) || !source.includes('![[')) return source
  return mapDbLines(source, (line, table) => {
    const masked = outsideCodeSpans(line, s => s, code => CODE_MASK.repeat(code.length))
    return line.replace(/!\[\[([^\]|\n]+?)(\\?\|)([^\]\n]+)\]\]/g, (full, target: string, pipe: string, value: string, at: number) => {
      const ref = target.trim()
      if (masked[at] === CODE_MASK || !/\.db$/i.test(ref) || value.trim() !== selector || !isBlockEmbedAt(line, at, full.length, table)) return full
      const next = replace(ref)
      return next ? '![[' + target + pipe + next + ']]' : full
    })
  })
}
