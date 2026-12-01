"use client"

import { useState } from "react"
import { Play } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type { RunInputs } from "@/features/workflows/lib/execution"
import {
  MAX_INPUT_VALUE_LENGTH,
  resolveRunInputs,
  type RunInput,
} from "@/features/workflows/lib/run-inputs"

// Asks for the workflow's inputs before a run started by hand: one field per
// input the Start step defines, with its default filled in.
export function RunInputsDialog({
  inputs,
  onRun,
  onClose,
}: {
  // The inputs to ask for. The dialog is open while this is set.
  inputs: RunInput[] | undefined
  onRun: (values: RunInputs) => void
  onClose: () => void
}) {
  return (
    <Dialog open={!!inputs} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        {inputs && <RunInputsForm inputs={inputs} onRun={onRun} />}
      </DialogContent>
    </Dialog>
  )
}

// Mounted each time the dialog opens, so it always starts from the defaults.
function RunInputsForm({
  inputs,
  onRun,
}: {
  inputs: RunInput[]
  onRun: (values: RunInputs) => void
}) {
  const [values, setValues] = useState<RunInputs>(() =>
    Object.fromEntries(inputs.map((input) => [input.name, input.defaultValue]))
  )
  const [problems, setProblems] = useState<Record<string, string>>({})

  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    const resolved = resolveRunInputs(inputs, values)
    if (!resolved.ok) {
      setProblems(resolved.problems)
      return
    }
    onRun(resolved.inputs)
  }

  return (
    <form onSubmit={submit} className="contents">
      <DialogHeader>
        <DialogTitle>Run with inputs</DialogTitle>
        <DialogDescription>
          This workflow asks for {inputs.length === 1 ? "a value" : "values"}{" "}
          when it starts.
        </DialogDescription>
      </DialogHeader>
      <div className="flex max-h-[60vh] flex-col gap-3 overflow-y-auto">
        {inputs.map((input, index) => {
          const id = `run-input-${input.name}`
          const problem = problems[input.name]
          return (
            <div key={input.name} className="flex flex-col gap-1.5">
              <Label htmlFor={id} className="font-mono text-xs">
                {input.name}
                {input.required && (
                  <span className="text-destructive" aria-hidden>
                    *
                  </span>
                )}
              </Label>
              <Input
                id={id}
                value={values[input.name] ?? ""}
                autoFocus={index === 0}
                maxLength={MAX_INPUT_VALUE_LENGTH}
                required={input.required}
                aria-invalid={problem ? true : undefined}
                placeholder={input.required ? undefined : "Optional"}
                onChange={(e) => {
                  setValues({ ...values, [input.name]: e.target.value })
                  if (problem) setProblems({ ...problems, [input.name]: "" })
                }}
              />
              {problem && <p className="text-xs text-destructive">{problem}</p>}
            </div>
          )
        })}
      </div>
      <DialogFooter>
        <Button type="submit" size="sm">
          <Play fill="currentColor" />
          Run
        </Button>
      </DialogFooter>
    </form>
  )
}
