"use server"

import { auth } from "@clerk/nextjs/server"
import { revalidatePath } from "next/cache"

import { createWorkflowFromTemplate } from "./data"

export type UseTemplateResult =
  { ok: true; workflowId: string } | { ok: false; message: string }

// "Use template": creates a workflow from the template in the active org.
// The client opens it once this resolves (a redirect() from here would show
// up as an error in the caller's try/catch).
export async function createWorkflowFromTemplateAction(
  templateId: string
): Promise<UseTemplateResult> {
  const { orgId } = await auth()
  if (!orgId) {
    return { ok: false, message: "Choose an organization first." }
  }

  const workflow = await createWorkflowFromTemplate(orgId, templateId)
  if (!workflow) {
    return { ok: false, message: "That template is no longer available." }
  }

  // The sidebar lists the org's workflows on every dashboard page.
  revalidatePath("/", "layout")
  return { ok: true, workflowId: workflow.id }
}
