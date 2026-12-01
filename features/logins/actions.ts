"use server"

import { auth } from "@clerk/nextjs/server"
import { revalidatePath } from "next/cache"

import { listLogins, type SavedLoginSummary } from "./data"
import { isUuid, type LoginInput } from "./lib/logins"
import {
  addLogin,
  editLogin,
  forgetLoginSession,
  removeLogin,
  type LoginActionResult,
  type LoginResult,
} from "./manage"

async function requireOrgUser() {
  const { orgId, userId } = await auth()

  if (!orgId || !userId) {
    throw new Error("No active organization")
  }

  return { orgId, userId }
}

// A server action can be called with anything, so read the form as strings.
function readInput(input: LoginInput): LoginInput {
  const text = (value: unknown) => (typeof value === "string" ? value : "")
  return {
    name: text(input?.name),
    loginUrl: text(input?.loginUrl),
    username: text(input?.username),
    password: text(input?.password),
  }
}

const NOT_FOUND = {
  ok: false as const,
  message: "This saved login no longer exists.",
}

// The org's saved logins, for the Log in step's picker. No passwords.
export async function listLoginsAction(): Promise<SavedLoginSummary[]> {
  const { orgId } = await requireOrgUser()
  return listLogins(orgId)
}

export async function createLoginAction(
  input: LoginInput
): Promise<LoginResult> {
  const { orgId, userId } = await requireOrgUser()
  const result = await addLogin(orgId, userId, readInput(input))
  if (result.ok) revalidatePath("/logins")
  return result
}

export async function updateLoginAction(
  id: string,
  input: LoginInput
): Promise<LoginResult> {
  const { orgId } = await requireOrgUser()
  if (!isUuid(id)) return NOT_FOUND
  const result = await editLogin(orgId, id, readInput(input))
  if (result.ok) revalidatePath("/logins")
  return result
}

export async function deleteLoginAction(
  id: string
): Promise<LoginActionResult> {
  const { orgId } = await requireOrgUser()
  if (!isUuid(id)) return NOT_FOUND
  const result = await removeLogin(orgId, id)
  if (result.ok) revalidatePath("/logins")
  return result
}

export async function forgetLoginSessionAction(
  id: string
): Promise<LoginActionResult> {
  const { orgId } = await requireOrgUser()
  if (!isUuid(id)) return NOT_FOUND
  const result = await forgetLoginSession(orgId, id)
  if (result.ok) revalidatePath("/logins")
  return result
}
