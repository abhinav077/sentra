"use client"

export type WorkflowDialogProps = {
  workflowId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

// Opened from the workflow's "..." menu.
export function VersionsDialog(props: WorkflowDialogProps) {
  void props
  return null
}
