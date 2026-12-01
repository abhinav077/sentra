import assert from "node:assert/strict"
import test from "node:test"

import {
  featuredTemplates,
  getTemplate,
  TEMPLATE_CATEGORIES,
  templates,
} from "../features/templates/templates.ts"
import {
  buildGraph,
  describeGraph,
} from "../features/workflows/lib/ai-workflow.ts"
import {
  getAncestors,
  getExecutionOrder,
  getReferences,
} from "../features/workflows/lib/execution.ts"
import {
  extractColumns,
  parseExtractFields,
  serializeExtractFields,
} from "../features/workflows/lib/extract-fields.ts"
import {
  estimateNodeHeight,
  NODE_SIZE,
} from "../features/workflows/lib/layout.ts"
// The real registry, so a template can't drift from the step types.
import { nodeRegistry } from "../features/workflows/nodes/nodes-registery.ts"

const isBlank = (template, nodeId, field) =>
  (template.blanks ?? []).some(
    (blank) => blank.nodeId === nodeId && blank.field === field
  )

// The same rules as validateWorkflow (which can't be imported here), plus the
// checks a hand-written graph needs: known step types, references that
// resolve, and nothing the registry doesn't know about.
function problems(template) {
  const { graph } = template
  const found = []
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))

  if (byId.size !== graph.nodes.length) found.push("two steps share an id")
  const titles = graph.nodes.map((node) => node.data.title)
  if (new Set(titles).size !== titles.length) {
    found.push("two steps share a title")
  }

  const triggers = graph.nodes.filter((node) => node.data.kind === "trigger")
  if (triggers.length !== 1) found.push(`${triggers.length} triggers`)

  for (const edge of graph.edges) {
    if (!byId.has(edge.source) || !byId.has(edge.target)) {
      found.push(`edge ${edge.id} points at a missing step`)
    }
    if (byId.get(edge.target)?.data.kind === "trigger") {
      found.push(`edge ${edge.id} goes into the trigger`)
    }
  }
  const edgeIds = graph.edges.map((edge) => edge.id)
  if (new Set(edgeIds).size !== edgeIds.length) {
    found.push("two edges share an id")
  }

  // Throws on a loop; only lists what the trigger reaches.
  const order = getExecutionOrder(graph)
  for (const node of graph.nodes) {
    if (!order.includes(node.id)) found.push(`"${node.id}" never runs`)
  }
  if (order.length < 2) found.push("no action is connected to the trigger")

  for (const node of graph.nodes) {
    const def = nodeRegistry[node.data.type]
    const name = `"${node.data.title}"`
    if (!def) {
      found.push(`${name} has the unknown type "${node.data.type}"`)
      continue
    }
    if (node.type !== "step") found.push(`${name} is not a step node`)
    if (def.kind !== node.data.kind) found.push(`${name} has the wrong kind`)
    if (/[{}.]/.test(node.data.title)) {
      found.push(`${name} has a title that breaks references`)
    }

    const fieldKeys = new Set(def.fields.map((field) => field.key))
    for (const key of Object.keys(node.data.values)) {
      if (!fieldKeys.has(key)) found.push(`${name} sets unknown field "${key}"`)
    }

    for (const field of def.fields) {
      const value = node.data.values[field.key]?.trim() ?? ""
      const blank = isBlank(template, node.id, field.key)
      if (blank && value) found.push(`${name}.${field.key} should be empty`)
      if (field.required && !value && !blank) {
        found.push(`${name}: ${field.label} is required`)
      }
      if (field.input === "fields" && value) {
        const fields = parseExtractFields(value)
        if (serializeExtractFields(fields) !== value) {
          found.push(`${name} has fields that aren't in the stored format`)
        }
        if (extractColumns(fields).length !== fields.length) {
          found.push(`${name} has two fields with the same name`)
        }
      }
    }

    const upstream = new Map(
      getAncestors(graph, node.id).map((id) => [
        byId.get(id).data.title,
        byId.get(id),
      ])
    )
    for (const value of Object.values(node.data.values)) {
      for (const { title, key } of getReferences(value)) {
        const source = upstream.get(title)
        const outputs = source ? nodeRegistry[source.data.type].outputs : []
        if (!source) {
          found.push(`${name} uses {{${title}.${key}}}: no such earlier step`)
        } else if (!outputs.some((output) => output.key === key)) {
          found.push(`${name} uses {{${title}.${key}}}: no such output`)
        }
      }
    }
  }

  return found
}

test("there are 8 to 10 templates with unique ids and complete card text", () => {
  assert.ok(templates.length >= 8 && templates.length <= 10)
  assert.equal(new Set(templates.map((t) => t.id)).size, templates.length)
  assert.equal(new Set(templates.map((t) => t.name)).size, templates.length)

  for (const template of templates) {
    assert.match(template.id, /^[a-z0-9-]+$/)
    assert.ok(template.name.trim(), template.id)
    assert.ok(template.description.trim().endsWith("."), template.id)
    assert.ok(TEMPLATE_CATEGORIES.includes(template.category), template.id)
    assert.equal(getTemplate(template.id), template)
  }
  assert.equal(getTemplate("no-such-template"), undefined)
})

