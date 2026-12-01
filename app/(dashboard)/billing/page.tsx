import { auth } from "@clerk/nextjs/server"
import { Check, Minus } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Progress } from "@/components/ui/progress"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  planComparison,
  planPrice,
  planSummary,
  usagePercent,
  usageText,
  type PlanValue,
} from "@/features/billing/comparison"
import {
  AdminsOnlyNote,
  BillingOffNote,
  BillingUnknownNote,
} from "@/features/billing/components/billing-notes"
import {
  PlanPicker,
  UsageSync,
} from "@/features/billing/components/plan-picker"
import { PLAN_LABELS, PLAN_LIMITS, type Plan } from "@/features/billing/plans"
import {
  countRunsToday,
  getOrgBilling,
  getOrgPlan,
} from "@/features/billing/server"
import { cn } from "@/lib/utils"

const plans: Plan[] = ["free", "pro"]

// A cell of the comparison: text, or a tick / dash for a feature.
function Value({ value }: { value: PlanValue }) {
  if (typeof value === "string") return value
  return value ? (
    <>
      <Check className="size-4" aria-hidden />
      <span className="sr-only">Included</span>
    </>
  ) : (
    <>
      <Minus className="size-4 text-muted-foreground" aria-hidden />
      <span className="sr-only">Not included</span>
    </>
  )
}

export default async function BillingPage() {
  const { orgId, has } = await auth()

  if (!orgId) {
    return (
      <main className="p-6 pl-16 md:pl-6">
        <h1 className="text-lg font-semibold">Billing</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Choose an organization to see its plan.
        </p>
      </main>
    )
  }

  // Ask Clerk first (not the cached answer), so a plan bought a moment ago
  // shows up; getOrgPlan then reads what that just stored.
  const [billing, runsToday] = await Promise.all([
    getOrgBilling(orgId),
    countRunsToday(orgId).catch(() => undefined),
  ])
  const plan = await getOrgPlan(orgId)
  const limits = PLAN_LIMITS[plan]
  const isAdmin = has({ role: "org:admin" })
  const full = runsToday !== undefined && runsToday >= limits.runsPerDay

  return (
    <main className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-8 p-6 pl-16 md:pl-6">
        {runsToday !== undefined && (
          <UsageSync orgId={orgId} usage={{ plan, limits, runsToday }} />
        )}

        <header>
          <h1 className="text-lg font-semibold">Billing</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Your organization&apos;s plan and what it has used today.
          </p>
        </header>

        <section className="grid gap-4 md:grid-cols-2">
          <Card>
            <CardHeader>
              <CardDescription>Current plan</CardDescription>
              <CardTitle className="flex items-baseline gap-2 text-2xl">
                {PLAN_LABELS[plan]}
                <span className="text-sm font-normal text-muted-foreground">
                  {planPrice(plan)}
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2 text-sm text-muted-foreground">
              <p>{planSummary(plan)}</p>
              {billing.devPlan && (
                <p className="text-xs">
                  This machine sets <code>DEV_PLAN={billing.devPlan}</code>, so
                  every organization is treated as {PLAN_LABELS[plan]} here. It
                  has no effect in production.
                </p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardDescription>Today</CardDescription>
              <CardTitle
                className={cn(
                  "text-2xl tabular-nums",
                  full && "text-destructive"
                )}
              >
                {runsToday === undefined
                  ? "Not available"
                  : usageText(runsToday, limits.runsPerDay)}
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2 text-sm text-muted-foreground">
              {runsToday !== undefined && (
                <Progress
                  value={usagePercent(runsToday, limits.runsPerDay)}
                  aria-hidden
                  className={cn(
                    "h-1.5",
                    full && "[&>[data-slot=progress-indicator]]:bg-destructive"
                  )}
                />
              )}
              <p>
                {runsToday === undefined
                  ? "Today's runs couldn't be counted. Reload the page to try again."
                  : "Runs from the Run button, schedules and webhooks all count. The count starts again at midnight UTC."}
              </p>
            </CardContent>
          </Card>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="text-sm font-semibold">Compare plans</h2>
          <Card className="py-0">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="w-1/2 px-4">
                    <span className="sr-only">Limit</span>
                  </TableHead>
                  {plans.map((name) => (
                    <TableHead key={name} className="w-1/4 px-4">
                      <span className="flex items-center gap-2">
                        {PLAN_LABELS[name]}
                        {name === plan && (
                          <Badge variant="secondary">Your plan</Badge>
                        )}
                      </span>
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {planComparison().map((row) => (
                  <TableRow key={row.label} className="hover:bg-transparent">
                    <TableCell className="px-4 text-muted-foreground">
                      {row.label}
                    </TableCell>
                    {plans.map((name) => (
                      <TableCell
                        key={name}
                        className={cn(
                          "px-4 tabular-nums",
                          name === plan && "font-medium"
                        )}
                      >
                        <Value value={row[name]} />
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="text-sm font-semibold">
            {billing.status !== "on"
              ? "Change plan"
              : plan === "pro"
                ? "Manage your plan"
                : "Upgrade to Pro"}
          </h2>
          {billing.status === "off" ? (
            <BillingOffNote />
          ) : billing.status === "unknown" ? (
            <BillingUnknownNote />
          ) : isAdmin ? (
            <PlanPicker />
          ) : (
            <AdminsOnlyNote />
          )}
        </section>
      </div>
    </main>
  )
}
