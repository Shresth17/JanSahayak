import type * as React from "react";
import type { LucideIcon } from "lucide-react";
import type { PortalConfig } from "@/core/api/schemas";

export interface AcquireCtx {
  config: PortalConfig;
  existingCountForPlugin: number;
  totalImageCount: number;
  captureFromCamera?: () => Promise<File | null>;
}

export interface StagedAttachment<TMeta = unknown> {
  localId: string;
  pluginId: string;
  file: File;
  previewUrl: string;
  mimeType: string;
  meta: TMeta;
}

export interface AttachmentPlugin<TMeta = unknown> {
  id: string;
  labelKey: string;
  icon: LucideIcon;
  accept: string[];
  maxBytes: number;
  maxCount: number;
  isEnabled(cfg: PortalConfig): boolean;
  acquire(ctx: AcquireCtx): Promise<StagedAttachment<TMeta>[]>;
  preprocess?(a: StagedAttachment<TMeta>): Promise<StagedAttachment<TMeta>>;
  Preview: React.FC<{ a: StagedAttachment<TMeta>; onRemove(): void }>;
  appendTo(fd: FormData, a: StagedAttachment<TMeta>): void;
}

const attachmentRegistry = new Map<string, AttachmentPlugin>();

export function registerAttachmentPlugin<TMeta>(plugin: AttachmentPlugin<TMeta>): void {
  attachmentRegistry.set(plugin.id, plugin as AttachmentPlugin);
}

export function getAttachmentPlugin(id: string): AttachmentPlugin | undefined {
  return attachmentRegistry.get(id);
}

export function getEnabledAttachmentPlugins(cfg: PortalConfig): AttachmentPlugin[] {
  return Array.from(attachmentRegistry.values()).filter((p) => p.isEnabled(cfg));
}
