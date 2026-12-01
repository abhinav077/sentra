// How large a workflow may be, whoever sends it. The editor never gets near
// these numbers; they stop a client from storing or running a huge graph.

export const MAX_GRAPH_NODES = 250
export const MAX_GRAPH_EDGES = 1000
// The graph as JSON, in bytes (field text included).
export const MAX_GRAPH_BYTES = 400_000

// What is wrong with the size or shape of a graph sent by a client, as a
// sentence for the user. Undefined when it is fine.
export function graphSizeProblem(graph: unknown): string | undefined {
  const { nodes, edges } = (graph ?? {}) as { nodes?: unknown; edges?: unknown }
  if (!Array.isArray(nodes) || !Array.isArray(edges)) {
    return "This workflow couldn't be read. Reload the page and try again."
  }
  if (nodes.length > MAX_GRAPH_NODES) {
    return `This workflow has ${nodes.length} steps, and the most a workflow can have is ${MAX_GRAPH_NODES}. Remove some steps and try again.`
  }
  if (edges.length > MAX_GRAPH_EDGES) {
    return `This workflow has ${edges.length} connections, and the most a workflow can have is ${MAX_GRAPH_EDGES}. Remove some and try again.`
  }
  const bytes = new TextEncoder().encode(JSON.stringify(graph)).length
  if (bytes > MAX_GRAPH_BYTES) {
    return `This workflow holds too much text (${Math.round(bytes / 1000)} KB, and the limit is ${MAX_GRAPH_BYTES / 1000} KB). Shorten the longest fields and try again.`
  }
  return undefined
}