test("every category has a template, and a few are featured", () => {
  for (const category of TEMPLATE_CATEGORIES) {
    assert.ok(
      templates.some((template) => template.category === category),
      category
    )
  }
  assert.ok(featuredTemplates.length >= 2 && featuredTemplates.length <= 4)
  // The home page offers only ones that run without any setup.
  for (const template of featuredTemplates) {
    assert.equal(template.setup, undefined, template.id)
  }
})

test("every template is a valid, runnable graph for the node registry", () => {
  for (const template of templates) {
    assert.deepEqual(problems(template), [], template.id)
  }
})

test("templates only use step types every plan can run", () => {
  for (const template of templates) {
    for (const node of template.graph.nodes) {
      assert.equal(
        nodeRegistry[node.data.type].plan,
        undefined,
        `${template.id}: ${node.data.title}`
      )
    }
  }
})

test("a template names what to fill in exactly when a required field is empty", () => {
  for (const template of templates) {
    const blanks = template.blanks ?? []
    assert.equal(Boolean(template.setup), blanks.length > 0, template.id)

    for (const { nodeId, field } of blanks) {
      const node = template.graph.nodes.find((item) => item.id === nodeId)
      assert.ok(node, `${template.id}: ${nodeId}`)
      const def = nodeRegistry[node.data.type].fields.find(
        (item) => item.key === field
      )
      assert.ok(def?.required, `${template.id}: ${nodeId}.${field}`)
      // The setup line points at the step by its title.
      assert.ok(template.setup.includes(node.data.title), template.id)
    }

    // A template that sends email always asks for the recipient.
    for (const node of template.graph.nodes) {
      if (node.data.type !== "send-email") continue
      assert.ok(
        blanks.some((b) => b.nodeId === node.id && b.field === "to"),
        template.id
      )
    }
  }
})

test("templates pass the AI builder's registry check unchanged", () => {
  for (const template of templates) {
    // With the blanks filled in, as the user would before running.
    const filled = {
      ...template.graph,
      nodes: template.graph.nodes.map((node) => ({
        ...node,
        data: {
          ...node.data,
          values: {
            ...node.data.values,
            ...Object.fromEntries(
              (template.blanks ?? [])
                .filter((blank) => blank.nodeId === node.id)
                .map((blank) => [blank.field, "someone@example.com"])
            ),
          },
        },
      })),
    }

    const { steps } = describeGraph(filled, nodeRegistry)
    const { graph, issues, change } = buildGraph({
      steps,
      catalog: nodeRegistry,
      current: filled,
      newId: () => assert.fail(`${template.id}: a step was not recognised`),
    })

    assert.deepEqual(issues, [], template.id)
    assert.equal(change.added + change.removed, 0, template.id)
    // Same steps and values (deepEqual ignores the order of the keys).
    assert.deepEqual(
      graph.nodes.map((node) => node.data),
      filled.nodes.map((node) => node.data),
      template.id
    )
    assert.deepEqual(
      graph.edges.map((edge) => [edge.source, edge.target]).sort(),
      filled.edges.map((edge) => [edge.source, edge.target]).sort(),
      template.id
    )
  }
})

test("templates are laid out left to right without overlapping steps", () => {
  for (const template of templates) {
    const { nodes, edges } = template.graph
    const byId = new Map(nodes.map((node) => [node.id, node]))

    for (const edge of edges) {
      assert.ok(
        byId.get(edge.target).position.x >=
          byId.get(edge.source).position.x + NODE_SIZE.width,
        `${template.id}: ${edge.id} doesn't run left to right`
      )
    }

    const boxes = nodes.map((node) => ({
      id: node.id,
      left: node.position.x,
      right: node.position.x + NODE_SIZE.width,
      top: node.position.y,
      bottom:
        node.position.y +
        estimateNodeHeight(nodeRegistry[node.data.type].fields.length),
    }))
    for (const a of boxes) {
      for (const b of boxes) {
        if (a.id >= b.id) continue
        const apart =
          a.right <= b.left ||
          b.right <= a.left ||
          a.bottom <= b.top ||
          b.bottom <= a.top
        assert.ok(apart, `${template.id}: ${a.id} overlaps ${b.id}`)
      }
    }
  }
})

test("the home page offers featured templates and a link to the gallery", async () => {
  const { readFile } = await import("node:fs/promises")
  const page = await readFile(
    new URL("../app/(dashboard)/page.tsx", import.meta.url),
    "utf8"
  )

  assert.match(page, /featuredTemplates\.map\(/)
  assert.match(page, /href="\/templates"/)
  assert.match(page, /New workflow/)
})
