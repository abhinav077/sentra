"use client"

import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import type { NodeField } from "@/features/workflows/nodes/nodes-registery"
import { FieldsInput } from "./fields-input"
import { InputsInput } from "./inputs-input"
import { LoginInput } from "./login-input"

// The editor for a node field that isn't plain text, picked by field.input.
// Each one reads and writes the field's stored string.
export function FieldControl({
  field,
  value,
  onChange,
}: {
  field: NodeField
  value: string
  onChange: (value: string) => void
}) {
  switch (field.input) {
    case "fields":
      return <FieldsInput id={field.key} value={value} onChange={onChange} />
    case "inputs":
      return <InputsInput id={field.key} value={value} onChange={onChange} />
    case "login":
      return <LoginInput id={field.key} value={value} onChange={onChange} />
    case "select":
      return (
        <NativeSelect
          id={field.key}
          className="w-full"
          value={value || (field.options?.[0]?.value ?? "")}
          onChange={(event) => onChange(event.target.value)}
        >
          {(field.options ?? []).map((option) => (
            <NativeSelectOption key={option.value} value={option.value}>
              {option.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      )
    default:
      return null
  }
}
