"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { NotificationPrefsSchema } from "@/core/api/schemas";
import { Button } from "@/shared/ui/Button";
import { createZodResolver } from "@/shared/utils/zodFormResolver";
import type { ProfileSectionProps } from "../registry";

type NotifForm = z.infer<typeof NotificationPrefsSchema>;

export function NotificationsSection({
  me,
  onUpdateMe,
  isSaving,
}: ProfileSectionProps): React.ReactElement {
  const t = useTranslations("profile");
  const appT = useTranslations("app");

  const defaultPrefs: NotifForm = React.useMemo(
    () => ({
      whatsapp: me.notification_prefs?.whatsapp ?? true,
      sms: me.notification_prefs?.sms ?? true,
      in_app: me.notification_prefs?.in_app ?? true,
    }),
    [me.notification_prefs],
  );

  const {
    register,
    handleSubmit,
    reset,
    formState: { isDirty },
  } = useForm<NotifForm>({
    resolver: createZodResolver(NotificationPrefsSchema),
    defaultValues: defaultPrefs,
  });

  React.useEffect(() => {
    reset(defaultPrefs);
  }, [defaultPrefs, reset]);

  return (
    <form
      onSubmit={handleSubmit(async (vals) => {
        try {
          await onUpdateMe({ notification_prefs: vals });
          reset(vals);
        } catch {
          // Error surfaced via ProfileView mutation state
        }
      })}
      className="space-y-3"
    >
      <label className="flex min-h-12 items-center justify-between gap-3 rounded-xl border border-border-subtle px-3.5 py-2 cursor-pointer">
        <span className="text-sm font-medium text-ink">{t("notifWhatsapp")}</span>
        <input
          type="checkbox"
          disabled={isSaving}
          {...register("whatsapp")}
          className="h-5 w-5 accent-primary"
        />
      </label>

      <label className="flex min-h-12 items-center justify-between gap-3 rounded-xl border border-border-subtle px-3.5 py-2 cursor-pointer">
        <span className="text-sm font-medium text-ink">{t("notifSms")}</span>
        <input
          type="checkbox"
          disabled={isSaving}
          {...register("sms")}
          className="h-5 w-5 accent-primary"
        />
      </label>

      <label className="flex min-h-12 items-center justify-between gap-3 rounded-xl border border-border-subtle px-3.5 py-2 cursor-pointer">
        <span className="text-sm font-medium text-ink">{t("notifInApp")}</span>
        <input
          type="checkbox"
          disabled={isSaving}
          {...register("in_app")}
          className="h-5 w-5 accent-primary"
        />
      </label>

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
  );
}
