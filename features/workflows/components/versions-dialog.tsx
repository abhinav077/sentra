"use client"

import { useEffect, useState, useTransition } from "react"
import { useUser } from "@liveblocks/react"
import { useUndo } from "@liveblocks/react/suspense"
import { type Edge, useReactFlow } from "@xyflow/react"
import { formatDistanceToNowStrict } from "date-fns"
import { Check, History, Pencil, Trash2, X } from "lucide-react"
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
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import {
  deleteVersionAction,
  finishRestoreAction,
  listVersionsAction,
  renameVersionAction,
  saveVersionAction,
  startRestoreAction,
} from "@/features/versions/actions"
import type { VersionSummary } from "@/features/versions/data"
import {
  describeSource,
  MAX_AUTO_VERSIONS,
  MAX_VERSION_LABEL,
  sameGraph,
  stepCountLabel,
  versionTitle,
} from "@/features/versions/lib"
import { toGraph } from "@/features/workflows/lib/execution"
import type { StepNodeType } from "@/features/workflows/nodes/nodes-registery"
import { useApplyGraph } from "./ai-prompt"

export type WorkflowDialogProps = {
  workflowId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

// "Saved by Ada": the name comes from the same place the cursors get theirs
// (Liveblocks resolves user IDs through /api/liveblocks/users).
function SavedBy({ version }: { version: VersionSummary }) {
  const { user } = useUser(version.createdBy ?? "")
  return <>{describeSource(version.source, user?.name)}</>
}

function VersionRow({
  version,
  busy,
  onRestore,
  onDelete,
  onRename,
}: {
  version: VersionSummary
  // Another action is in progress; the buttons wait.
  busy: boolean
  onRestore: () => void
  onDelete: () => void
  onRename: (label: string) => Promise<boolean>
}) {
  const [draft, setDraft] = useState<string>()
  const [isSaving, startTransition] = useTransition()
  const created = new Date(version.createdAt)

  const saveName = () => {
    if (draft === undefined) return
    startTransition(async () => {
      if (await onRename(draft)) setDraft(undefined)
    })
  }

  return (
    <li className="flex items-center gap-3 px-3 py-2.5">
      <div className="min-w-0 flex-1">
        {draft === undefined ? (
          <p className="truncate text-sm font-medium">
            {versionTitle(version)}
          </p>
        ) : (
          <form
            className="flex items-center gap-1"
            onSubmit={(event) => {
              event.preventDefault()
              saveName()
            }}
          >
            <Input
              autoFocus
              value={draft}
              maxLength={MAX_VERSION_LABEL}
              placeholder="Version name"
              aria-label="Version name"
              disabled={isSaving}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  // Close the name field, not the whole dialog.
                  event.stopPropagation()
                  setDraft(undefined)
                }
              }}
              className="h-7"
            />
            <Button
              type="submit"
              size="icon-sm"
              variant="ghost"
              aria-label="Save name"
              disabled={isSaving}
            >
              {isSaving ? <Spinner /> : <Check />}
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="Cancel"
              disabled={isSaving}
              onClick={() => setDraft(undefined)}
            >
              <X />
            </Button>
          </form>
        )}
        <p className="mt-0.5 truncate text-xs text-muted-foreground">
          {version.createdBy && version.source !== "auto" ? (
            <SavedBy version={version} />
          ) : (
            describeSource(version.source)
          )}
          {" · "}
          <time
            dateTime={created.toISOString()}
            title={created.toLocaleString()}
          >
            {formatDistanceToNowStrict(created, { addSuffix: true })}
          </time>
          {" · "}
          {stepCountLabel(version.steps)}
        </p>
      </div>
      {draft === undefined && (
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={onRestore}
          >
            Restore
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Rename version"
            title="Rename"
            disabled={busy}
            onClick={() => setDraft(version.label ?? "")}
          >
            <Pencil />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Delete version"
            title="Delete"
            disabled={busy}
            onClick={onDelete}
            className="text-muted-foreground hover:text-destructive"
          >
            <Trash2 />
          </Button>
        </div>
      )}
    </li>
  )
}

// What the confirmation dialog is asking about.
type Pending = { action: "restore" | "delete"; version: VersionSummary }

