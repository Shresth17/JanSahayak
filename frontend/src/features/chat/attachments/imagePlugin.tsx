"use client";

import * as React from "react";
import { Camera, FileText, Image as ImageIcon, MapPin, X } from "lucide-react";
import type { GeoPoint, PortalConfig } from "@/core/api/schemas";
import { extractExifGpsFromFile } from "@/core/media/exif";
import { defaultImageProcessor } from "@/core/media/image";
import { inspectImageFileMagicBytes } from "@/core/media/mime";
import {
  registerAttachmentPlugin,
  type AcquireCtx,
  type AttachmentPlugin,
  type StagedAttachment,
} from "./registry";

export interface ImageAttachmentMeta {
  hasExifGps: boolean;
  exifGps?: GeoPoint;
  width?: number;
  height?: number;
}

function pickFilesViaInput(options: {
  accept: string[];
  multiple: boolean;
  capture?: "environment" | "user";
}): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = options.accept.join(",");
    input.multiple = options.multiple;
    if (options.capture) {
      input.setAttribute("capture", options.capture);
    }
    input.style.position = "fixed";
    input.style.left = "-9999px";
    input.style.opacity = "0";
    input.setAttribute("aria-hidden", "true");
    document.body.appendChild(input);

    let settled = false;
    let focusTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (files: File[]) => {
      if (settled) return;
      settled = true;
      if (focusTimer) clearTimeout(focusTimer);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      input.remove();
      resolve(files);
    };

    const onFocus = () => {
      focusTimer = setTimeout(() => {
        if (!settled && (!input.files || input.files.length === 0)) {
          finish([]);
        }
      }, 600);
    };

    const onBlur = () => {
      window.addEventListener("focus", onFocus, { once: true });
    };

    input.onchange = () => {
      finish(Array.from(input.files ?? []));
    };
    input.addEventListener("cancel", () => finish([]), { once: true });
    window.addEventListener("blur", onBlur, { once: true });

    input.click();
  });
}

