// Ready-made workflows for the templates gallery. Each one is a complete
// graph that is copied into a new workflow when someone picks it.
//
// Imports use a .ts extension so the unit test can load this file directly
// and check every template against the node registry.

import {
  serializeExtractFields,
  type ExtractField,
} from "../workflows/lib/extract-fields.ts"
import {
  estimateNodeHeight,
  layoutColumns,
  NODE_SIZE,
} from "../workflows/lib/layout.ts"
import {
  nodeRegistry,
  type NodeType,
} from "../workflows/nodes/nodes-registery.ts"
import type { WorkflowGraph } from "../workflows/nodes/workflow-graph"

export const TEMPLATE_CATEGORIES = [
  "Collect data",
  "News and digests",
  "Research",
  "Everyday",
] as const

export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number]

export type Template = {
  id: string
  name: string
  // One line for the gallery card.
  description: string
  category: TemplateCategory
  // What has to be changed before the first run. Without it, the template
  // runs as it is.
  setup?: string
  // The required fields left empty on purpose, for `setup` to be filled in.
  blanks?: { nodeId: string; field: string }[]
  // Also offered on the home page.
  featured?: boolean
  graph: WorkflowGraph
}

type TemplateStep = {
  id: string
  type: Exclude<NodeType, "start">
  title: string
  // The steps this one runs after. Without it, the step listed before it
  // (the trigger for the first step).
  after?: string[]
  values?: Record<string, string>
  // A typed Extract's columns.
  fields?: ExtractField[]
}

const TRIGGER_ID = "start"

// Turns a list of steps into a graph: wires each step to the ones it runs
// after and lays everything out from left to right.
function graphOf(steps: TemplateStep[]): WorkflowGraph {
  const trigger = nodeRegistry.start
  const nodes: WorkflowGraph["nodes"] = [
    {
      id: TRIGGER_ID,
      type: "step",
      position: { x: 0, y: 0 },
      data: {
        type: "start",
        kind: trigger.kind,
        title: trigger.label,
        values: {},
      },
    },
    ...steps.map((step) => ({
      id: step.id,
      type: "step" as const,
      position: { x: 0, y: 0 },
      data: {
        type: step.type,
        kind: nodeRegistry[step.type].kind,
        title: step.title,
        values: {
          ...step.values,
          ...(step.fields
            ? { fields: serializeExtractFields(step.fields) }
            : {}),
        },
      },
    })),
  ]

  const edges: WorkflowGraph["edges"] = steps.flatMap((step, index) =>
    (step.after ?? [index === 0 ? TRIGGER_ID : steps[index - 1].id]).map(
      (source) => ({
        id: `${source}->${step.id}`,
        source,
        target: step.id,
        type: "workflow",
      })
    )
  )

  const positions = layoutColumns(
    nodes.map((node, index) => ({
      id: node.id,
      y: index,
      width: NODE_SIZE.width,
      height: estimateNodeHeight(nodeRegistry[node.data.type].fields.length),
    })),
    edges
  )

  return {
    nodes: nodes.map((node) => ({
      ...node,
      position: positions.get(node.id) ?? node.position,
    })),
    edges,
  }
}

