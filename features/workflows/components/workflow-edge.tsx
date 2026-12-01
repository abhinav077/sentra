import {
  BaseEdge,
  type EdgeProps,
  getSmoothStepPath,
  Position,
} from "@xyflow/react"

const MAX_OFFSET = 24

// Leaves a node from its right-hand handle and enters the next one from its
// left-hand handle, with rounded steps in between.
export function WorkflowEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  selected,
  style,
  markerEnd,
}: EdgeProps) {
  // The stub out of each handle shrinks as the nodes get closer, so a short
  // link stays short instead of looping out and back. Links that go
  // backwards keep a full stub to route around the nodes.
  const gap = targetX - sourceX
  const offset = gap > 0 ? Math.min(MAX_OFFSET, gap / 2) : MAX_OFFSET
  const [path] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition: Position.Right,
    targetX,
    targetY,
    targetPosition: Position.Left,
    borderRadius: Math.min(10, Math.abs(targetY - sourceY) / 2, offset),
    offset,
  })

  return (
    <BaseEdge
      id={id}
      path={path}
      markerEnd={markerEnd}
      interactionWidth={24}
      style={{
        ...style,
        strokeWidth: selected ? 2.5 : 1.75,
        stroke: selected ? "var(--primary)" : "var(--xy-edge-stroke)",
      }}
    />
  )
}
