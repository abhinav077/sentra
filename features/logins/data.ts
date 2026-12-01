import { and, asc, eq, isNull } from "drizzle-orm"

import { db } from "@/lib/db"
import { savedLogins, type SavedLogin } from "@/lib/db/schema"

// Database queries for saved logins. Every one is scoped by orgId.
//
// The password column holds ciphertext (lib/secrets.ts) and is write-only:
// only getLoginForRun reads it, and only the run-workflow task calls that.
// Everything else selects `listed`, which leaves it out.

// A saved login as the app may show it: no password, and whether a browser
// session is kept rather than where.
export type SavedLoginSummary = Omit<
  SavedLogin,
  "password" | "browserContextId"
> & { keepsSession: boolean }

const listed = {
  id: savedLogins.id,
  orgId: savedLogins.orgId,
  name: savedLogins.name,
  loginUrl: savedLogins.loginUrl,
  username: savedLogins.username,
  browserContextId: savedLogins.browserContextId,
  createdBy: savedLogins.createdBy,
  createdAt: savedLogins.createdAt,
  updatedAt: savedLogins.updatedAt,
  lastUsedAt: savedLogins.lastUsedAt,
}

function summarize({
  browserContextId,
  ...login
}: Omit<SavedLogin, "password">): SavedLoginSummary {
  return { ...login, keepsSession: browserContextId !== null }
}

function whereLogin(orgId: string, id: string) {
  return and(eq(savedLogins.orgId, orgId), eq(savedLogins.id, id))
}

export async function listLogins(orgId: string) {
  const rows = await db
    .select(listed)
    .from(savedLogins)
    .where(eq(savedLogins.orgId, orgId))
    .orderBy(asc(savedLogins.name))
  return rows.map(summarize)
}

// `password` is already encrypted by the caller (features/logins/manage.ts).
export async function insertLogin(
  login: Pick<
    typeof savedLogins.$inferInsert,
    "orgId" | "name" | "loginUrl" | "username" | "password" | "createdBy"
  >
) {
  const [row] = await db.insert(savedLogins).values(login).returning(listed)
  return summarize(row)
}

// Without `password`, the saved one is kept.
export async function updateLogin(
  orgId: string,
  id: string,
  changes: Pick<SavedLogin, "name" | "loginUrl" | "username"> &
    Partial<Pick<SavedLogin, "password" | "browserContextId">>
) {
  const [row] = await db
    .update(savedLogins)
    .set({ ...changes, updatedAt: new Date() })
    .where(whereLogin(orgId, id))
    .returning(listed)
  return row ? summarize(row) : undefined
}

// Returns where the deleted login's browser session was kept, so the caller
// can remove that too.
export async function deleteLogin(orgId: string, id: string) {
  const [row] = await db
    .delete(savedLogins)
    .where(whereLogin(orgId, id))
    .returning({ browserContextId: savedLogins.browserContextId })
  return row
}

// One login for server-side code, with where its browser session is kept
// (see parseSessionRef) and without the password.
export async function getLogin(orgId: string, id: string) {
  const [row] = await db
    .select(listed)
    .from(savedLogins)
    .where(whereLogin(orgId, id))
  return row
}

// Changes where a login's session is kept, but only if it is still what the
// caller last read (`expected`), so two runs starting together can't each
// store their own. Returns false when someone else got there first.
export async function setLoginSession(
  orgId: string,
  id: string,
  expected: string | null,
  next: string | null
) {
  const rows = await db
    .update(savedLogins)
    .set({ browserContextId: next })
    .where(
      and(
        whereLogin(orgId, id),
        expected === null
          ? isNull(savedLogins.browserContextId)
          : eq(savedLogins.browserContextId, expected)
      )
    )
    .returning({ id: savedLogins.id })
  return rows.length > 0
}

// For the Log in step only: the whole row, with the encrypted password.
// Never return this from a server action or pass it to a component.
export async function getLoginForRun(orgId: string, id: string) {
  const [row] = await db.select().from(savedLogins).where(whereLogin(orgId, id))
  return row
}

export async function markLoginUsed(orgId: string, id: string) {
  await db
    .update(savedLogins)
    .set({ lastUsedAt: new Date() })
    .where(whereLogin(orgId, id))
}
