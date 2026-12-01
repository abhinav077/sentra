"use client"

import { ExternalLink } from "lucide-react"
import Link from "next/link"

import { Button } from "@/components/ui/button"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { loginSite } from "@/features/logins/lib/logins"
import { useSavedLogins } from "@/features/logins/use-saved-logins"

// Opens in another tab so the editor stays where it is; the picker reloads
// the list when this tab gets focus again.
function ManageLink({ label = "Manage saved logins" }: { label?: string }) {
  return (
    <Link
      href="/logins"
      target="_blank"
      className="inline-flex w-fit items-center gap-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
    >
      {label}
      <ExternalLink className="size-3" />
    </Link>
  )
}

// Picks one of the org's saved logins (field.input === "login"). The stored
// value is the saved login's ID: the step never holds a username or password.
export function LoginInput({
  id,
  value,
  onChange,
}: {
  id: string
  value: string
  onChange: (value: string) => void
}) {
  const { logins, status, reload } = useSavedLogins({ watch: true })

  if (!logins) {
    return status === "failed" ? (
      <div className="flex flex-col items-start gap-1.5 text-xs text-muted-foreground">
        Your saved logins couldn&apos;t be loaded.
        <Button type="button" size="xs" variant="outline" onClick={reload}>
          Try again
        </Button>
      </div>
    ) : (
      <NativeSelect id={id} className="w-full" disabled value="">
        <NativeSelectOption value="">Loading saved logins…</NativeSelectOption>
      </NativeSelect>
    )
  }

  // The login this step used was deleted (or belongs to another workspace).
  const missing = value !== "" && !logins.some((login) => login.id === value)

  if (logins.length === 0) {
    return (
      <div className="flex flex-col gap-1.5 rounded-lg border border-dashed p-2.5 text-xs text-muted-foreground">
        {missing
          ? "The saved login this step used no longer exists, and there are no others yet."
          : "You haven't saved any logins yet. Add one, then pick it here."}
        <ManageLink label="Add a saved login" />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-1.5">
      <NativeSelect
        id={id}
        className="w-full"
        value={value}
        aria-invalid={missing}
        onChange={(event) => onChange(event.target.value)}
      >
        <NativeSelectOption value="" disabled>
          Choose a saved login…
        </NativeSelectOption>
        {missing && (
          <NativeSelectOption value={value} disabled>
            Deleted login
          </NativeSelectOption>
        )}
        {logins.map((login) => (
          <NativeSelectOption key={login.id} value={login.id}>
            {login.name} ({loginSite(login.loginUrl)})
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {missing && (
        <p className="text-xs text-destructive">
          The saved login this step used no longer exists. Pick another one.
        </p>
      )}
      <ManageLink />
    </div>
  )
}

// A saved login's name, for the step on the canvas (which stores only its
// ID). Anyone who can't load the list, such as a visitor on a shared link,
// sees a neutral label.
export function SavedLoginName({ id }: { id: string | undefined }) {
  const { logins, status } = useSavedLogins()
  if (!id) return "Not set"
  if (!logins) return status === "loading" ? "…" : "Saved login"
  return logins.find((login) => login.id === id)?.name ?? "Deleted login"
}
