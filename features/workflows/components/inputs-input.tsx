"use client"

import { Plus, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import {
  cleanInputName,
  inputNameProblem,
  MAX_INPUT_VALUE_LENGTH,
  MAX_RUN_INPUTS,
  parseRunInputs,
  serializeRunInputs,
  type RunInput,
} from "@/features/workflows/lib/run-inputs"

// Edits the run inputs a Start step asks for (field.input === "inputs"): one
// small card per input with its name, a default value and whether a run needs
// it. The list is stored as JSON in the node's values, like every other field.
export function InputsInput({
  id,
  value,
  onChange,
}: {
  id: string
  value: string
  onChange: (value: string) => void
}) {
  const inputs = parseRunInputs(value, { keepBlank: true })
  const update = (next: RunInput[]) => onChange(serializeRunInputs(next))
  const patch = (index: number, change: Partial<RunInput>) =>
    update(
      inputs.map((input, i) => (i === index ? { ...input, ...change } : input))
    )

  return (
    <div className="flex flex-col gap-1.5">
      {inputs.map((input, index) => {
        const problem = inputNameProblem(
          input.name,
          inputs.slice(0, index).map((other) => other.name)
        )
        return (
          <div
            key={index}
            className="flex flex-col gap-1 rounded-md border border-border p-1.5"
          >
            <div className="flex items-center gap-1">
              <Input
                id={index === 0 ? id : undefined}
                value={input.name}
                placeholder={index === 0 ? "e.g. search_term" : "Input name"}
                aria-label={`Input ${index + 1} name`}
                aria-invalid={problem ? true : undefined}
                spellCheck={false}
                className="h-7 min-w-0 flex-1 font-mono text-xs"
                onChange={(e) =>
                  patch(index, { name: cleanInputName(e.target.value) })
                }
              />
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                className="shrink-0 text-muted-foreground"
                aria-label={`Remove input ${index + 1}`}
                onClick={() => update(inputs.filter((_, i) => i !== index))}
              >
                <X />
              </Button>
            </div>
            <Input
              value={input.defaultValue}
              placeholder="Default value (optional)"
              aria-label={`Input ${index + 1} default value`}
              maxLength={MAX_INPUT_VALUE_LENGTH}
              className="h-7 min-w-0 text-xs"
              onChange={(e) => patch(index, { defaultValue: e.target.value })}
            />
            <label className="flex w-fit items-center gap-1.5 text-xs text-muted-foreground">
              <Checkbox
                checked={input.required}
                onCheckedChange={(checked) =>
                  patch(index, { required: checked === true })
                }
              />
              Required
            </label>
            {problem && <p className="text-xs text-destructive">{problem}</p>}
          </div>
        )
      })}
      {inputs.length < MAX_RUN_INPUTS && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="w-fit text-xs font-normal"
          onClick={() =>
            update([...inputs, { name: "", defaultValue: "", required: false }])
          }
        >
          <Plus />
          Add input
        </Button>
      )}
    </div>
  )
}