function Versions({
  workflowId,
  onClose,
}: {
  workflowId: string
  onClose: () => void
}) {
  const { getNodes, getEdges, fitView } = useReactFlow<StepNodeType, Edge>()
  const applyGraph = useApplyGraph()
  const undo = useUndo()
  const [versions, setVersions] = useState<VersionSummary[]>()
  const [loadError, setLoadError] = useState<string>()
  const [name, setName] = useState("")
  const [pending, setPending] = useState<Pending>()
  const [isSaving, startSaving] = useTransition()
  const [isWorking, startWorking] = useTransition()

  useEffect(() => {
    let cancelled = false
    listVersionsAction(workflowId)
      .then((result) => {
        if (cancelled) return
        if (result.ok) setVersions(result.versions)
        else setLoadError(result.message)
      })
      .catch(() => {
        if (!cancelled) setLoadError("Couldn't load the versions. Try again.")
      })
    return () => {
      cancelled = true
    }
  }, [workflowId])

  const save = () => {
    startSaving(async () => {
      try {
        const result = await saveVersionAction(
          workflowId,
          toGraph(getNodes(), getEdges()),
          name
        )
        if (!result.ok) {
          toast.error(result.message)
          return
        }
        setVersions((list) => [result.version, ...(list ?? [])])
        setName("")
        toast.success("Version saved")
      } catch {
        toast.error("Unable to save the version. Try again.")
      }
    })
  }

  const rename = async (version: VersionSummary, label: string) => {
    try {
      const result = await renameVersionAction(workflowId, version.id, label)
      if (!result.ok) {
        toast.error(result.message)
        return false
      }
      setVersions((list) =>
        list?.map((item) => (item.id === version.id ? result.version : item))
      )
      return true
    } catch {
      toast.error("Unable to rename the version. Try again.")
      return false
    }
  }

  const remove = (version: VersionSummary) => {
    startWorking(async () => {
      try {
        const result = await deleteVersionAction(workflowId, version.id)
        if (!result.ok) toast.error(result.message)
        // Either way it is gone from the list.
        setVersions((list) => list?.filter((item) => item.id !== version.id))
        setPending(undefined)
      } catch {
        toast.error("Unable to delete the version. Try again.")
      }
    })
  }

  // Restoring goes through the live canvas, so everyone in the room sees it
  // and one Undo takes it back. The canvas as it was is saved first.
  const restore = (version: VersionSummary) => {
    startWorking(async () => {
      try {
        const current = toGraph(getNodes(), getEdges())
        const result = await startRestoreAction(workflowId, version.id, current)
        if (!result.ok) {
          toast.error(result.message)
          setPending(undefined)
          return
        }
        if (sameGraph(current, result.graph)) {
          toast.info("The canvas already matches this version.")
          setPending(undefined)
          return
        }

        await applyGraph(result.graph, { keepLayout: true })
        void fitView({ duration: 300, padding: 0.3, maxZoom: 1 })
        // The history entry is a record only; the restore has happened.
        await finishRestoreAction(workflowId, version.id).catch(() => undefined)

        onClose()
        toast.success(`Restored “${versionTitle(version)}”`, {
          description: result.backedUp
            ? "The canvas as it was has been saved as a version."
            : undefined,
          duration: 10_000,
          action: { label: "Undo", onClick: undo },
        })
      } catch {
        toast.error("Unable to restore the version. Try again.")
      }
    })
  }

  return (
    <>
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
      >
        <Input
          value={name}
          maxLength={MAX_VERSION_LABEL}
          placeholder="Name this version (optional)"
          aria-label="Version name"
          disabled={isSaving}
          onChange={(event) => setName(event.target.value)}
        />
        <Button type="submit" disabled={isSaving} className="shrink-0">
          {isSaving && <Spinner />}
          Save version
        </Button>
      </form>

      <div className="max-h-[min(22rem,50vh)] overflow-y-auto rounded-lg border">
        {loadError ? (
          <p className="p-4 text-sm text-destructive">{loadError}</p>
        ) : !versions ? (
          <div className="flex justify-center p-6">
            <Spinner />
          </div>
        ) : versions.length === 0 ? (
          <div className="flex flex-col items-center gap-1.5 p-6 text-center">
            <History className="size-5 text-muted-foreground" aria-hidden />
            <p className="text-sm font-medium">No versions yet</p>
            <p className="max-w-xs text-xs text-muted-foreground">
              Save one before a big change. You can go back to it at any time.
            </p>
          </div>
        ) : (
          <ul className="divide-y">
            {versions.map((version) => (
              <VersionRow
                key={version.id}
                version={version}
                busy={isWorking}
                onRestore={() => setPending({ action: "restore", version })}
                onDelete={() => setPending({ action: "delete", version })}
                onRename={(label) => rename(version, label)}
              />
            ))}
          </ul>
        )}
      </div>

      <p className="text-xs text-muted-foreground">
        A version is also saved automatically when you run a changed workflow
        and before a restore. The newest {MAX_AUTO_VERSIONS} automatic versions
        are kept; the ones you save or name stay until you delete them.
      </p>

      <AlertDialog
        open={pending !== undefined}
        onOpenChange={(open) => {
          if (!open && !isWorking) setPending(undefined)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pending?.action === "delete"
                ? "Delete this version?"
                : "Restore this version?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pending?.action === "delete"
                ? `“${pending ? versionTitle(pending.version) : ""}” will be removed from the history. This can't be undone. The canvas isn't changed.`
                : `The canvas goes back to “${pending ? versionTitle(pending.version) : ""}” for everyone working on this workflow. What is on the canvas now is saved as a version first, so you can return to it.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isWorking}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant={pending?.action === "delete" ? "destructive" : "default"}
              disabled={isWorking}
              onClick={(event) => {
                // Stay open until the work is done.
                event.preventDefault()
                if (!pending) return
                if (pending.action === "delete") remove(pending.version)
                else restore(pending.version)
              }}
            >
              {isWorking && <Spinner />}
              {pending?.action === "delete" ? "Delete" : "Restore"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

// Opened from the workflow's "..." menu: save the canvas as a version, and
// go back to an earlier one.
export function VersionsDialog({
  workflowId,
  open,
  onOpenChange,
}: WorkflowDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Version history</DialogTitle>
          <DialogDescription>
            Save the workflow as it is now, and go back to an earlier version
            whenever you need to.
          </DialogDescription>
        </DialogHeader>
        {open && (
          <Versions
            workflowId={workflowId}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
