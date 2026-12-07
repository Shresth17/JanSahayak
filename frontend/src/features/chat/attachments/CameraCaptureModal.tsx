"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { Camera, RefreshCw, Upload, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/shared/ui/Button";

export function CameraCaptureModal({
  open,
  onCapture,
  onClose,
}: {
  open: boolean;
  onCapture: (file: File) => void;
  onClose: () => void;
}): React.ReactElement | null {
  const t = useTranslations("chat");
  const [facingMode, setFacingMode] = React.useState<"environment" | "user">("environment");
  const [ready, setReady] = React.useState(false);
  const [capturing, setCapturing] = React.useState(false);
  const [unavailable, setUnavailable] = React.useState(false);

  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    if (!open) return;

    let cancelled = false;
    let activeStream: MediaStream | null = null;
    const videoEl = videoRef.current;

    const acquireStream = async (): Promise<MediaStream | null> => {
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        return null;
      }
      try {
        return await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: facingMode } },
          audio: false,
        });
      } catch {
        try {
          return await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        } catch {
          return null;
        }
      }
    };

    void acquireStream().then(async (stream) => {
      if (cancelled) {
        stream?.getTracks().forEach((track) => track.stop());
        return;
      }
      if (!stream) {
        setUnavailable(true);
        setReady(false);
        return;
      }
      activeStream = stream;
      setUnavailable(false);
      if (videoEl) {
        videoEl.srcObject = stream;
        try {
          await videoEl.play();
        } catch {
          // Browsers may resolve metadata asynchronously
        }
      }
    });

    return () => {
      cancelled = true;
      activeStream?.getTracks().forEach((track) => track.stop());
      if (videoEl) {
        videoEl.srcObject = null;
      }
    };
  }, [open, facingMode]);

  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const handleCapture = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight || capturing) return;

    setCapturing(true);
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      setCapturing(false);
      return;
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (blob) => {
        setCapturing(false);
        if (!blob) return;
        const file = new File([blob], `camera-${Date.now()}.jpg`, { type: "image/jpeg" });
        onCapture(file);
      },
      "image/jpeg",
      0.92,
    );
  };

  const handleFallbackFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    onCapture(file);
  };

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("cameraTitle")}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
    >
      <div className="flex w-full max-w-md flex-col overflow-hidden rounded-2xl border border-border-subtle bg-surface shadow-xl">
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
          <div className="flex items-center gap-2">
            <Camera className="h-5 w-5 text-primary" aria-hidden="true" />
            <h2 className="text-base font-bold text-ink">{t("cameraTitle")}</h2>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            aria-label={t("cameraClose")}
            className="min-h-9 min-w-9 px-2"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </Button>
        </div>

        <div className="relative aspect-4/3 w-full bg-black flex items-center justify-center overflow-hidden">
          {unavailable ? (
            <div className="flex flex-col items-center gap-3 p-6 text-center">
              <p className="text-sm text-white/90">{t("cameraPermissionDenied")}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload className="h-4 w-4" aria-hidden="true" />
                <span>{t("cameraUploadFallback")}</span>
              </Button>
            </div>
          ) : (
            <>
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                onLoadedMetadata={() => {
                  if (videoRef.current && videoRef.current.videoWidth > 0) {
                    setReady(true);
                  }
                }}
                onCanPlay={() => {
                  if (videoRef.current && videoRef.current.videoWidth > 0) {
                    setReady(true);
                  }
                }}
                className="h-full w-full object-cover"
              />
              {!ready ? (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/60 text-sm text-white">
                  {t("cameraLoading")}
                </div>
              ) : null}
            </>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={handleFallbackFile}
          />
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border-subtle px-4 py-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={unavailable}
            onClick={() => {
              setReady(false);
              setFacingMode((prev) => (prev === "environment" ? "user" : "environment"));
            }}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            <span>{t("cameraSwitch")}</span>
          </Button>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className="h-4 w-4" aria-hidden="true" />
              <span>{t("cameraUploadFallback")}</span>
            </Button>
            {!unavailable ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={!ready || capturing}
                onClick={handleCapture}
              >
                <Camera className="h-4 w-4" aria-hidden="true" />
                <span>{t("cameraCapture")}</span>
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
