// "1. A, 2. B, 3. C" (on one line or several), as AI models often answer
// list questions, becomes ["A", "B", "C"].
export function numberedItems(text: string): string[] | undefined {
  const trimmed = text.trim()
  if (!/^1[.)]\s/.test(trimmed)) return undefined
  const items = trimmed
    .split(/(?:^|[\s,;]+)\d+[.)]\s+/)
    .map((item) => item.trim().replace(/[,;]$/, ""))
    .filter(Boolean)
  return items.length >= 2 ? items : undefined
}
