"use client";

import * as React from "react";
import { Mic, Pause, Play, RotateCcw, Square, Trash2, Upload } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  isVoiceRecordingSupported,
  startVoiceRecording,
  type ActiveRecordingSession,
  type RecordedAudioClip,
} from "@/core/media/recorder";
import { Button } from "@/shared/ui/Button";

export interface StagedAudioClip {
  file: File;
  previewUrl: string;
  durationMs: number;
}

function formatTimer(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function AudioRecorderControl({
  maxSeconds,
  stagedAudio,
  onStageAudio,
  onClearAudio,
  disabled,
}: {
  maxSeconds: number;
  stagedAudio: StagedAudioClip | null;
  onStageAudio: (clip: StagedAudioClip) => void;
  onClearAudio: () => void;
  disabled?: boolean;
}): React.ReactElement {
  const t = useTranslations("chat");
  const [isRecording, setIsRecording] = React.useState(false);
  const [elapsedMs, setElapsedMs] = React.useState(0);
  const [failureReason, setFailureReason] = React.useState<
    "permission_denied" | "unsupported" | "error" | null
  >(null);
  const [previewPlaying, setPreviewPlaying] = React.useState(false);

  const sessionRef = React.useRef<ActiveRecordingSession | null>(null);
  const audioElRef = React.useRef<HTMLAudioElement | null>(null);
  const uploadInputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    return () => {
      sessionRef.current?.cancel();
      audioElRef.current?.pause();
    };
  }, []);

  const stageRecordedClip = (clip: RecordedAudioClip) => {
    const url = URL.createObjectURL(clip.blob);
    onStageAudio({ file: clip.file, previewUrl: url, durationMs: clip.durationMs });
  };

  const handleToggleRecord = async () => {
    if (isRecording) {
      const sess = sessionRef.current;
      sessionRef.current = null;
      setIsRecording(false);
      if (sess) {
        const clip = await sess.stop();
        stageRecordedClip(clip);
      }
      return;
    }

    setFailureReason(null);
    setElapsedMs(0);

    const started = await startVoiceRecording({
      maxSeconds,
      onTick: (ms) => setElapsedMs(ms),
      onAutoStop: (clip) => {
        sessionRef.current = null;
        setIsRecording(false);
        stageRecordedClip(clip);
      },
    });

    if (!started.ok) {
      setFailureReason(started.reason);
      return;
    }

    sessionRef.current = started.session;
    setIsRecording(true);
  };

  const handleUploadAudioFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    onStageAudio({ file, previewUrl: url, durationMs: 0 });
    setFailureReason(null);
    e.target.value = "";
  };

  const togglePreviewPlayback = () => {
    if (!stagedAudio) return;
    if (!audioElRef.current || audioElRef.current.src !== stagedAudio.previewUrl) {
      audioElRef.current?.pause();
      const el = new Audio(stagedAudio.previewUrl);
      el.onended = () => setPreviewPlaying(false);
      audioElRef.current = el;
    }
    if (previewPlaying) {
      audioElRef.current.pause();
      setPreviewPlaying(false);
    } else {
      void audioElRef.current.play();
      setPreviewPlaying(true);
    }
  };

  const isSupported = React.useSyncExternalStore(
    () => () => {},
    isVoiceRecordingSupported,
    () => true,
  );
  const showUploadFallback = failureReason !== null || !isSupported;

  return (
    <div className="min-w-0 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="md"
          variant={isRecording ? "danger" : "outline"}
          disabled={disabled}
          aria-label={isRecording ? t("stopRecording") : t("speak")}
          title={isRecording ? t("stopRecording") : t("recordVoice")}
          onClick={() => void handleToggleRecord()}
          className={isRecording ? "animate-pulse" : undefined}
        >
          {isRecording ? (
            <Square className="h-5 w-5" aria-hidden="true" />
          ) : (
            <Mic className="h-5 w-5 text-primary" aria-hidden="true" />
          )}
          {isRecording ? t("stopRecording") : t("speak")}
        </Button>

        {isRecording ? (
          <span
            role="status"
            className="inline-flex items-center gap-2 rounded-full bg-danger-soft px-3 py-1 text-xs font-semibold text-danger"
          >
            <span className="h-2 w-2 rounded-full bg-danger animate-ping" aria-hidden="true" />
            <span>
              {t("recordingActive")} {formatTimer(elapsedMs)} / {formatTimer(maxSeconds * 1000)}
            </span>
          </span>
        ) : null}

        {stagedAudio && !isRecording ? (
          <div className="flex items-center gap-1.5 rounded-xl border border-border-subtle bg-surface-muted px-2.5 py-1 text-xs">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={togglePreviewPlayback}
              aria-label={previewPlaying ? t("pausePreview") : t("playPreview")}
              className="min-h-9 px-2"
            >
              {previewPlaying ? (
                <Pause className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Play className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{previewPlaying ? t("pausePreview") : t("playPreview")}</span>
            </Button>
            {stagedAudio.durationMs > 0 ? (
              <span className="font-mono text-ink-secondary">
                {formatTimer(stagedAudio.durationMs)}
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => {
                audioElRef.current?.pause();
                setPreviewPlaying(false);
                onClearAudio();
                void handleToggleRecord();
              }}
              aria-label={t("reRecord")}
              title={t("reRecord")}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-secondary hover:bg-surface cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => {
                audioElRef.current?.pause();
                setPreviewPlaying(false);
                onClearAudio();
              }}
              aria-label={t("cancelReply")}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-danger hover:bg-surface cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </div>

      {showUploadFallback ? (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
          {failureReason === "permission_denied" ? (
            <span>{t("micPermissionDenied")}</span>
          ) : null}
          <input
            ref={uploadInputRef}
            type="file"
            accept="audio/*"
            className="hidden"
            onChange={handleUploadAudioFile}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => uploadInputRef.current?.click()}
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t("uploadAudioFallback")}</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}
