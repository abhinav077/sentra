"use client"

import Link from "next/link"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { refreshUsage } from "@/hooks/use-pro-plan"

// One toast at a time: pressing Run again replaces it.
const TOAST_ID = "run-limit"

// Tells the user a run was stopped by a limit rather than by the workflow
// itself. `message` comes from the server and says what the limit is; with
// `upgrade`, the Pro plan would have allowed the run, so offer it.
export function showRunLimit(message: string | undefined, upgrade = false) {
  // The meter may be behind (a teammate's runs, a schedule).
  void refreshUsage()

  toast.error(upgrade ? "Plan limit reached" : "Limit reached", {
    id: TOAST_ID,
    description: message ?? "This run can't start right now.",
    duration: 12_000,
    action: upgrade ? (
      <Button asChild size="sm" className="ml-auto shrink-0">
        <Link href="/billing" onClick={() => toast.dismiss(TOAST_ID)}>
          Upgrade
        </Link>
      </Button>
    ) : undefined,
  })
}
