"use client";

import * as React from "react";
import Link from "next/link";
import { Eye, EyeOff, Loader2, ShieldAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useForm, type FieldValues } from "react-hook-form";
import { AppError } from "@/core/api/errors";
import type { AuthFieldSpec, AuthProvider, AuthResult } from "@/core/auth/registry";
import { getTelemetry } from "@/core/privacy/scrubber";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { cn } from "@/shared/utils/cn";
import { createZodResolver } from "@/shared/utils/zodFormResolver";

export interface AuthFormProps {
  provider: AuthProvider;
  consentVersion: string;
  onSuccess: (result: AuthResult) => void;
  submitOverrideLabelKey?: string;
}

export function AuthForm({
  provider,
  consentVersion,
  onSuccess,
  submitOverrideLabelKey,
}: AuthFormProps): React.ReactElement {
  const t = useTranslations();
  const [stepIndex, setStepIndex] = React.useState(0);
  const [carry, setCarry] = React.useState<Record<string, unknown>>({});
  const [revealedFields, setRevealedFields] = React.useState<Record<string, boolean>>({});
  const [serverError, setServerError] = React.useState<AppError | null>(null);
  const [cooldownSeconds, setCooldownSeconds] = React.useState(0);

  React.useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldownSeconds]);

  const effectiveCarry = React.useMemo(
    () => ({ ...carry, consentVersion }),
    [carry, consentVersion],
  );

  const currentStep = provider.steps[stepIndex] ?? provider.steps[0];
  if (!currentStep) {
    return <Alert tone="danger">{t("errors.server")}</Alert>;
  }

  return (
    <AuthStepForm
      key={`${provider.id}:${currentStep.id}`}
      step={currentStep}
      carry={effectiveCarry}
      revealedFields={revealedFields}
      onToggleReveal={(name) =>
        setRevealedFields((prev) => ({ ...prev, [name]: !prev[name] }))
      }
      serverError={serverError}
      cooldownSeconds={cooldownSeconds}
      submitOverrideLabelKey={submitOverrideLabelKey}
      onRetryClear={() => setServerError(null)}
      onSubmitStep={async (values) => {
        setServerError(null);
        try {
          const outcome = await currentStep.submit(values, effectiveCarry);
          if ("next" in outcome) {
            const nextIdx = provider.steps.findIndex((s) => s.id === outcome.next);
            if (outcome.carry) setCarry(outcome.carry);
            if (nextIdx >= 0) setStepIndex(nextIdx);
            return;
          }
          onSuccess(outcome.done);
        } catch (err) {
          const appErr =
            err instanceof AppError
              ? err
              : new AppError({
                  status: 500,
                  code: "SERVER_ERROR",
                  messageKey: "errors.server",
                });
          setServerError(appErr);
          if (appErr.status === 429) {
            setCooldownSeconds(appErr.retryAfterS ?? 60);
          }
          getTelemetry().track("auth_submit_error", { code: appErr.code, status: appErr.status });
        }
      }}
    />
  );
}

function buildDefaultValues(step: NonNullable<AuthProvider["steps"][number]>): FieldValues {
  const defaults: Record<string, unknown> = {};
  for (const field of step.fields) {
    defaults[field.name] = "";
  }
  if (step.requiresConsent !== false) {
    defaults.consent = false;
  }
  return defaults;
}

function AuthStepForm({
  step,
  revealedFields,
  onToggleReveal,
  serverError,
  cooldownSeconds,
  submitOverrideLabelKey,
  onRetryClear,
  onSubmitStep,
}: {
  step: NonNullable<AuthProvider["steps"][number]>;
  carry: Record<string, unknown>;
  revealedFields: Record<string, boolean>;
  onToggleReveal: (name: string) => void;
  serverError: AppError | null;
  cooldownSeconds: number;
  submitOverrideLabelKey?: string;
  onRetryClear: () => void;
  onSubmitStep: (values: Record<string, unknown>) => Promise<void>;
}): React.ReactElement {
  const t = useTranslations();

  const resolver = React.useMemo(
    () => createZodResolver<FieldValues>(step.schema),
    [step.schema],
  );

  const {
    register,
    handleSubmit,
    formState: { errors, isValid, isSubmitting },
  } = useForm<FieldValues>({
    resolver,
    mode: "onChange",
    defaultValues: buildDefaultValues(step),
  });

  const isLocked = isSubmitting || cooldownSeconds > 0;
  const submitLabelKey = submitOverrideLabelKey ?? step.submitLabelKey ?? "auth.common.submit";

  const translateError = (rawMsg: unknown): string => {
    if (typeof rawMsg !== "string" || !rawMsg) return t("errors.validation");
    try {
      return t(rawMsg);
    } catch {
      return rawMsg;
    }
  };

  return (
    <form
      noValidate
      onSubmit={handleSubmit((vals) => onSubmitStep(vals as Record<string, unknown>))}
      className="space-y-5"
    >
      {serverError ? (
        <Alert tone={serverError.status === 429 ? "warning" : "danger"} className="space-y-2">
          <div className="flex items-start gap-2">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-medium">
                {serverError.status === 429
                  ? t("auth.common.rateLimitNotice", {
                      seconds: cooldownSeconds || serverError.retryAfterS || 60,
                    })
                  : translateError(serverError.messageKey)}
              </p>
              {serverError.code === "NETWORK_ERROR" ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    onRetryClear();
                  }}
                >
                  {t("app.retry")}
                </Button>
              ) : null}
            </div>
          </div>
        </Alert>
      ) : null}

      {step.fields.map((field) => (
        <FieldRow
          key={field.name}
          field={field}
          register={register}
          errorMessage={
            errors[field.name]?.message ? translateError(errors[field.name]?.message) : undefined
          }
          revealed={Boolean(revealedFields[field.name])}
          onToggleReveal={() => onToggleReveal(field.name)}
          disabled={isSubmitting}
        />
      ))}

      {step.requiresConsent !== false ? (
        <div className="space-y-1.5">
          <label className="flex items-start gap-3 rounded-xl border border-border-subtle bg-surface-muted/60 p-3 text-sm text-ink cursor-pointer">
            <input
              type="checkbox"
              disabled={isSubmitting}
              aria-invalid={Boolean(errors.consent)}
              {...register("consent")}
              className="mt-0.5 h-5 w-5 shrink-0 rounded border-border-strong accent-primary"
            />
            <span className="leading-snug">
              {t("auth.common.consentPrefix")}
              <Link
                href="/legal/privacy"
                className="font-semibold text-primary underline underline-offset-2"
              >
                {t("auth.common.privacyLink")}
              </Link>
              {t("auth.common.consentMiddle")}
              <Link
                href="/legal/terms"
                className="font-semibold text-primary underline underline-offset-2"
              >
                {t("auth.common.termsLink")}
              </Link>
              {t("auth.common.consentSuffix")}
            </span>
          </label>
          {errors.consent?.message ? (
            <p className="text-xs font-medium text-danger" role="alert">
              {translateError(errors.consent.message)}
            </p>
          ) : null}
        </div>
      ) : null}

      <Button
        type="submit"
        size="lg"
        className="w-full"
        disabled={!isValid || isLocked}
      >
        {isSubmitting ? (
          <>
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
            <span>{t("auth.common.submitting")}</span>
          </>
        ) : cooldownSeconds > 0 ? (
          <span>{t("auth.common.rateLimitNotice", { seconds: cooldownSeconds })}</span>
        ) : (
          <span>{t(submitLabelKey)}</span>
        )}
      </Button>
    </form>
  );
}

