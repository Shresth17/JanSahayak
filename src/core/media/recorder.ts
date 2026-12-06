import { negotiateRecorderMimeType, RECORDER_AUDIO_BITS_PER_SECOND } from "./mime";

export type RecorderStartFailure = "permission_denied" | "unsupported" | "error";

export interface RecordedAudioClip {
  blob: Blob;
  file: File;
  mimeType: string;
  durationMs: number;
}

export interface ActiveRecordingSession {
  mimeType: string;
  stop: () => Promise<RecordedAudioClip>;
  cancel: () => void;
}

export function isVoiceRecordingSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof MediaRecorder !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia)
  );
}

export async function startVoiceRecording(options: {
  maxSeconds: number;
  onTick?: (elapsedMs: number) => void;
  onAutoStop?: (clip: RecordedAudioClip) => void;
}): Promise<
  | { ok: true; session: ActiveRecordingSession }
  | { ok: false; reason: RecorderStartFailure }
> {
  if (!isVoiceRecordingSupported()) {
    return { ok: false, reason: "unsupported" };
  }

  const negotiatedMime = negotiateRecorderMimeType();
  if (negotiatedMime === null) {
    return { ok: false, reason: "unsupported" };
  }

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    if (
      err instanceof DOMException &&
      (err.name === "NotAllowedError" || err.name === "PermissionDeniedError")
    ) {
      return { ok: false, reason: "permission_denied" };
    }
    return { ok: false, reason: "error" };
  }

  const chunks: BlobPart[] = [];
  const recorderOptions: MediaRecorderOptions = {
    audioBitsPerSecond: RECORDER_AUDIO_BITS_PER_SECOND,
    ...(negotiatedMime ? { mimeType: negotiatedMime } : {}),
  };
  const recorder = new MediaRecorder(stream, recorderOptions);
  const actualMime = recorder.mimeType || negotiatedMime || "audio/webm";
  const startedAt = Date.now();
  let cancelled = false;
  let stopped = false;

  const cleanupTracks = () => {
    for (const track of stream.getTracks()) {
      track.stop();
    }
  };

  let tickInterval: ReturnType<typeof setInterval> | null = null;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;

  const stopPromise = new Promise<RecordedAudioClip>((resolve) => {
    recorder.ondataavailable = (evt) => {
      if (evt.data && evt.data.size > 0) {
        chunks.push(evt.data);
      }
    };

    recorder.onstop = () => {
      if (tickInterval) clearInterval(tickInterval);
      if (maxTimer) clearTimeout(maxTimer);
      cleanupTracks();

      const durationMs = Math.max(250, Date.now() - startedAt);
      const blob = new Blob(chunks, { type: actualMime });
      const ext = actualMime.includes("ogg") ? "ogg" : actualMime.includes("mp4") ? "m4a" : "webm";
      const file = new File([blob], `voice-${Date.now()}.${ext}`, {
        type: actualMime,
        lastModified: Date.now(),
      });
      const clip: RecordedAudioClip = { blob, file, mimeType: actualMime, durationMs };
      if (!cancelled && stopped) {
        resolve(clip);
      } else if (!cancelled) {
        options.onAutoStop?.(clip);
        resolve(clip);
      }
    };
  });

  tickInterval = setInterval(() => {
    options.onTick?.(Date.now() - startedAt);
  }, 250);

  maxTimer = setTimeout(() => {
    if (recorder.state !== "inactive") {
      recorder.stop();
    }
  }, options.maxSeconds * 1000);

  recorder.start(250);

  return {
    ok: true,
    session: {
      mimeType: actualMime,
      stop: async () => {
        stopped = true;
        if (recorder.state !== "inactive") {
          recorder.stop();
        }
        return stopPromise;
      },
      cancel: () => {
        cancelled = true;
        if (tickInterval) clearInterval(tickInterval);
        if (maxTimer) clearTimeout(maxTimer);
        if (recorder.state !== "inactive") {
          recorder.stop();
        }
        cleanupTracks();
      },
    },
  };
}
