import assert from "node:assert/strict"
import test from "node:test"

import {
  getReferences,
  resolveTemplate,
} from "../features/workflows/lib/execution.ts"
import {
  cleanInputName,
  findRunInputs,
  inputNameProblem,
  inputsForRun,
  MAX_INPUT_VALUE_LENGTH,
  MAX_RUN_INPUTS,
  parseRunInputs,
  resolveRunInputs,
  runInputOutputs,
  serializeRunInputs,
} from "../features/workflows/lib/run-inputs.ts"

const input = (name, defaultValue = "", required = false) => ({
  name,
  defaultValue,
  required,
})

test("run inputs survive a round trip and bad input is dropped", () => {
  const inputs = [input("search_term", "shoes", true), input("city")]
  assert.deepEqual(parseRunInputs(serializeRunInputs(inputs)), inputs)
  assert.equal(serializeRunInputs([]), "")

  assert.deepEqual(parseRunInputs(undefined), [])
  assert.deepEqual(parseRunInputs("not json"), [])
  assert.deepEqual(parseRunInputs('{"name":"x"}'), [])
  assert.deepEqual(
    parseRunInputs(
      JSON.stringify([
        { name: "term", defaultValue: 7, required: "yes" },
        { name: "" },
        { name: "has space" },
        { name: "term", defaultValue: "again" },
        { name: "startedAt" },
        { defaultValue: "no name" },
        "text",
        null,
        { name: "limit", defaultValue: "10", required: true },
      ])
    ),
    [input("term"), input("limit", "10", true)]
  )
})

test("rows still being typed are kept for the editor", () => {
  const typed = JSON.stringify([input(""), input("term"), input("term")])
  assert.deepEqual(parseRunInputs(typed, { keepBlank: true }), [
    input(""),
    input("term"),
    input("term"),
  ])
  assert.deepEqual(parseRunInputs(typed), [input("term")])
})

test("the number of inputs and the length of a default are capped", () => {
  const many = Array.from({ length: 30 }, (_, index) => input(`in_${index}`))
  assert.equal(parseRunInputs(JSON.stringify(many)).length, MAX_RUN_INPUTS)

  const [long] = parseRunInputs(
    JSON.stringify([input("a", "x".repeat(MAX_INPUT_VALUE_LENGTH + 50))])
  )
  assert.equal(long.defaultValue.length, MAX_INPUT_VALUE_LENGTH)
})

test("typed names become names a reference can use", () => {
  assert.equal(cleanInputName("Search term"), "Search_term")
  assert.equal(cleanInputName("max-price ($)"), "max_price_")
  assert.equal(cleanInputName("x".repeat(100)).length, 40)

  assert.equal(inputNameProblem("search_term"), undefined)
  assert.equal(inputNameProblem(""), undefined)
  assert.match(inputNameProblem("a b"), /letters, numbers/)
  assert.match(inputNameProblem("startedAt"), /Start step/)
  assert.match(inputNameProblem("term", ["city", "term"]), /already used/)
})

test("an input can be referenced as {{Start.<name>}}", () => {
  const [{ name }] = parseRunInputs(JSON.stringify([input("search_term")]))
  const template = `Search for {{Start.${name}}}`
  assert.deepEqual(getReferences(template), [{ title: "Start", key: name }])
  assert.equal(
    resolveTemplate(template, new Map([["Start", { [name]: "red shoes" }]])),
    "Search for red shoes"
  )
  assert.deepEqual(
    runInputOutputs(JSON.stringify([input("search_term"), input("bad name")])),
    [{ key: "search_term", label: "search_term" }]
  )
})

