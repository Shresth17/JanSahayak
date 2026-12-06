"use client";

import * as React from "react";
import { User } from "lucide-react";
import { useTranslations } from "next-intl";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { ensureDefaultAuthProvidersRegistered } from "@/core/auth/providers";
import { resolveAuthProviderForMethod } from "@/core/auth/registry";
import { AuthForm } from "@/features/auth";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { createZodResolver } from "@/shared/utils/zodFormResolver";
import type { ProfileSectionProps } from "../registry";

ensureDefaultAuthProvidersRegistered();

const PersonalSchema = z.object({
  display_name: z.string().max(120, "errors.validation"),
});

type PersonalForm = z.infer<typeof PersonalSchema>;

export function PersonalInfoSection({
  me,
  config,
  onUpdateMe,
  isSaving,
  fieldErrors,
}: ProfileSectionProps): React.ReactElement {
  const t = useTranslations("profile");
  const appT = useTranslations("app");
  const [changingNumber, setChangingNumber] = React.useState(false);
  const [numberSavedMsg, setNumberSavedMsg] = React.useState(false);

  const {
    register,
    handleSubmit,
    reset,
    formState: { isDirty, errors },
  } = useForm<PersonalForm>({
    resolver: createZodResolver(PersonalSchema),
    defaultValues: { display_name: me.display_name ?? "" },
  });

  React.useEffect(() => {
    reset({ display_name: me.display_name ?? "" });
  }, [me.display_name, reset]);

  const provider = React.useMemo(
    () => resolveAuthProviderForMethod(config.auth.method),
    [config.auth.method],
  );

  return (
    <div className="space-y-4">
      <form
        onSubmit={handleSubmit(async (vals) => {
          try {
            await onUpdateMe({ display_name: vals.display_name.trim() });
            reset(vals);
          } catch {
            // Error surfaced via ProfileView mutation state
          }
        })}
        className="space-y-4"
      >
        <div className="space-y-1.5">
          <label htmlFor="prof-display-name" className="block text-sm font-semibold text-ink">
            {t("sections.personal")}
          </label>
          <Input
            id="prof-display-name"
            disabled={isSaving}
            aria-invalid={Boolean(errors.display_name || fieldErrors?.display_name)}
            {...register("display_name")}
          />
          {fieldErrors?.display_name ? (
            <p className="text-xs text-danger" role="alert">
              {fieldErrors.display_name}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <p className="text-sm font-semibold text-ink">{t("phoneMaskedLabel")}</p>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-subtle bg-surface-muted px-3.5 py-2.5">
            <span className="inline-flex items-center gap-2 font-mono text-sm font-semibold text-ink">
              <User className="h-4 w-4 text-ink-muted" aria-hidden="true" />
              <span>{me.phone_masked}</span>
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setNumberSavedMsg(false);
                setChangingNumber((prev) => !prev);
              }}
            >
              {changingNumber ? appT("cancel") : t("changeNumber")}
            </Button>
          </div>
        </div>

        {isDirty ? (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/5 px-3.5 py-2.5">
            <span className="text-xs font-medium text-ink">{t("unsavedChanges")}</span>
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={() => reset()}>
                {appT("cancel")}
              </Button>
              <Button type="submit" size="sm" disabled={isSaving}>
                {isSaving ? appT("saving") : appT("save")}
              </Button>
            </div>
          </div>
        ) : null}
      </form>

      {numberSavedMsg ? <Alert tone="success">{appT("saved")}</Alert> : null}

      {changingNumber ? (
        <div className="rounded-xl border border-border-subtle bg-canvas p-4 space-y-3">
          <p className="text-xs text-ink-secondary">{t("changeNumberNote")}</p>
          <AuthForm
            provider={provider}
            consentVersion={config.auth.consentVersion}
            submitOverrideLabelKey="profile.changeNumber"
            onSuccess={() => {
              setChangingNumber(false);
              setNumberSavedMsg(true);
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
