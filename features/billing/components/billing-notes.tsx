import { Info, Lock, TriangleAlert } from "lucide-react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"

// What the billing page shows in place of the plan picker when the plan
// can't be changed from here.

export function BillingOffNote() {
  return (
    <Alert>
      <Info />
      <AlertTitle>Billing isn&apos;t switched on yet</AlertTitle>
      <AlertDescription>
        Plans can&apos;t be bought or changed here until it is. Organizations
        stay on the Free plan until then.
      </AlertDescription>
    </Alert>
  )
}

export function BillingUnknownNote() {
  return (
    <Alert>
      <TriangleAlert />
      <AlertTitle>We couldn&apos;t check your subscription</AlertTitle>
      <AlertDescription>
        The billing service didn&apos;t answer, so the plan shown here may be
        out of date. Reload the page to try again.
      </AlertDescription>
    </Alert>
  )
}

export function AdminsOnlyNote() {
  return (
    <Alert>
      <Lock />
      <AlertTitle>Only admins can change the plan</AlertTitle>
      <AlertDescription>
        Ask an admin of this organization to upgrade or to manage the
        subscription.
      </AlertDescription>
    </Alert>
  )
}
