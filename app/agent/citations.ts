import type { Session } from '../domain'
import { current, excerpts, validUrl } from '../advice/research'

export function citations(session: Session, text: string, evidenceIds: Set<string>) {
  if (!session.request || !session.advice) return []
  const store = current(session)
  const references = new Set([...text.matchAll(/\[\[(r[1-9]\d*)\]\]/g)].map(match => match[1]!))
  const output: { title: string; url: string; quote: string }[] = []
  for (const source of store.sources) {
    if (!validUrl(source.url)) continue
    const available = excerpts(source)
    const selected = available.filter(item => evidenceIds.has(item.id))
    if (!selected.length && references.has(source.id) && available[0]) selected.push(available[0])
    for (const item of selected) output.push({ title: source.title, url: source.url, quote: item.quote })
  }
  return output
}