export const templates: Template[] = [
  {
    id: "book-prices",
    name: "Book prices",
    description:
      "Collects the title, price, stock and link of every book on a shop's front page, as a table you can download.",
    category: "Collect data",
    featured: true,
    graph: graphOf([
      {
        id: "open-shop",
        type: "open-url",
        title: "Open the shop",
        values: { url: "https://books.toscrape.com" },
      },
      {
        id: "books",
        type: "extract",
        title: "Books",
        values: {
          instruction:
            "Every book shown on the page. Give the price as a number without the currency sign.",
        },
        fields: [
          { name: "Title", type: "text" },
          { name: "Price", type: "number" },
          { name: "In stock", type: "boolean" },
          { name: "Link", type: "url" },
        ],
      },
    ]),
  },
  {
    id: "quotes-two-pages",
    name: "Quotes from two pages",
    description:
      "Reads the quotes on a page, clicks Next, reads the second page and groups everything by author.",
    category: "Collect data",
    graph: graphOf([
      {
        id: "open-quotes",
        type: "open-url",
        title: "Open the quotes site",
        values: { url: "https://quotes.toscrape.com" },
      },
      {
        id: "page-1",
        type: "extract",
        title: "Page 1 quotes",
        values: { instruction: "Every quote on the page with its author." },
        fields: [
          { name: "Quote", type: "text" },
          { name: "Author", type: "text" },
        ],
      },
      {
        id: "next-page",
        type: "act",
        title: "Go to page 2",
        values: {
          instruction: "Click the Next button at the bottom of the page",
        },
      },
      {
        id: "page-2",
        type: "extract",
        title: "Page 2 quotes",
        values: { instruction: "Every quote on the page with its author." },
        fields: [
          { name: "Quote", type: "text" },
          { name: "Author", type: "text" },
        ],
      },
      {
        id: "by-author",
        type: "transform",
        title: "Group by author",
        values: {
          input:
            "Page 1:\n{{Page 1 quotes.extraction}}\n\nPage 2:\n{{Page 2 quotes.extraction}}",
          instruction:
            "List each author once, followed by their quotes. Put the authors with the most quotes first, and end with the total number of quotes.",
        },
      },
    ]),
  },
  {
    id: "job-listings",
    name: "Filter a job board",
    description:
      "Collects the listings from a practice job board and keeps only the Python jobs.",
    category: "Collect data",
    graph: graphOf([
      {
        id: "open-jobs",
        type: "open-url",
        title: "Open the job board",
        values: { url: "https://realpython.github.io/fake-jobs/" },
      },
      {
        id: "jobs",
        type: "extract",
        title: "Jobs",
        values: { instruction: "The first 20 job listings on the page." },
        fields: [
          { name: "Job title", type: "text" },
          { name: "Company", type: "text" },
          { name: "Location", type: "text" },
          { name: "Date posted", type: "text" },
        ],
      },
      {
        id: "python-jobs",
        type: "transform",
        title: "Python jobs",
        values: {
          input: "{{Jobs.extraction}}",
          instruction:
            "Keep only the jobs with Python in the title. Write one line per job: the title, the company and the location. If there are none, say so.",
        },
      },
    ]),
  },
  {
    id: "exchange-rates",
    name: "Exchange rates",
    description:
      "Reads today's rates for the US dollar against ten major currencies into a table.",
    category: "Collect data",
    graph: graphOf([
      {
        id: "open-rates",
        type: "open-url",
        title: "Open the rates table",
        values: { url: "https://www.x-rates.com/table/?from=USD&amount=1" },
      },
      {
        id: "rates",
        type: "extract",
        title: "Rates",
        values: {
          instruction:
            "The first 10 rows of the main exchange rates table: the currency's name and how much of it one US dollar buys.",
        },
        fields: [
          { name: "Currency", type: "text" },
          { name: "Rate for 1 USD", type: "number" },
        ],
      },
    ]),
  },
  {
    id: "hacker-news-digest",
    name: "Hacker News digest",
    description:
      "Collects the top ten stories on Hacker News and writes a short digest of what is worth reading.",
    category: "News and digests",
    featured: true,
    graph: graphOf([
      {
        id: "open-hn",
        type: "open-url",
        title: "Open Hacker News",
        values: { url: "https://news.ycombinator.com" },
      },
      {
        id: "top-stories",
        type: "extract",
        title: "Top stories",
        values: { instruction: "The first 10 stories on the page." },
        fields: [
          { name: "Title", type: "text" },
          { name: "Link", type: "url" },
          { name: "Points", type: "number" },
          { name: "Comments", type: "number" },
        ],
      },
      {
        id: "digest",
        type: "transform",
        title: "Digest",
        values: {
          input: "{{Top stories.extraction}}",
          instruction:
            "Write a short digest: one line per story with its title and why it might be interesting. Finish with the one story most worth reading and why.",
        },
      },
    ]),
  },
  {
    id: "github-trending-email",
    name: "GitHub trending by email",
    description:
      "Collects today's trending repositories, writes a summary and a top pick, and emails both to you.",
    category: "News and digests",
    setup: "Add your email address to the “Email the digest” step.",
    blanks: [{ nodeId: "email-digest", field: "to" }],
    graph: graphOf([
      {
        id: "open-trending",
        type: "open-url",
        title: "Open GitHub trending",
        values: { url: "https://github.com/trending" },
      },
      {
        id: "repositories",
        type: "extract",
        title: "Trending repositories",
        values: { instruction: "The first 10 repositories in the list." },
        fields: [
          { name: "Repository", type: "text" },
          { name: "Description", type: "text" },
          { name: "Language", type: "text" },
          { name: "Stars today", type: "number" },
          { name: "Link", type: "url" },
        ],
      },
      {
        id: "summary",
        type: "transform",
        title: "Summary",
        values: {
          input: "{{Trending repositories.extraction}}",
          instruction:
            "Write a plain-text summary of these repositories: one line each with the name, what it does and how many stars it gained today.",
        },
      },
      {
        id: "top-pick",
        type: "transform",
        title: "Top pick",
        after: ["repositories"],
        values: {
          input: "{{Trending repositories.extraction}}",
          instruction:
            "Pick the one repository a web developer should look at first. Give its name and link, and explain why in two sentences.",
        },
      },
      {
        id: "email-digest",
        type: "send-email",
        title: "Email the digest",
        after: ["summary", "top-pick"],
        values: {
          subject: "Trending on GitHub today",
          body: "Top pick\n{{Top pick.text}}\n\nAll ten\n{{Summary.text}}",
        },
      },
    ]),
  },
  {
    id: "wikipedia-explainer",
    name: "Explain a Wikipedia article",
    description:
      "Reads the introduction of an article and explains it in five plain bullet points. Swap in any article's address.",
    category: "Research",
    graph: graphOf([
      {
        id: "open-article",
        type: "open-url",
        title: "Open the article",
        values: { url: "https://en.wikipedia.org/wiki/Web_scraping" },
      },
      {
        id: "intro",
        type: "extract",
        title: "Article intro",
        values: {
          instruction:
            "The article's title and its introduction: the paragraphs before the first section heading.",
        },
      },
      {
        id: "explain",
        type: "transform",
        title: "Plain summary",
        values: {
          input: "{{Article intro.extraction}}",
          instruction:
            "Explain this to someone new to the topic in five short bullet points, without jargon.",
        },
      },
    ]),
  },
  {
    id: "wikipedia-lookup",
    name: "Look someone up",
    description:
      "Searches Wikipedia for a person and collects the key facts from their page. Change the name to anyone you like.",
    category: "Research",
    graph: graphOf([
      {
        id: "open-wikipedia",
        type: "open-url",
        title: "Open Wikipedia",
        values: { url: "https://en.wikipedia.org/wiki/Main_Page" },
      },
      {
        id: "type-name",
        type: "act",
        title: "Type the name",
        values: { instruction: "Type Ada Lovelace into the search box" },
      },
      {
        id: "search",
        type: "act",
        title: "Search",
        values: { instruction: "Press Enter" },
      },
      {
        id: "facts",
        type: "extract",
        title: "Key facts",
        values: {
          instruction:
            "The facts in the summary box beside the article, such as born, died and known for.",
        },
        fields: [
          { name: "Fact", type: "text" },
          { name: "Value", type: "text" },
        ],
      },
    ]),
  },
  {
    id: "site-sections",
    name: "List a site's sections",
    description:
      "Finds every category link in a shop's menu, without clicking anything, and lists them in order.",
    category: "Research",
    graph: graphOf([
      {
        id: "open-site",
        type: "open-url",
        title: "Open the site",
        values: { url: "https://books.toscrape.com" },
      },
      {
        id: "find-categories",
        type: "observe",
        title: "Find categories",
        values: { instruction: "Find every category link in the sidebar" },
      },
      {
        id: "category-list",
        type: "transform",
        title: "Category list",
        values: {
          input: "{{Find categories.actions}}",
          instruction:
            "List the category names in alphabetical order, one per line, and say how many there are.",
        },
      },
    ]),
  },
  {
    id: "weather-today",
    name: "Today's weather",
    description:
      "Reads the forecast for a city and tells you in two sentences what to expect. Change London in the address to your city.",
    category: "Everyday",
    featured: true,
    graph: graphOf([
      {
        id: "open-forecast",
        type: "open-url",
        title: "Open the forecast",
        values: { url: "https://wttr.in/London" },
      },
      {
        id: "forecast",
        type: "extract",
        title: "Forecast",
        values: {
          instruction:
            "The place, the temperature right now, what the sky is like, the wind, and the forecast for the rest of today.",
        },
      },
      {
        id: "what-to-expect",
        type: "transform",
        title: "What to expect",
        values: {
          input: "{{Forecast.extraction}}",
          instruction:
            "In two sentences, say what the weather is like today and whether to take an umbrella or a jacket.",
        },
      },
    ]),
  },
]

export function getTemplate(id: string) {
  return templates.find((template) => template.id === id)
}

export const featuredTemplates = templates.filter(
  (template) => template.featured
)
