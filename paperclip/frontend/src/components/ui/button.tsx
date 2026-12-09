import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "radix-ui"

import { cn } from "@/lib/utils"

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-(--control-radius) border border-transparent text-(length:--text-compact) font-medium transition-(--tp-color-background-color-border-color-box-shadow-opacity) disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:border-ring focus-visible:ring-ring/20 focus-visible:ring-(length:--focus-ring-halo-width) aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive",
  {
    variants: {
      variant: {
        default: "bg-(--button-primary) text-(--button-primary-foreground) shadow-(--shadow-control) hover:bg-(--button-primary-hover)",
        cta: "bg-(--button-primary) text-(--button-primary-foreground) shadow-(--shadow-control) hover:bg-(--button-primary-hover)",
        destructive:
          "bg-destructive text-white hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40 dark:bg-destructive/60",
        outline:
          "border border-border bg-muted text-foreground hover:bg-accent hover:text-accent-foreground aria-pressed:bg-(--button-soft) aria-pressed:text-(--button-soft-foreground) aria-pressed:border-(--button-soft-border)",
        secondary:
          "border-(--button-soft-border) bg-(--button-soft) text-(--button-soft-foreground) hover:bg-(--button-soft-hover)",
        success: "bg-(--button-success) text-white hover:bg-(--button-success-hover)",
        warning: "bg-(--button-warning) text-(--button-warning-foreground) hover:bg-(--button-warning-hover)",
        ghost:
          "text-muted-foreground hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50 aria-pressed:bg-(--button-soft) aria-pressed:text-(--button-soft-foreground)",
        link: "text-(--button-soft-foreground) underline-offset-4 hover:underline",
      },
      size: {
        default: "h-(--control-height) px-3 py-1.5",
        xs: "h-6 gap-1 rounded-md px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-(--control-height-sm) gap-1.5 px-2.5",
        lg: "h-10 rounded-md px-6 has-[>svg]:px-4",
        icon: "size-(--control-height)",
        "icon-xs": "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-(--control-height-sm)",
        "icon-lg": "size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

const Button = React.forwardRef<
  HTMLButtonElement,
  React.ComponentProps<"button"> &
    VariantProps<typeof buttonVariants> & {
      asChild?: boolean
    }
>(function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}, ref) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      ref={ref}
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
})

Button.displayName = "Button"

export { Button, buttonVariants }
