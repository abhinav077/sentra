import { auth } from "@clerk/nextjs/server"
import { notFound } from "next/navigation"

import { LoginsView } from "@/features/logins/components/logins-view"
import { listLogins } from "@/features/logins/data"

export default async function LoginsPage() {
  const { orgId } = await auth()

  if (!orgId) {
    notFound()
  }

  return <LoginsView logins={await listLogins(orgId)} />
}
