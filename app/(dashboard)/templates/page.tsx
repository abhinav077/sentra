import type { Metadata } from "next"

import { TemplateGallery } from "@/features/templates/components/template-gallery"

export const metadata: Metadata = { title: "Templates" }

export default function Page() {
  return (
    <main className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-5xl flex-col gap-6 p-6 pl-16 md:pl-6">
        <header className="flex flex-col gap-1">
          <h1 className="text-lg font-semibold">Templates</h1>
          <p className="max-w-prose text-sm text-muted-foreground">
            Ready-made automations. Pick one and it opens as a new workflow that
            you can run right away and change however you like.
          </p>
        </header>
        <TemplateGallery />
      </div>
    </main>
  )
}