test("a run gets the given values, defaults for the rest, and nothing else", () => {
  const defined = [
    input("term", "shoes", true),
    input("city"),
    input("limit", "10"),
  ]
  assert.deepEqual(
    resolveRunInputs(defined, { term: "boots", limit: 5, extra: "dropped" }),
    { ok: true, inputs: { term: "boots", city: "", limit: "5" } }
  )
  // Nothing given: every default applies.
  assert.deepEqual(resolveRunInputs(defined, undefined), {
    ok: true,
    inputs: { term: "shoes", city: "", limit: "10" },
  })
  // null means "not given"; a blank value is kept, which clears a default.
  assert.deepEqual(resolveRunInputs(defined, { term: null, limit: "" }), {
    ok: true,
    inputs: { term: "shoes", city: "", limit: "" },
  })
  assert.equal(resolveRunInputs(defined, { term: "  " }).ok, false)
  // Anything that isn't a plain object counts as no values.
  assert.equal(resolveRunInputs(defined, ["boots"]).ok, true)
  assert.equal(resolveRunInputs(defined, "boots").ok, true)
  // Other JSON values are passed on as text.
  assert.deepEqual(
    resolveRunInputs([input("flag"), input("tags")], {
      flag: true,
      tags: ["a", "b"],
    }),
    { ok: true, inputs: { flag: "true", tags: '["a","b"]' } }
  )
  // With no inputs defined, a run never gets any.
  assert.deepEqual(resolveRunInputs([], { term: "boots" }), {
    ok: true,
    inputs: {},
  })
})

test("a missing required input or an overlong value stops the run", () => {
  const defined = [input("term", "", true), input("city", "", true)]
  const missing = resolveRunInputs(defined, { city: "Pune" })
  assert.equal(missing.ok, false)
  assert.deepEqual(Object.keys(missing.problems), ["term"])
  assert.equal(missing.message, 'This workflow needs a value for "term".')

  const both = resolveRunInputs(defined, {})
  assert.equal(both.message, 'This workflow needs a value for "term", "city".')

  const long = resolveRunInputs([input("note")], {
    note: "x".repeat(MAX_INPUT_VALUE_LENGTH + 1),
  })
  assert.equal(long.ok, false)
  assert.match(long.message, /"note" is longer than 2000 characters/)

  // "__proto__" and friends in a request body are just unknown names.
  assert.deepEqual(
    resolveRunInputs([input("constructor")], JSON.parse('{"__proto__":"x"}')),
    { ok: true, inputs: { constructor: "" } }
  )
})

test("inputs are read from the workflow's Start step", () => {
  const graph = {
    nodes: [
      {
        data: {
          kind: "trigger",
          values: { inputs: JSON.stringify([input("term", "", true)]) },
        },
      },
      { data: { kind: "action", values: { url: "https://example.com" } } },
    ],
  }
  assert.deepEqual(findRunInputs(graph), [input("term", "", true)])
  assert.deepEqual(inputsForRun(graph, { term: "boots" }), {
    ok: true,
    inputs: { term: "boots" },
  })
  assert.equal(inputsForRun(graph).ok, false)

  const plain = { nodes: [{ data: { kind: "trigger", values: {} } }] }
  assert.deepEqual(findRunInputs(plain), [])
  assert.deepEqual(inputsForRun(plain, { anything: 1 }), {
    ok: true,
    inputs: {},
  })
})

test("the AI builder's reference check accepts the Start step's inputs", async () => {
  const { buildGraph } =
    await import("../features/workflows/lib/ai-workflow.ts")
  const catalog = {
    start: {
      kind: "trigger",
      label: "Start",
      description: "",
      fields: [{ key: "inputs", label: "Inputs", input: "inputs" }],
      outputs: [{ key: "startedAt", label: "Started at" }],
    },
    "open-url": {
      kind: "action",
      label: "Open URL",
      description: "",
      fields: [{ key: "url", label: "URL", required: true }],
      outputs: [{ key: "url", label: "URL" }],
    },
  }
  const current = {
    nodes: [
      {
        id: "t",
        type: "step",
        position: { x: 0, y: 0 },
        data: {
          type: "start",
          kind: "trigger",
          title: "Start",
          values: { inputs: JSON.stringify([input("site", "example.com")]) },
        },
      },
    ],
    edges: [],
  }
  const build = (url) =>
    buildGraph({
      steps: [
        {
          id: "n1",
          type: "open-url",
          title: "Open",
          after: ["start"],
          values: { url },
        },
      ],
      catalog,
      current,
      newId: () => "new-1",
    })

  const good = build("https://{{Start.site}}/?t={{Start.startedAt}}")
  assert.deepEqual(good.issues, [])
  // The Start step keeps its inputs through an AI edit.
  assert.equal(
    good.graph.nodes[0].data.values.inputs,
    current.nodes[0].data.values.inputs
  )

  const bad = build("https://{{Start.typo}}")
  assert.equal(bad.issues.length, 1)
  assert.match(bad.issues[0], /"Start" has no output "typo"/)
})
