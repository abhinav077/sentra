"use client"

import { TEMPLATE_CATEGORIES, templates } from "@/features/templates/templates"
import { TemplateCard, useStartFromTemplate } from "./template-card"

// Every template, grouped by category.
export function TemplateGallery() {
  const { start, pendingId } = useStartFromTemplate()

  return (
    <div className="flex flex-col gap-8">
      {TEMPLATE_CATEGORIES.map((category) => {
        const items = templates.filter(
          (template) => template.category === category
        )
        if (items.length === 0) return null
        return (
          <section key={category} className="flex flex-col gap-3">
            <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {category}
            </h2>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {items.map((template) => (
                <TemplateCard
                  key={template.id}
                  template={template}
                  pendingId={pendingId}
                  onUse={start}
                />
              ))}
            </div>
          </section>
        )
      })}
    </div>
  )
}
