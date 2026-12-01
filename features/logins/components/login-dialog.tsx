"use client"

import { useState, useTransition } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { createLoginAction, updateLoginAction } from "../actions"
import type { SavedLoginSummary } from "../data"
import {
  LOGIN_LIMITS,
  type LoginFieldErrors,
  type LoginInput,
} from "../lib/logins"

// Adds a saved login, or edits `login` when one is given. The saved password
// is never loaded into the form: when editing, the field starts empty and
// leaving it empty keeps the password as it is.
export function LoginDialog({
  login,
  open,
  onOpenChange,
  onSaved,
}: {
  login?: SavedLoginSummary
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {/* Mounted while open, so each opening starts from a clean form. */}
        {open && (
          <LoginForm
            login={login}
            onCancel={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function LoginForm({
  login,
  onCancel,
  onSaved,
}: {
  login?: SavedLoginSummary
  onCancel: () => void
  onSaved: () => void
}) {
  const [values, setValues] = useState<LoginInput>({
    name: login?.name ?? "",
    loginUrl: login?.loginUrl ?? "",
    username: login?.username ?? "",
    password: "",
  })
  const [errors, setErrors] = useState<LoginFieldErrors>({})
  const [isSaving, startSaving] = useTransition()

  const set = (key: keyof LoginInput, value: string) => {
    setValues((current) => ({ ...current, [key]: value }))
    setErrors((current) => ({ ...current, [key]: undefined }))
  }

  const save = () => {
    startSaving(async () => {
      try {
        const result = login
          ? await updateLoginAction(login.id, values)
          : await createLoginAction(values)
        if (result.ok) {
          toast.success(login ? "Login updated" : "Login saved")
          onSaved()
          return
        }
        setErrors(result.errors ?? {})
        if (!result.errors) toast.error(result.message)
      } catch {
        toast.error("The login couldn't be saved. Try again.")
      }
    })
  }

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        save()
      }}
    >
      <DialogHeader>
        <DialogTitle>{login ? "Edit login" : "Add a login"}</DialogTitle>
        <DialogDescription>
          The password is encrypted before it is stored. It is never shown again
          and never sent to the AI.
        </DialogDescription>
      </DialogHeader>

      <FieldGroup className="gap-4">
        <Field data-invalid={!!errors.name}>
          <FieldLabel htmlFor="login-name">Name</FieldLabel>
          <Input
            id="login-name"
            value={values.name}
            placeholder="Acme admin"
            maxLength={LOGIN_LIMITS.name}
            aria-invalid={!!errors.name}
            autoComplete="off"
            autoFocus
            onChange={(event) => set("name", event.target.value)}
          />
          <FieldError>{errors.name}</FieldError>
        </Field>

        <Field data-invalid={!!errors.loginUrl}>
          <FieldLabel htmlFor="login-url">Sign-in page</FieldLabel>
          <Input
            id="login-url"
            value={values.loginUrl}
            placeholder="https://example.com/login"
            maxLength={LOGIN_LIMITS.loginUrl}
            aria-invalid={!!errors.loginUrl}
            autoComplete="off"
            inputMode="url"
            onChange={(event) => set("loginUrl", event.target.value)}
          />
          {errors.loginUrl ? (
            <FieldError>{errors.loginUrl}</FieldError>
          ) : (
            <FieldDescription>
              The address of the page with the username and password fields.
            </FieldDescription>
          )}
        </Field>

        <Field data-invalid={!!errors.username}>
          <FieldLabel htmlFor="login-username">Username or email</FieldLabel>
          <Input
            id="login-username"
            value={values.username}
            maxLength={LOGIN_LIMITS.username}
            aria-invalid={!!errors.username}
            // Not the user's own Sentra account: keep password managers out.
            autoComplete="off"
            data-1p-ignore
            data-lpignore="true"
            onChange={(event) => set("username", event.target.value)}
          />
          <FieldError>{errors.username}</FieldError>
        </Field>

        <Field data-invalid={!!errors.password}>
          <FieldLabel htmlFor="login-password">Password</FieldLabel>
          <Input
            id="login-password"
            type="password"
            value={values.password}
            placeholder={login ? "Leave empty to keep the current one" : ""}
            maxLength={LOGIN_LIMITS.password}
            aria-invalid={!!errors.password}
            autoComplete="new-password"
            data-1p-ignore
            data-lpignore="true"
            onChange={(event) => set("password", event.target.value)}
          />
          <FieldError>{errors.password}</FieldError>
        </Field>
      </FieldGroup>

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={isSaving}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button type="submit" disabled={isSaving}>
          {isSaving && <Spinner />}
          {login ? "Save changes" : "Save login"}
        </Button>
      </DialogFooter>
    </form>
  )
}
