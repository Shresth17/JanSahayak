"use client";

import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { AppError } from "@/core/api/errors";
import { apiFetch } from "@/core/api/http";
import {
  MeResponseSchema,
  type MePatch,
  type MeResponse,
  type PortalConfig,
} from "@/core/api/schemas";
import { Alert } from "@/shared/ui/Alert";
import { Card, CardContent, CardHeader } from "@/shared/ui/Card";
import { getProfileSections } from "./registry";
import { ensureDefaultProfileSectionsRegistered } from "./sections";

export function ProfileView({
  me,
  config,
}: {
  me: MeResponse;
  config: PortalConfig;
}): React.ReactElement {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string>>({});

  ensureDefaultProfileSectionsRegistered();
  const sections = React.useMemo(() => getProfileSections({ me, config }), [me, config]);

  const mutation = useMutation({
    mutationFn: (patch: MePatch) =>
      apiFetch("/api/me", MeResponseSchema, {
        method: "PATCH",
        body: patch as Record<string, unknown>,
      }),
    onMutate: async (patch) => {
      setSaveError(null);
      setFieldErrors({});
      await queryClient.cancelQueries({ queryKey: ["me"] });
      const previous = queryClient.getQueryData<MeResponse>(["me"]);
      if (previous) {
        queryClient.setQueryData<MeResponse>(["me"], {
          ...previous,
          ...(patch.display_name !== undefined ? { display_name: patch.display_name } : {}),
          ...(patch.preferred_locale !== undefined
            ? { preferred_locale: patch.preferred_locale }
            : {}),
          ...(patch.preferred_voice_locale !== undefined
            ? { preferred_voice_locale: patch.preferred_voice_locale }
            : {}),
          ...(patch.default_location !== undefined
            ? { default_location: patch.default_location }
            : {}),
          ...(patch.profile_extra !== undefined ? { profile_extra: patch.profile_extra } : {}),
          ...(patch.notification_prefs !== undefined
            ? { notification_prefs: patch.notification_prefs }
            : {}),
        });
      }
      return { previous };
    },
    onError: (err, _patch, context) => {
      if (context?.previous) {
        queryClient.setQueryData(["me"], context.previous);
      }
      if (err instanceof AppError) {
        setSaveError(err.messageKey);
        if (err.fieldErrors) setFieldErrors(err.fieldErrors);
      } else {
        setSaveError("errors.server");
      }
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(["me"], updated);
    },
  });

  const handleUpdateMe = React.useCallback(
    async (patch: MePatch) => {
      await mutation.mutateAsync(patch);
    },
    [mutation],
  );

  return (
    <div className="mx-auto max-w-2xl space-y-5 py-2">
      <div className="civic-panel space-y-2 rounded-2xl p-5 sm:p-6">
        <h1 className="text-2xl font-bold">{t("profile.title")}</h1>
        <p className="text-base">{t("profile.subtitle")}</p>
      </div>

      {saveError ? <Alert tone="danger">{t(saveError)}</Alert> : null}

      <div className="space-y-4">
        {sections.map((section) => {
          const Icon = section.icon;
          const SectionComponent = section.Component;
          return (
            <Card key={section.id}>
              <CardHeader className="flex flex-row items-center gap-2.5 pb-3">
                <Icon className="h-5 w-5 text-primary shrink-0" aria-hidden="true" />
                <h2 className="text-base font-bold text-ink">{t(section.titleKey)}</h2>
              </CardHeader>
              <CardContent>
                <SectionComponent
                  me={me}
                  config={config}
                  onUpdateMe={handleUpdateMe}
                  isSaving={mutation.isPending}
                  fieldErrors={fieldErrors}
                />
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
