import { Landmark } from "lucide-react";

export function PortalBrand({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground">
        <Landmark className="size-6" aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <p className="text-base font-bold leading-snug text-ink">{title}</p>
        {subtitle && <p className="text-sm text-ink-secondary">{subtitle}</p>}
      </div>
    </div>
  );
}
