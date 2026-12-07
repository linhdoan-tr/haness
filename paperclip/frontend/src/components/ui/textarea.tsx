import * as React from "react"

import { cn } from "@/lib/utils"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "border-(--field-border) placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/20 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive aria-invalid:hover:not-focus-visible:border-destructive aria-invalid:focus-visible:border-destructive flex field-sizing-content min-h-16 min-w-0 w-full max-w-full rounded-(--control-radius) border bg-(--field-background) text-foreground px-3 py-2 text-base shadow-none transition-(--tp-color-background-color-border-color-box-shadow-opacity) outline-none enabled:hover:not-focus-visible:border-(--field-border-hover) focus-visible:ring-(length:--focus-ring-halo-width) disabled:cursor-not-allowed disabled:opacity-50 md:text-(length:--text-compact)",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
