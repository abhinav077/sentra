"use client"

import { formatDistanceToNowStrict } from "date-fns"
import {
  KeyRound,
  LogOut,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react"
import { useRouter } from "next/navigation"
import { useState, useTransition } from "react"
import { toast } from "sonner"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Spinner } from "@/components/ui/spinner"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { deleteLoginAction, forgetLoginSessionAction } from "../actions"
import type { SavedLoginSummary } from "../data"
import { loginSite } from "../lib/logins"
import { invalidateSavedLogins } from "../use-saved-logins"
import { LoginDialog } from "./login-dialog"

// The Saved logins page: the org's logins with add, edit, delete and "forget
// saved session". Passwords never reach this component.
export function LoginsView({ logins }: { logins: SavedLoginSummary[] }) {
  const router = useRouter()
  // Which dialog is open: the add form, or the edit form of one login.
  const [editing, setEditing] = useState<SavedLoginSummary | "new" | null>(null)
  const [deleting, setDeleting] = useState<SavedLoginSummary | null>(null)
  const [isWorking, startWork] = useTransition()

  // The list comes from the server: load it again, and let the pickers in
  // the workflow editor know theirs is out of date.
  const refresh = () => {
    invalidateSavedLogins()
    router.refresh()
  }

  const forgetSession = (login: SavedLoginSummary) => {
    startWork(async () => {
      try {
        const result = await forgetLoginSessionAction(login.id)
        if (!result.ok) {
          toast.error(result.message)
          return
        }
        toast.success(
          `The next run that uses "${login.name}" will sign in again.`
        )
        refresh()
      } catch {
        toast.error("The saved session couldn't be forgotten. Try again.")
      }
    })
  }

  const deleteLogin = (login: SavedLoginSummary) => {
    startWork(async () => {
      try {
        const result = await deleteLoginAction(login.id)
        if (!result.ok) toast.error(result.message)
        else toast.success(`"${login.name}" was deleted`)
        setDeleting(null)
        refresh()
      } catch {
        toast.error("The login couldn't be deleted. Try again.")
      }
    })
  }

  return (
    <main className="h-full overflow-y-auto p-6 pl-16 md:pl-6">
      <div className="mx-auto flex max-w-4xl flex-col gap-6">
        <div className="flex items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <h1 className="text-lg font-semibold">Saved logins</h1>
            <p className="text-sm text-muted-foreground">
              Sign-in details your workflows can use with the Log in step.
            </p>
          </div>
          {logins.length > 0 && (
            <Button onClick={() => setEditing("new")}>
              <Plus />
              Add login
            </Button>
          )}
        </div>

        {logins.length === 0 ? (
          <Empty className="border py-12">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <KeyRound />
              </EmptyMedia>
              <EmptyTitle>No saved logins yet</EmptyTitle>
              <EmptyDescription>
                A saved login lets a workflow sign in to a site with the Log in
                step, and keeps the browser signed in between runs. Passwords
                are encrypted, never shown again, and never sent to the AI.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button onClick={() => setEditing("new")}>
                <Plus />
                Add login
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <div className="rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Site</TableHead>
                  <TableHead>Username</TableHead>
                  <TableHead>Last used</TableHead>
                  <TableHead>Session</TableHead>
                  <TableHead className="w-10">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {logins.map((login) => (
                  <TableRow key={login.id}>
                    <TableCell className="max-w-48 truncate font-medium">
                      {login.name}
                    </TableCell>
                    <TableCell
                      className="max-w-48 truncate text-muted-foreground"
                      title={login.loginUrl}
                    >
                      {loginSite(login.loginUrl)}
                    </TableCell>
                    <TableCell className="max-w-48 truncate">
                      {login.username}
                    </TableCell>
                    {/* "3 hours ago" can differ between server and browser. */}
                    <TableCell
                      className="text-muted-foreground"
                      suppressHydrationWarning
                    >
                      {login.lastUsedAt
                        ? formatDistanceToNowStrict(
                            new Date(login.lastUsedAt),
                            { addSuffix: true }
                          )
                        : "Never"}
                    </TableCell>
                    <TableCell>
                      {login.keepsSession ? (
                        <Badge
                          variant="secondary"
                          title="The browser stays signed in between runs"
                        >
                          Kept signed in
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground">
                          Signs in each run
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`Actions for ${login.name}`}
                          >
                            <MoreHorizontal />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="min-w-48">
                          <DropdownMenuItem onSelect={() => setEditing(login)}>
                            <Pencil />
                            Edit
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={!login.keepsSession || isWorking}
                            onSelect={() => forgetSession(login)}
                          >
                            <LogOut />
                            Forget saved session
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            variant="destructive"
                            onSelect={() => setDeleting(login)}
                          >
                            <Trash2 />
                            Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </div>

      <LoginDialog
        login={editing && editing !== "new" ? editing : undefined}
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        onSaved={() => {
          setEditing(null)
          refresh()
        }}
      />

      <AlertDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete &ldquo;{deleting?.name}&rdquo;?
            </AlertDialogTitle>
            <AlertDialogDescription>
              The saved password and the kept browser session are removed for
              everyone in your organization. Workflows with a Log in step that
              uses this login will fail until you pick another one. This
              can&apos;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isWorking}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={isWorking}
              onClick={(event) => {
                event.preventDefault()
                if (deleting) deleteLogin(deleting)
              }}
            >
              {isWorking && <Spinner />}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  )
}
