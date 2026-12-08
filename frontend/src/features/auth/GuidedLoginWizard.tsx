"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight, Mic } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { z } from "zod";
import { apiFetch } from "@/core/api/http";
import { AppError } from "@/core/api/errors";
import {
  GeoOptionSchema,
  LoginResponseSchema,
  MePatchSchema,
  MeResponseSchema,
  type PortalConfig,
} from "@/core/api/schemas";
import {
  extractIndianMobileDigits,
  isValidIndianMobileDigits,
  normalizeIndianPhoneToE164,
} from "@/core/auth/phone";
import { getTelemetry } from "@/core/privacy/scrubber";
import { usePortalPreferences } from "@/shared/hooks/usePortalPreferences";
import { resolveLocalizedText } from "@/shared/i18n/registry";
import hindi from "@/shared/i18n/hi.json";
import {
  cleanSpokenName,
  hindiGeoLabels,
  matchSpokenGeoOption,
  parseSpokenDigits,
} from "./voiceGuidance";

type RecognitionEvent = { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> };
type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  abort: () => void;
};
type RecognitionWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};
type Step = { id: string; kind: "phone" | "pin" | "name" | "location" | "extra" };
const button =
  "min-h-12 rounded-xl border border-border-strong px-4 py-2 font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
const primary = `${button} bg-primary text-primary-foreground`;
const inputClass =
  "min-h-12 w-full rounded-xl border border-border-strong bg-surface px-4 text-lg text-ink";