function ImagePreview({
  a,
  onRemove,
}: {
  a: StagedAttachment<ImageAttachmentMeta>;
  onRemove(): void;
}): React.ReactElement {
  return (
    <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded-xl border border-border-subtle bg-surface-muted">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={a.previewUrl}
        alt={a.file.name}
        className="h-full w-full object-cover"
      />
      {a.meta.hasExifGps ? (
        <span
          title="GPS EXIF"
          className="absolute bottom-1 start-1 inline-flex items-center rounded-full bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white"
        >
          <MapPin className="h-2.5 w-2.5" aria-hidden="true" />
        </span>
      ) : null}
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove ${a.file.name}`}
        className="absolute end-1 top-1 inline-flex h-6 w-6 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black cursor-pointer"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

function createImagePlugin(params: {
  id: string;
  labelKey: string;
  icon: AttachmentPlugin["icon"];
  capture?: "environment";
  multiple: boolean;
}): AttachmentPlugin<ImageAttachmentMeta> {
  return {
    id: params.id,
    labelKey: params.labelKey,
    icon: params.icon,
    accept: ["image/jpeg", "image/png", "image/webp"],
    maxBytes: 15 * 1024 * 1024,
    maxCount: 4,
    isEnabled: (cfg: PortalConfig) => cfg.uploadLimits.maxImages > 0,

    async acquire(ctx: AcquireCtx) {
      const remaining = Math.max(0, ctx.config.uploadLimits.maxImages - ctx.totalImageCount);
      if (remaining === 0) return [];

      let picked: File[];
      if (params.capture && ctx.captureFromCamera) {
        const captured = await ctx.captureFromCamera();
        picked = captured ? [captured] : [];
      } else {
        picked = await pickFilesViaInput({
          accept: ["image/jpeg", "image/png", "image/webp", "image/*"],
          multiple: params.multiple && remaining > 1,
          capture: params.capture,
        });
      }

      const accepted: StagedAttachment<ImageAttachmentMeta>[] = [];
      const maxRawBytes = Math.max(this.maxBytes, ctx.config.uploadLimits.imageMB * 1024 * 1024 * 2);

      for (const file of picked.slice(0, remaining)) {
        if (file.size > maxRawBytes) {
          throw new Error("errors.payloadTooLarge");
        }
        const detectedMime = await inspectImageFileMagicBytes(file);
        if (!detectedMime || !["image/jpeg", "image/png", "image/webp"].includes(detectedMime)) {
          throw new Error("errors.unsupportedMediaType");
        }

        accepted.push({
          localId: crypto.randomUUID(),
          pluginId: this.id,
          file,
          previewUrl: URL.createObjectURL(file),
          mimeType: detectedMime,
          meta: { hasExifGps: false },
        });
      }
      return accepted;
    },

    async preprocess(a) {
      // Read EXIF GPS BEFORE canvas downscale strips metadata
      const exif = await extractExifGpsFromFile(a.file);
      const processed = await defaultImageProcessor.process(a.file, {
        maxEdgePx: 1600,
        quality: 0.8,
      });
      URL.revokeObjectURL(a.previewUrl);
      const nextUrl = URL.createObjectURL(processed.file);

      return {
        ...a,
        file: processed.file,
        previewUrl: nextUrl,
        mimeType: processed.file.type || "image/jpeg",
        meta: {
          hasExifGps: exif.hasExifGps,
          exifGps: exif.exifGps,
          width: processed.width,
          height: processed.height,
        },
      };
    },

    Preview: ImagePreview,

    appendTo(fd, a) {
      fd.append("images", a.file);
    },
  };
}

let imagePluginsRegistered = false;

interface DocumentAttachmentMeta {
  name: string;
  sizeBytes: number;
}

function DocumentPreview({
  a,
  onRemove,
}: {
  a: StagedAttachment<DocumentAttachmentMeta>;
  onRemove(): void;
}): React.ReactElement {
  return (
    <div className="relative flex h-20 max-w-48 shrink-0 items-center gap-2 rounded-xl border border-border-subtle bg-surface-muted px-3 pe-8">
      <FileText className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
      <div className="min-w-0">
        <p className="truncate text-xs font-semibold text-ink">{a.meta.name}</p>
        <p className="text-[10px] text-ink-muted">
          {(a.meta.sizeBytes / 1024).toFixed(1)} KB
        </p>
      </div>
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove ${a.file.name}`}
        className="absolute end-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

function createDocumentPlugin(): AttachmentPlugin<DocumentAttachmentMeta> {
  return {
    id: "document",
    labelKey: "chat.attachDocument",
    icon: FileText,
    accept: [
      ".pdf",
      ".doc",
      ".docx",
      ".txt",
      ".csv",
      ".xlsx",
      "application/pdf",
      "text/plain",
    ],
    maxBytes: 10 * 1024 * 1024,
    maxCount: 3,
    isEnabled: () => true,

    async acquire(ctx: AcquireCtx) {
      const remaining = Math.max(0, 3 - ctx.existingCountForPlugin);
      if (remaining === 0) return [];
      const picked = await pickFilesViaInput({
        accept: this.accept,
        multiple: remaining > 1,
      });
      const accepted: StagedAttachment<DocumentAttachmentMeta>[] = [];
      for (const file of picked.slice(0, remaining)) {
        if (file.size > this.maxBytes) {
          throw new Error("errors.payloadTooLarge");
        }
        accepted.push({
          localId: crypto.randomUUID(),
          pluginId: this.id,
          file,
          previewUrl: URL.createObjectURL(file),
          mimeType: file.type || "application/pdf",
          meta: { name: file.name, sizeBytes: file.size },
        });
      }
      return accepted;
    },

    Preview: DocumentPreview,

    appendTo(fd, a) {
      fd.append("documents", a.file);
    },
  };
}

export function ensureDefaultAttachmentPluginsRegistered(): void {
  if (imagePluginsRegistered) return;
  imagePluginsRegistered = true;

  registerAttachmentPlugin(
    createImagePlugin({
      id: "camera",
      labelKey: "chat.takePhoto",
      icon: Camera,
      capture: "environment",
      multiple: false,
    }),
  );

  registerAttachmentPlugin(
    createImagePlugin({
      id: "gallery",
      labelKey: "chat.chooseGallery",
      icon: ImageIcon,
      multiple: true,
    }),
  );

  registerAttachmentPlugin(createDocumentPlugin());
}
