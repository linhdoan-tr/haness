import { Plus } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface EmptyStateProps {
  /** Retained for callers that supplied a section icon before the shared brand artwork. */
  icon?: LucideIcon;
  /** Large decorative artwork; shares hover/focus with the action below. */
  graphic?: ReactNode;
  placement?: "center" | "upper";
  /** Compact text treatment for charts and small panels. */
  appearance?: "page" | "compact";
  /** Optional bold heading rendered above the message. */
  title?: string;
  message: string;
  /** Optional secondary line rendered under the primary message. */
  description?: string;
  action?: string;
  onAction?: () => void;
  /** Hide the leading "+" glyph on the action button (e.g. for a "Set up" CTA). */
  hideActionIcon?: boolean;
}

export function EmptyState({
  graphic,
  placement = "center",
  appearance = "page",
  title,
  message,
  description,
  action,
  onAction,
  hideActionIcon = false,
}: EmptyStateProps) {
  const compact = appearance === "compact";
  return (
    <div
      role={compact ? "status" : undefined}
      className={compact
        ? "grid min-h-20 w-full items-center text-left"
        : "empty-state empty-state-artwork grid w-full flex-1 justify-items-center text-center"}
      data-placement={placement}
    >
      <div className={cn("flex flex-col", compact ? "items-start gap-2" : "items-center justify-center gap-5", !compact && placement === "center" && "py-6")}>
        {!compact && <div className="empty-state-graphic" aria-hidden="true">
          {graphic ?? <span className="empty-state-logo" />}
        </div>}
        <div className="max-w-md space-y-1.5">
          {title && <p className={cn("font-semibold text-foreground", compact ? "text-sm" : "text-base")}>{title}</p>}
          <p className="whitespace-pre-line text-sm text-muted-foreground">{message}</p>
          {description && <p className={cn("text-muted-foreground", compact ? "text-xs" : "text-sm")}>{description}</p>}
        </div>
        {action && onAction && (
          <Button onClick={onAction} size={compact ? "sm" : "default"}>
            {!hideActionIcon && <Plus className="h-4 w-4 mr-1.5" />}
            {action}
          </Button>
        )}
      </div>
    </div>
  );
}
