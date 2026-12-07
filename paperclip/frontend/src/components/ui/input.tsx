import * as React from "react"

import { cn } from "@/lib/utils"
import { ANALYTICS_NO_CAPTURE_CLASS } from "@/lib/analytics/privacy"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "file:text-foreground placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground border-(--field-border) h-(--control-height) w-full min-w-0 rounded-(--control-radius) border bg-(--field-background) text-foreground px-3 py-1.5 text-base shadow-none transition-(--tp-color-background-color-border-color-box-shadow-opacity) outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium enabled:hover:not-focus-visible:border-(--field-border-hover) disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-(length:--text-compact)",
        "focus-visible:border-ring focus-visible:ring-ring/20 focus-visible:ring-(length:--focus-ring-halo-width)",
        "aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive aria-invalid:hover:not-focus-visible:border-destructive aria-invalid:focus-visible:border-destructive",
        // Password fields hold secrets: never recorded by product analytics.
        type === "password" && ANALYTICS_NO_CAPTURE_CLASS,
        className
      )}
      {...props}
    />
  )
}

export { Input }
