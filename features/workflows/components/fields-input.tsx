"use client"

import { Plus, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select"
import {
  EXTRACT_FIELD_TYPE_LABELS,
  EXTRACT_FIELD_TYPES,
  MAX_EXTRACT_FIELDS,
  parseExtractFields,
  serializeExtractFields,
  type ExtractField,
  type ExtractFieldType,
} from "@/features/workflows/lib/extract-fields"

// Edits a typed Extract step's fields: one row per value to pull from the
// page, each with a name and a type. The list is stored as JSON in the node's
// values, like every other field.
export function FieldsInput({
  id,
  value,
  onChange,
}: {
  id: string
  value: string
  onChange: (value: string) => void
}) {
  const fields = parseExtractFields(value, { keepBlank: true })
  const update = (next: ExtractField[]) =>
    onChange(serializeExtractFields(next))
  const patch = (index: number, change: Partial<ExtractField>) =>
    update(
      fields.map((field, i) => (i === index ? { ...field, ...change } : field))
    )

  return (
    <div className="flex flex-col gap-1.5">
      {fields.map((field, index) => (
        <div key={index} className="flex items-center gap-1">
          <Input
            id={index === 0 ? id : undefined}
            value={field.name}
            placeholder={index === 0 ? "e.g. title" : "Field name"}
            aria-label={`Field ${index + 1} name`}
            maxLength={40}
            className="h-7 min-w-0 flex-1 text-xs"
            onChange={(e) => patch(index, { name: e.target.value })}
          />
          <NativeSelect
            size="sm"
            value={field.type}
            aria-label={`Field ${index + 1} type`}
            className="w-24 shrink-0 text-xs"
            onChange={(e) =>
              patch(index, { type: e.target.value as ExtractFieldType })
            }
          >
            {EXTRACT_FIELD_TYPES.map((type) => (
              <NativeSelectOption key={type} value={type}>
                {EXTRACT_FIELD_TYPE_LABELS[type]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className="shrink-0 text-muted-foreground"
            aria-label={`Remove field ${index + 1}`}
            onClick={() => update(fields.filter((_, i) => i !== index))}
          >
            <X />
          </Button>
        </div>
      ))}
      {fields.length < MAX_EXTRACT_FIELDS && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="w-fit text-xs font-normal"
          onClick={() => update([...fields, { name: "", type: "text" }])}
        >
          <Plus />
          Add field
        </Button>
      )}
    </div>
  )
}
