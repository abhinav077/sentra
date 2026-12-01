import assert from "node:assert/strict"
import test from "node:test"

import {
  extractColumns,
  fieldKey,
  isTable,
  parseExtractFields,
  serializeExtractFields,
  toCsv,
} from "../features/workflows/lib/extract-fields.ts"

test("extract fields survive a round trip and bad input is dropped", () => {
  const fields = [
    { name: "Title", type: "text" },
    { name: "Price", type: "number" },
  ]
  assert.deepEqual(parseExtractFields(serializeExtractFields(fields)), fields)
  assert.equal(serializeExtractFields([]), "")

  assert.deepEqual(parseExtractFields(undefined), [])
  assert.deepEqual(parseExtractFields("not json"), [])
  assert.deepEqual(parseExtractFields('{"name":"x"}'), [])
  assert.deepEqual(
    parseExtractFields(
      '[{"name":" Link ","type":"url"},{"name":"","type":"text"},{"name":"In stock","type":"??"},7]'
    ),
    [
      { name: "Link", type: "url" },
      { name: "In stock", type: "text" },
    ]
  )
})

test("rows still being typed are kept for the editor", () => {
  assert.deepEqual(
    parseExtractFields('[{"name":"","type":"number"}]', { keepBlank: true }),
    [{ name: "", type: "number" }]
  )
})

test("field names become unique row keys", () => {
  assert.equal(fieldKey("Product name"), "product_name")
  assert.equal(fieldKey("  Price ($) "), "price")
  assert.equal(fieldKey("2nd author"), "field_2nd_author")
  assert.equal(fieldKey("???"), "field")

  assert.deepEqual(
    extractColumns([
      { name: "Price", type: "number" },
      { name: "price", type: "text" },
      { name: " ", type: "text" },
      { name: "Link", type: "url" },
    ]).map((column) => column.key),
    ["price", "link"]
  )
})

test("only a non-empty list of objects is a table", () => {
  assert.equal(isTable([{ a: 1 }, { a: 2 }]), true)
  assert.equal(isTable([]), false)
  assert.equal(isTable(["a", "b"]), false)
  assert.equal(isTable([{ a: 1 }, [2]]), false)
  assert.equal(isTable("text"), false)
})

test("CSV quotes what needs quoting and defuses formulas", () => {
  const csv = toCsv([
    { title: 'A "quoted", title', price: 12.5, in_stock: true },
    { title: "=SUM(A1)", price: null, note: "two\nlines" },
  ])
  assert.equal(
    csv,
    [
      "title,price,in_stock,note",
      '"A ""quoted"", title",12.5,true,',
      "'=SUM(A1),,,\"two\nlines\"",
    ].join("\r\n")
  )
})