function FieldRow({
  field,
  register,
  errorMessage,
  revealed,
  onToggleReveal,
  disabled,
}: {
  field: AuthFieldSpec;
  register: ReturnType<typeof useForm<FieldValues>>["register"];
  errorMessage?: string;
  revealed: boolean;
  onToggleReveal: () => void;
  disabled: boolean;
}): React.ReactElement {
  const t = useTranslations();
  const inputId = `auth-field-${field.name}`;
  const helpId = field.helpKey ? `${inputId}-help` : undefined;
  const errId = errorMessage ? `${inputId}-err` : undefined;
  const describedBy = [helpId, errId].filter(Boolean).join(" ") || undefined;

  if (field.kind === "phone_in") {
    return (
      <div className="space-y-1.5">
        <label htmlFor={inputId} className="block text-sm font-semibold text-ink">
          {t(field.labelKey)}
        </label>
        <div className="flex items-stretch">
          <span
            aria-hidden="true"
            className="inline-flex min-h-12 items-center rounded-s-xl border border-e-0 border-border-strong bg-surface-muted px-3.5 text-base font-semibold text-ink"
          >
            +91
          </span>
          <Input
            id={inputId}
            type="tel"
            inputMode="numeric"
            autoComplete="tel-national"
            maxLength={14}
            disabled={disabled}
            placeholder={field.placeholderKey ? t(field.placeholderKey) : undefined}
            aria-invalid={Boolean(errorMessage)}
            aria-describedby={describedBy}
            className="rounded-s-none"
            {...register(field.name)}
          />
        </div>
        {field.helpKey ? (
          <p id={helpId} className="text-xs text-ink-muted">
            {t(field.helpKey)}
          </p>
        ) : null}
        {errorMessage ? (
          <p id={errId} role="alert" className="text-xs font-medium text-danger">
            {errorMessage}
          </p>
        ) : null}
      </div>
    );
  }

  const isSecret = Boolean(field.secret);
  const inputType = isSecret && !revealed ? "password" : "text";

  return (
    <div className="space-y-1.5">
      <label htmlFor={inputId} className="block text-sm font-semibold text-ink">
        {t(field.labelKey)}
      </label>
      <div className="relative">
        <Input
          id={inputId}
          type={inputType}
          inputMode={field.kind === "numeric_code" ? "numeric" : "text"}
          autoComplete="off"
          maxLength={field.length}
          disabled={disabled}
          aria-invalid={Boolean(errorMessage)}
          aria-describedby={describedBy}
          className={cn(
            field.kind === "numeric_code" && "tracking-[0.35em] font-semibold",
            isSecret && "pe-12",
          )}
          {...register(field.name)}
        />
        {isSecret ? (
          <button
            type="button"
            onClick={onToggleReveal}
            aria-label={revealed ? t("auth.common.hideCode") : t("auth.common.showCode")}
            className="absolute inset-y-0 end-1 inline-flex min-w-10 items-center justify-center rounded-lg text-ink-secondary hover:text-ink"
          >
            {revealed ? (
              <EyeOff className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Eye className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        ) : null}
      </div>
      {field.helpKey ? (
        <p id={helpId} className="text-xs text-ink-muted">
          {t(field.helpKey)}
        </p>
      ) : null}
      {errorMessage ? (
        <p id={errId} role="alert" className="text-xs font-medium text-danger">
          {errorMessage}
        </p>
      ) : null}
    </div>
  );
}
