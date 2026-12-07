import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "@/lib/router";
import { Card } from "./ui/card";

interface MetricCardProps {
  icon: LucideIcon;
  value: string | number;
  label: string;
  description?: ReactNode;
  to?: string;
  onClick?: () => void;
  /** Use the shared bordered Card surface instead of an unframed metric. */
  appearance?: "plain" | "card";
}

export function MetricCard({ icon: Icon, value, label, description, to, onClick, appearance = "plain" }: MetricCardProps) {
  const isClickable = !!(to || onClick);

  const content = (
    <div className="flex items-start justify-between gap-3">
      <div className="flex flex-1 min-w-0 flex-col gap-1.5">
        <p className={`text-2xl sm:text-3xl font-semibold tracking-tight font-mono tabular-nums${appearance === "card" ? " text-foreground" : ""}`}>
          {value}
        </p>
        <p className="order-first text-xs sm:text-sm font-medium text-muted-foreground">
          {label}
        </p>
        {description && (
          <div className="text-xs text-muted-foreground hidden sm:block">{description}</div>
        )}
      </div>
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
    </div>
  );
  const surfaceClassName = `h-full p-4 rounded-xl transition-colors${isClickable ? " hover:bg-accent/50 cursor-pointer" : ""}`;
  const inner = appearance === "card"
    ? <Card elevation="low" className={surfaceClassName}>{content}</Card>
    : <div className={surfaceClassName}>{content}</div>;

  if (to) {
    return (
      <Link to={to} className="no-underline text-inherit h-full rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={onClick}>
        {inner}
      </Link>
    );
  }

  if (onClick) {
    return (
      <button type="button" className="h-full w-full text-left rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={onClick}>
        {inner}
      </button>
    );
  }

  return inner;
}
