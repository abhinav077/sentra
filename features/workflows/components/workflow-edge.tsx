import {
  BaseEdge,
  type EdgeProps,
  getSmoothStepPath,
  Position,
} from "@xyflow/react"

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
  const [path] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition: Position.Right,
    targetX,
    targetY,
    targetPosition: Position.Left,
    borderRadius: 10,
    offset: 24,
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
