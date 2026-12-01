// Left-to-right layout shared by Tidy up and the AI builder. No imports, so
// the unit tests can load it directly.

// Rough rendered size of a step, used before React Flow has measured it.
// Every step is this wide (see step-nodes.tsx), so layouts never overlap.
export const NODE_SIZE = { width: 260, height: 90 }

const COLUMN_GAP = 100
const ROW_GAP = 48

// A step's height before it has been drawn: a header plus one row per field.
export function estimateNodeHeight(fieldCount: number) {
  return fieldCount > 0 ? 66 + fieldCount * 20 : 50
}

export type LayoutBox = {
  id: string
  // Where the step sits now; steps in the same column keep this order.
  y: number
  width: number
  height: number
}

// Arranges steps in columns by depth from the trigger (longest path), with
// steps of the same depth stacked vertically. Expects a graph without loops.
export function layoutColumns(
  boxes: LayoutBox[],
  edges: { source: string; target: string }[]
) {
  const depth = new Map<string, number>(boxes.map((box) => [box.id, 0]))

  // Relax edges repeatedly; without loops this settles.
  for (let i = 0; i < boxes.length; i++) {
    let changed = false
    for (const edge of edges) {
      if (!depth.has(edge.source) || !depth.has(edge.target)) continue
      const next = depth.get(edge.source)! + 1
      if (next > depth.get(edge.target)!) {
        depth.set(edge.target, next)
        changed = true
      }
    }
    if (!changed) break
  }

  const columns = new Map<number, LayoutBox[]>()
  for (const box of [...boxes].sort((a, b) => a.y - b.y)) {
    const column = depth.get(box.id)!
    columns.set(column, [...(columns.get(column) ?? []), box])
  }

  // Each column starts after the widest step of the one before it.
  const positions = new Map<string, { x: number; y: number }>()
  let x = 0
  for (const column of [...columns.keys()].sort((a, b) => a - b)) {
    const members = columns.get(column)!
    let y = 0
    for (const box of members) {
      positions.set(box.id, { x, y })
      y += box.height + ROW_GAP
    }
    x += Math.max(...members.map((box) => box.width)) + COLUMN_GAP
  }
  return positions
}
