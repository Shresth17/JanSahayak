"use client";

import * as React from "react";
import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import type { PortalConfig } from "@/core/api/schemas";
import { Button } from "@/shared/ui/Button";
import { CameraCaptureModal } from "./CameraCaptureModal";
import { ensureDefaultAttachmentPluginsRegistered } from "./imagePlugin";
import {
  getEnabledAttachmentPlugins,
  type AttachmentPlugin,
  type StagedAttachment,
} from "./registry";

export function AttachmentMenu({
  config,
  staged,
  onAdd,
  onError,
  disabled,
}: {
  config: PortalConfig;
  staged: StagedAttachment[];
  onAdd: (items: StagedAttachment[]) => void;
  onError: (messageKey: string) => void;
  disabled?: boolean;
}): React.ReactElement {
  const t = useTranslations();
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [cameraOpen, setCameraOpen] = React.useState(false);
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const cameraResolverRef = React.useRef<((file: File | null) => void) | null>(null);

  ensureDefaultAttachmentPluginsRegistered();
  const plugins = React.useMemo(() => getEnabledAttachmentPlugins(config), [config]);

  const openCameraModal = React.useCallback((): Promise<File | null> => {
    return new Promise((resolve) => {
      cameraResolverRef.current = resolve;
      setCameraOpen(true);
    });
  }, []);

  const settleCameraModal = React.useCallback((file: File | null) => {
    setCameraOpen(false);
    const resolve = cameraResolverRef.current;
    cameraResolverRef.current = null;
    resolve?.(file);
  }, []);

  React.useEffect(() => {
    return () => {
      const resolve = cameraResolverRef.current;
      cameraResolverRef.current = null;
      resolve?.(null);
    };
  }, []);

  React.useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onOutside);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const handleSelectPlugin = async (plugin: AttachmentPlugin) => {
    setOpen(false);
    setBusy(true);
    try {
      const existingForPlugin = staged.filter((a) => a.pluginId === plugin.id).length;
      const totalImageCount = staged.filter(
        (a) => a.pluginId === "camera" || a.pluginId === "gallery",
      ).length;
      const acquired = await plugin.acquire({
        config,
        existingCountForPlugin: existingForPlugin,
        totalImageCount,
        captureFromCamera: openCameraModal,
      });
      if (acquired.length === 0) return;

      const processed: StagedAttachment[] = [];
      for (const item of acquired) {
        const next = plugin.preprocess ? await plugin.preprocess(item) : item;
        const limitBytes =
          plugin.id === "camera" || plugin.id === "gallery"
            ? config.uploadLimits.imageMB * 1024 * 1024
            : plugin.maxBytes;
        if (next.file.size > limitBytes) {
          URL.revokeObjectURL(next.previewUrl);
          throw new Error("errors.payloadTooLarge");
        }
        processed.push(next);
      }
      onAdd(processed);
    } catch (err) {
      const key = err instanceof Error ? err.message : "errors.validation";
      onError(key);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <Button
        type="button"
        size="icon"
        variant="outline"
        disabled={disabled || busy}
        aria-label={t("chat.attachMenu")}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((prev) => !prev)}
      >
        <Plus className="h-5 w-5" aria-hidden="true" />
      </Button>

      {open ? (
        <div
          role="menu"
          className="absolute bottom-14 start-0 z-20 min-w-52 rounded-2xl border border-border-subtle bg-surface p-1.5 shadow-lg"
        >
          {plugins.map((plugin) => {
            const Icon = plugin.icon;
            return (
              <button
                key={plugin.id}
                type="button"
                role="menuitem"
                onClick={() => void handleSelectPlugin(plugin)}
                className="flex min-h-12 w-full items-center gap-2.5 rounded-xl px-3 py-2 text-start text-sm font-medium text-ink hover:bg-surface-muted cursor-pointer"
              >
                <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                <span>{t(plugin.labelKey)}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      <CameraCaptureModal
        open={cameraOpen}
        onCapture={(file) => settleCameraModal(file)}
        onClose={() => settleCameraModal(null)}
      />
    </div>
  );
}