export function GuidedLoginWizard({
  config,
  onComplete,
  onAuthenticated,
  startPostAuth = false,
}: {
  config?: PortalConfig;
  onComplete: (isNewUser: boolean) => void;
  onAuthenticated?: () => void;
  startPostAuth?: boolean;
}): React.ReactElement {
  const t = useTranslations("auth.wizard");
  const allT = useTranslations();
  const locale = usePortalPreferences((s) => s.locale);
  const setVoiceLocale = usePortalPreferences((s) => s.setVoiceLocale);
  const queryClient = useQueryClient();
  const [stepId, setStepId] = React.useState(startPostAuth ? "name" : "phone");
  const [phone, setPhone] = React.useState("");
  const [code, setCode] = React.useState("");
  const [showCode, setShowCode] = React.useState(false);
  const [challenge, setChallenge] = React.useState("");
  const [name, setName] = React.useState("");
  const [location, setLocation] = React.useState<Record<string, string>>({});
  const [extra, setExtra] = React.useState<Record<string, string>>({});
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [voiceState, setVoiceState] = React.useState<
    "idle" | "speaking" | "unavailable" | "blocked"
  >("idle");
  const [listening, setListening] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [cooldown, setCooldown] = React.useState(0);
  const [saveFailed, setSaveFailed] = React.useState(false);
  const [finishing, setFinishing] = React.useState(false);
  const retrySpeech = React.useRef<(() => void) | null>(null);
  const recognition = React.useRef<Recognition | null>(null);
  const voiceTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAudioCancel = React.useRef(0);
  const watchdog = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const completionTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const utterance = React.useRef<SpeechSynthesisUtterance | null>(null);
  const otp = config?.auth.method === "phone_otp";
  const steps: Step[] = [
    { id: "phone", kind: "phone" },
    ...(otp ? [{ id: "pin", kind: "pin" } as const] : []),
    { id: "name", kind: "name" },
    ...(config?.location.levels ?? [])
      .filter((level) => !level.parentLevelId || Boolean(location[level.parentLevelId]))
      .map((level): Step => ({ id: `location:${level.id}`, kind: "location" })),
    ...(config?.profileFields ?? []).map((field): Step => ({
      id: `extra:${field.id}`,
      kind: "extra",
    })),
  ];
  const index = Math.max(
    0,
    steps.findIndex((s) => s.id === stepId),
  );
  const step = steps[index]!;
  const id = step.id.split(":")[1] ?? "";
  const level = config?.location.levels.find((item) => item.id === id);
  const field = config?.profileFields.find((item) => item.id === id);
  const labelFor = (item: typeof level | typeof field, lang: string) => {
    if (!item) return "";
    if (item.label) return resolveLocalizedText(item.label, lang);
    if (item.labelKey) {
      try {
        return allT(item.labelKey);
      } catch {
        return item.id;
      }
    }
    return item.id;
  };
  const label = labelFor(level ?? field, locale);
  const hindiLabel = labelFor(level ?? field, "hi");
  const showPin =
    step.kind === "pin" ||
    (step.kind === "phone" && !!config && !otp && isValidIndianMobileDigits(phone));
  const promptKey = showPin
    ? otp
      ? "promptOtp"
      : "promptPin"
    : step.kind === "phone"
      ? "promptPhone"
      : step.kind === "name"
        ? "promptName"
        : "promptField";
  const prompt = hindi.auth.wizard[promptKey].replace("{field}", hindiLabel);
  const parent = level?.parentLevelId ? location[level.parentLevelId] : undefined;
  const geo = useQuery({
    queryKey: ["geo", level?.id, parent ?? "root"],
    queryFn: () =>
      apiFetch(
        `/api/geo/${encodeURIComponent(level!.id)}${parent ? `?parent_id=${encodeURIComponent(parent)}` : ""}`,
        z.array(GeoOptionSchema),
      ),
    enabled:
      step.kind === "location" &&
      level?.source === "api" &&
      (!level.parentLevelId || Boolean(parent)),
  });
  const stopAudio = React.useCallback(() => {
    retrySpeech.current = null;
    if (voiceTimer.current) clearTimeout(voiceTimer.current);
    if (watchdog.current) clearTimeout(watchdog.current);
    voiceTimer.current = null;
    watchdog.current = null;
    if (utterance.current) {
      utterance.current = null;
      lastAudioCancel.current = Date.now();
      window.speechSynthesis?.cancel();
    }
  }, []);
  const stopRecognition = React.useCallback(() => {
    const active = recognition.current;
    recognition.current = null;
    if (active) {
      active.onresult = null;
      active.onerror = null;
      active.onend = null;
      active.abort();
    }
  }, []);
  const speak = React.useCallback(
    (message: string, after?: () => void, retryOnGesture = false) => {
      stopAudio();
      if (
        typeof window === "undefined" ||
        !window.speechSynthesis ||
        typeof SpeechSynthesisUtterance === "undefined"
      ) {
        setVoiceState("unavailable");
        after?.();
        return;
      }
      const play = () => {
        const u = new SpeechSynthesisUtterance(message);
        u.lang = "hi-IN";
        u.rate = 0.9;
        const voice = window.speechSynthesis.getVoices().find((v) => /^hi(?:-|$)/i.test(v.lang));
        if (voice) u.voice = voice;
        utterance.current = u;
        u.onstart = () => {
          if (utterance.current === u) {
            retrySpeech.current = null;
            if (watchdog.current) clearTimeout(watchdog.current);
            setVoiceState("speaking");
          }
        };
        u.onend = () => {
          if (utterance.current === u) {
            retrySpeech.current = null;
            utterance.current = null;
            setVoiceState("idle");
            after?.();
          }
        };
        u.onerror = () => {
          if (utterance.current === u) {
            utterance.current = null;
            setVoiceState("blocked");
            after?.();
          }
        };
        try {
          watchdog.current = setTimeout(() => {
            if (utterance.current === u) {
              utterance.current = null;
              window.speechSynthesis.cancel();
              setVoiceState("blocked");
              after?.();
            }
          }, 4000);
          window.speechSynthesis.speak(u);
        } catch {
          utterance.current = null;
          setVoiceState("blocked");
          after?.();
        }
      };
      // Some browsers defer speech until the first interaction. Retry the real
      // question in that gesture, including when the first attempt stayed silent.
      if (retryOnGesture)
        retrySpeech.current = () => {
          stopAudio();
          play();
        };
      const cancelDelay = lastAudioCancel.current + 60 - Date.now();
      if (cancelDelay > 0) voiceTimer.current = setTimeout(play, cancelDelay);
      else play();
    },
    [stopAudio],
  );
  React.useEffect(
    () => () => {
      stopRecognition();
      stopAudio();
      if (completionTimer.current) clearTimeout(completionTimer.current);
    },
    [stopAudio, stopRecognition],
  );
  React.useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((n) => Math.max(0, n - 1)), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);
  React.useEffect(() => {
    const timer = setTimeout(() => speak(prompt, undefined, true), 0);
    const retry = () => retrySpeech.current?.();
    window.addEventListener("click", retry, true);
    window.addEventListener("keydown", retry, true);
    return () => {
      window.removeEventListener("click", retry, true);
      window.removeEventListener("keydown", retry, true);
      clearTimeout(timer);
      stopRecognition();
      stopAudio();
    };
  }, [stepId, prompt, speak, stopAudio, stopRecognition]);
  const changeStep = (next: string) => {
    stopRecognition();
    stopAudio();
    setListening(false);
    setError("");
    setNotice("");
    setStepId(next);
  };
  const finishWithSpeech = (message: string, isNewUser: boolean) => {
    setFinishing(true);
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      if (completionTimer.current) clearTimeout(completionTimer.current);
      completionTimer.current = null;
      onComplete(isNewUser);
    };
    completionTimer.current = setTimeout(finish, 8000);
    speak(message, finish);
  };
  const updatePhone = (value: string) => {
    stopRecognition();
    setListening(false);
    setPhone(extractIndianMobileDigits(value).slice(0, 10));
    setCode("");
    setShowCode(false);
    setError("");
  };
  const updateLocation = (key: string, value: string) => {
    setLocation((previous) => {
      const next = { ...previous };
      if (value) next[key] = value;
      else delete next[key];
      const cleared = new Set([key]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const child of config?.location.levels ?? [])
          if (child.parentLevelId && cleared.has(child.parentLevelId) && !cleared.has(child.id)) {
            cleared.add(child.id);
            delete next[child.id];
            changed = true;
          }
      }
      return next;
    });
  };
  const startMic = () => {
    stopAudio();
    stopRecognition();
    setVoiceState("idle");
    const Ctor =
      (window as RecognitionWindow).SpeechRecognition ??
      (window as RecognitionWindow).webkitSpeechRecognition;
    if (!Ctor) {
      setNotice(t("micDenied"));
      return;
    }
    const active = new Ctor();
    recognition.current = active;
    active.lang = "hi-IN";
    active.interimResults = true;
    active.continuous = false;
    active.onresult = (event) => {
      if (recognition.current !== active) return;
      const transcript = Array.from(event.results)
        .map((result) => result[0].transcript)
        .join(" ");
      if (!Array.from(event.results).some((result) => result.isFinal)) return;
      stopRecognition();
      setListening(false);
      if (showPin) {
        setCode(parseSpokenDigits(transcript).slice(0, otp ? 6 : 4));
      } else if (step.kind === "phone") {
        const digits = parseSpokenDigits(transcript).slice(0, 10);
        updatePhone(digits);
        setNotice(isValidIndianMobileDigits(digits) ? t("phoneConfirmed") : t("invalidPhone"));
        speak(
          isValidIndianMobileDigits(digits)
            ? hindi.auth.wizard.phoneConfirmed
            : hindi.auth.wizard.promptPhoneError,
        );
      } else if (step.kind === "name") {
        const clean = cleanSpokenName(transcript);
        setName(clean);
        setNotice(t("nameConfirmed"));
        speak(clean);
      } else if (step.kind === "location" && level?.source === "api") {
        const match = matchSpokenGeoOption(transcript, geo.data ?? []);
        if (match) {
          updateLocation(id, match.id);
          setNotice(t("selected", { value: hindiGeoLabels[match.id] ?? match.label }));
          speak(hindiGeoLabels[match.id] ?? match.label);
        } else {
          setNotice(t("noMatch"));
          speak(hindi.auth.wizard.promptNoMatch);
        }
      } else if (step.kind === "location") updateLocation(id, transcript.trim());
      else if (step.kind === "extra") setExtra((prev) => ({ ...prev, [id]: transcript.trim() }));
    };
    active.onerror = () => {
      if (recognition.current === active) {
        recognition.current = null;
        setListening(false);
        setNotice(t("micDenied"));
      }
    };
    active.onend = () => {
      if (recognition.current === active) {
        recognition.current = null;
        setListening(false);
      }
    };
    try {
      active.start();
      setListening(true);
    } catch {
      recognition.current = null;
      setNotice(t("micDenied"));
    }
  };
  const save = async (nextLocation = location, nextExtra = extra, nextName = name) => {
    setBusy(true);
    setError("");
    setSaveFailed(false);
    try {
      const patch = MePatchSchema.parse({
        display_name: nextName.trim() || undefined,
        preferred_locale: locale || "hi",
        preferred_voice_locale: "hi",
        default_location: nextLocation,
        profile_extra: nextExtra,
      });
      const updated = await apiFetch("/api/me", MeResponseSchema, { method: "PATCH", body: patch });
      queryClient.setQueryData(["me"], updated);
      setVoiceLocale("hi");
      finishWithSpeech(hindi.auth.wizard.promptSaved, true);
    } catch {
      setError(t("saveError"));
      setSaveFailed(true);
      speak(hindi.auth.wizard.promptSaveError);
    } finally {
      setBusy(false);
    }
  };
  const advance = async () => {
    setError("");
    if (step.kind === "phone") {
      const normalized = normalizeIndianPhoneToE164(phone);
      if (!normalized) {
        setError(t("invalidPhone"));
        speak(hindi.auth.wizard.promptPhoneError);
        return;
      }
      if (otp) {
        setBusy(true);
        try {
          const res = await apiFetch(
            "/api/auth/otp/request",
            z.object({ challenge_id: z.string() }),
            {
              method: "POST",
              body: {
                phone_e164: normalized,
                consent_version: config?.auth.consentVersion ?? "dpdp-v1.0",
              },
            },
          );
          setChallenge(res.challenge_id);
        } catch (err) {
          setError(t("genericError"));
          if (err instanceof AppError && err.status === 429) setCooldown(err.retryAfterS ?? 60);
          return;
        } finally {
          setBusy(false);
        }
        changeStep("pin");
        return;
      }
    }
    if (showPin) {
      if (code.length !== (otp ? 6 : 4)) {
        setError(t("invalidCode"));
        speak(hindi.auth.wizard.invalidCode);
        return;
      }
      setBusy(true);
      try {
        const body = otp
          ? { phone_e164: normalizeIndianPhoneToE164(phone), challenge_id: challenge, otp: code }
          : {
              phone_e164: normalizeIndianPhoneToE164(phone),
              access_code: code,
              consent_version: config?.auth.consentVersion ?? "dpdp-v1.0",
            };
        const result = await apiFetch(
          otp ? "/api/auth/otp/verify" : "/api/auth/login",
          LoginResponseSchema,
          { method: "POST", body },
        );
        onAuthenticated?.();
        if (!result.is_new_user || config?.features.onboardingProfile === false)
          finishWithSpeech(hindi.auth.wizard.promptWelcomeBack, result.is_new_user);
        else changeStep("name");
      } catch (err) {
        const appError = err instanceof AppError ? err : null;
        getTelemetry().track("auth_submit_error", {
          code: appError?.code ?? "SERVER_ERROR",
          status: appError?.status ?? 500,
        });
        if (appError?.status === 429) {
          setCooldown(appError.retryAfterS ?? 60);
          setError(t("rateLimit", { seconds: appError.retryAfterS ?? 60 }));
          speak(hindi.auth.wizard.promptWait);
        } else if (appError?.status === 401) {
          setError(t("wrongCode"));
          speak(hindi.auth.wizard.promptWrongCode);
        } else setError(t("genericError"));
      } finally {
        setBusy(false);
      }
      return;
    }
    const next = steps[index + 1];
    if (next) changeStep(next.id);
    else await save();
  };
  const skip = async () => {
    const clearedLocation = { ...location };
    const clearedExtra = { ...extra };
    const removed = new Set([id]);
    if (step.kind === "location") {
      let changed = true;
      while (changed) {
        changed = false;
        for (const child of config?.location.levels ?? [])
          if (child.parentLevelId && removed.has(child.parentLevelId) && !removed.has(child.id)) {
            removed.add(child.id);
            changed = true;
          }
      }
      for (const key of removed) delete clearedLocation[key];
    }
    if (step.kind === "extra") delete clearedExtra[id];
    if (step.kind === "location") updateLocation(id, "");
    if (step.kind === "extra")
      setExtra((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    if (step.kind === "name") setName("");
    const next = steps
      .slice(index + 1)
      .find((candidate) => candidate.kind !== "location" || !removed.has(candidate.id.slice(9)));
    if (next) changeStep(next.id);
    else await save(clearedLocation, clearedExtra, step.kind === "name" ? "" : name);
  };
  const isCredentialStep = step.kind === "phone" || step.kind === "pin";
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && !finishing && !cooldown && config) void advance();
      }}
    >
      <p className="text-sm font-semibold text-ink-secondary">
        {t("progress", { current: index + 1, total: steps.length })}
      </p>
      <progress
        className="block h-1.5 w-full accent-primary"
        value={index + 1}
        max={steps.length}
        aria-label={t("progress", { current: index + 1, total: steps.length })}
      />
      <h1 className="text-2xl font-bold text-ink" aria-live="polite">
        {t(promptKey, { field: label })}
      </h1>
      {voiceState === "unavailable" || voiceState === "blocked" ? (
        <p role="status">{t(voiceState === "unavailable" ? "audioUnavailable" : "voiceBlocked")}</p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-xl bg-danger/10 p-3 text-danger">
          {cooldown ? t("rateLimit", { seconds: cooldown }) : error}
        </p>
      ) : null}
      <fieldset className="space-y-4" disabled={busy || finishing}>
        {step.kind === "phone" && (
          <label className="block">
            <span className="text-sm font-semibold">{t("phone")}</span>
            <span className="mt-1 flex items-center gap-2">
              <span aria-hidden="true">+91</span>
              <input
                className={inputClass}
                aria-label={t("phone")}
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                value={phone}
                onChange={(e) => updatePhone(e.target.value)}
              />
            </span>
          </label>
        )}
        {showPin && (
          <label className="block" htmlFor="guided-code">
            <span className="text-sm font-semibold">{t(otp ? "otp" : "pin")}</span>
          </label>
        )}
        {showPin && (
          <div className="flex gap-2">
            <input
              id="guided-code"
              className={inputClass}
              type={showCode ? "text" : "password"}
              inputMode="numeric"
              autoComplete={otp ? "one-time-code" : "off"}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, otp ? 6 : 4))}
            />
            <button type="button" className={button} onClick={() => setShowCode(!showCode)}>
              {t(showCode ? "hide" : "show")}
            </button>
          </div>
        )}
        {!isCredentialStep &&
          (step.kind === "location" && level?.source === "api" ? (
            <div className="grid gap-2">
              {geo.isLoading ? <p>{t("loading")}</p> : null}
              {geo.isError ? (
                <div role="alert">
                  {t("loadError")}{" "}
                  <button type="button" className={button} onClick={() => void geo.refetch()}>
                    {t("retry")}
                  </button>
                </div>
              ) : null}
              {geo.data?.map((option) => (
                <div key={option.id} className="flex gap-2">
                  <button
                    type="button"
                    className={`${button} flex-1 text-start ${location[id] === option.id ? "border-primary bg-primary/10" : ""}`}
                    aria-pressed={location[id] === option.id}
                    onClick={() => {
                      updateLocation(id, option.id);
                      setNotice(
                        t("selected", { value: hindiGeoLabels[option.id] ?? option.label }),
                      );
                      speak(hindiGeoLabels[option.id] ?? option.label);
                    }}
                  >
                    <strong>{hindiGeoLabels[option.id] ?? option.label}</strong>{" "}
                    <span>{option.label}</span>
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <input
              className={inputClass}
              aria-label={step.kind === "name" ? t("name") : label}
              value={
                step.kind === "name"
                  ? name
                  : step.kind === "location"
                    ? (location[id] ?? "")
                    : (extra[id] ?? "")
              }
              onChange={(e) =>
                step.kind === "name"
                  ? setName(e.target.value)
                  : step.kind === "location"
                    ? updateLocation(id, e.target.value)
                    : setExtra((prev) => ({ ...prev, [id]: e.target.value }))
              }
            />
          ))}
        <button
          type="button"
          className={`${button} inline-flex items-center gap-2`}
          onClick={startMic}
          disabled={listening}
        >
          <Mic aria-hidden="true" size={20} />
          {listening ? t("listening") : t("mic")}
        </button>
        {notice && <p role="status">{notice}</p>}
        {step.kind === "phone" && (
          <p className="text-sm text-ink-secondary">
            {t("consent")}{" "}
            <Link className="text-primary underline" href="/legal/privacy">
              {t("privacy")}
            </Link>
            {" · "}
            <Link className="text-primary underline" href="/legal/terms">
              {t("terms")}
            </Link>
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-4">
          {step.kind !== "phone" && step.kind !== "name" ? (
            <button
              type="button"
              className={button}
              onClick={() => changeStep(steps[index - 1]?.id ?? "phone")}
              disabled={busy}
            >
              {t("back")}
            </button>
          ) : null}
          {["name", "location", "extra"].includes(step.kind) ? (
            <button type="button" className={button} onClick={() => void skip()} disabled={busy}>
              {t("skip")}
            </button>
          ) : null}
          <button
            type="submit"
            aria-label={t("next")}
            className={`${primary} ms-auto inline-flex items-center justify-center gap-2`}
            disabled={!config || cooldown > 0}
          >
            {t("next")} <ArrowRight size={20} aria-hidden="true" />
          </button>
        </div>
        {saveFailed ? (
          <button type="button" className={button} onClick={() => onComplete(true)}>
            {t("continue")}
          </button>
        ) : null}
      </fieldset>
    </form>
  );
}
