"use client"

import { createContext, useCallback, useContext, useState } from "react"

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover"
import { ProStepBadge } from "@/features/billing/components/pro-badge"
import {
  nodeRegistry,
  type NodeDefinition,
  type NodeType,
} from "@/features/workflows/nodes/nodes-registery"
import { cn } from "@/lib/utils"
import { useAddNode } from "./use-add-node"

type QuickAddRequest = {
  // Where to show the menu, relative to the canvas container.
  anchor: { x: number; y: number }
  connectFrom: string
  // The output to connect from, when the step has several (a Condition's
  // "true"/"false", a Loop's "each"/"done").
  sourceHandle?: string
  // Flow-space position for the new node (e.g. where a line was dropped).
  position?: { x: number; y: number }
}

const QuickAddContext = createContext<(request: QuickAddRequest) => void>(
  () => {}
)

export function useQuickAdd() {
  return useContext(QuickAddContext)
}

const actions = (Object.values(nodeRegistry) as NodeDefinition[]).filter(
  (def) => def.kind === "action"
)

// Wraps the canvas. Anything inside can open a searchable "add a connected
// step" menu at a point on the canvas.
export function QuickAddProvider({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  const [request, setRequest] = useState<QuickAddRequest>()
  const addNode = useAddNode()

  const open = useCallback((next: QuickAddRequest) => setRequest(next), [])

  const choose = (type: NodeType) => {
    if (!request) return
    addNode(type, {
      connectFrom: request.connectFrom,
      sourceHandle: request.sourceHandle,
      position: request.position,
    })
    setRequest(undefined)
  }

  return (
    <QuickAddContext.Provider value={open}>
      <div data-quick-add-root className={cn("relative", className)}>
        {children}
        <Popover
          open={!!request}
          onOpenChange={(isOpen) => !isOpen && setRequest(undefined)}
        >
          <PopoverAnchor asChild>
            <div
              className="pointer-events-none absolute size-px"
              style={{
                left: request?.anchor.x ?? 0,
                top: request?.anchor.y ?? 0,
              }}
            />
          </PopoverAnchor>
          <PopoverContent align="start" className="w-56 p-0">
            <Command>
              <CommandInput placeholder="Add a step…" />
              <CommandList>
                <CommandEmpty>No matching step.</CommandEmpty>
                <CommandGroup heading="Actions">
                  {actions.map((def) => {
                    const Icon = def.icon
                    return (
                      <CommandItem
                        key={def.type}
                        value={def.label}
                        onSelect={() => choose(def.type as NodeType)}
                      >
                        <span
                          className={cn(
                            "flex size-5 items-center justify-center rounded",
                            def.accent
                          )}
                        >
                          <Icon className="size-3" />
                        </span>
                        {def.label}
                        <ProStepBadge plan={def.plan} />
                      </CommandItem>
                    )
                  })}
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      </div>
    </QuickAddContext.Provider>
  )
}
