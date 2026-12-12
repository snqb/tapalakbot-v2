import { SelectionUnavailable } from './transport'

// JSON.parse silently accepts repeated object keys. Scan the JSON grammar before
// parsing so an overwritten answer or probability cannot pass validation.
export function parseUniqueJson(text: string): unknown {
  let pos = 0
  const whitespace = () => { while (/\s/.test(text[pos] ?? '') && pos < text.length) pos++ }
  function string(): string {
    const start = pos++
    while (pos < text.length) {
      const ch = text[pos++]
      if (ch === '\\') pos++
      else if (ch === '"') return JSON.parse(text.slice(start, pos)) as string
    }
    throw new Error('Invalid string')
  }
  function value(): void {
    whitespace()
    if (text[pos] === '{') {
      pos++; whitespace()
      const keys = new Set<string>()
      if (text[pos] === '}') { pos++; return }
      for (;;) {
        whitespace()
        if (text[pos] !== '"') throw new Error('Invalid object')
        const key = string()
        if (keys.has(key)) throw new Error('Duplicate key')
        keys.add(key); whitespace()
        if (text[pos++] !== ':') throw new Error('Invalid object')
        value(); whitespace()
        const delimiter = text[pos++]
        if (delimiter === '}') return
        if (delimiter !== ',') throw new Error('Invalid object')
      }
    }
    if (text[pos] === '[') {
      pos++; whitespace()
      if (text[pos] === ']') { pos++; return }
      for (;;) {
        value(); whitespace()
        const delimiter = text[pos++]
        if (delimiter === ']') return
        if (delimiter !== ',') throw new Error('Invalid array')
      }
    }
    if (text[pos] === '"') { string(); return }
    const match = /^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(text.slice(pos))
    if (!match) throw new Error('Invalid value')
    pos += match[0].length
  }
  try {
    value(); whitespace()
    if (pos !== text.length) throw new Error('Trailing data')
    return JSON.parse(text) as unknown
  } catch {
    throw new SelectionUnavailable('Jev response is invalid JSON or contains duplicate keys')
  }
}
