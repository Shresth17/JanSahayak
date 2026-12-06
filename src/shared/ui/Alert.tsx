import * as React from "react";
import { cn } from "@/shared/utils/cn";

export type AlertTone = "info" | "warning" | "danger" | "success";

const toneClasses: Record<AlertTone, string> = {
  info: "border-info/30 bg-info-soft text-info",
  warning: "border-warning/30 bg-warning-soft text-warning",
  danger: "border-danger/30 bg-danger-soft text-danger",
  success: "border-success/30 bg-success-soft text-success",
};

export function Alert({
  tone = "info",
  className,
  role,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { tone?: AlertTone }): React.ReactElement {
  return (
    <div
      role={role ?? (tone === "danger" ? "alert" : "status")}
      className={cn("rounded-xl border px-4 py-3 text-sm", toneClasses[tone], className)}
      {...props}
    />
  );
}
