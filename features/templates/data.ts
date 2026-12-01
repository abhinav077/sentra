import { createWorkflow } from "@/features/workflows/data"
import { getTemplate } from "./templates"

// Copies a template into a new workflow of the org. Returns undefined when
// there is no such template.
export async function createWorkflowFromTemplate(
  orgId: string,
  templateId: string
) {
  const template = getTemplate(templateId)
  if (!template) return undefined

  const [workflow] = await createWorkflow(orgId, template.name, template.graph)
  return workflow
}
