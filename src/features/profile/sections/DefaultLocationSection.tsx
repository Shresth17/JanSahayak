"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/shared/ui/Button";
import { createZodResolver } from "@/shared/utils/zodFormResolver";
import { ConfigLocationFields } from "../ConfigLocationFields";
import type { ProfileSectionProps } from "../registry";

const LocationFormSchema = z.object({
  default_location: z.record(z.string(), z.string()),
  profile_extra: z.record(z.string(), z.string()),
});

type LocationFormValues = z.infer<typeof LocationFormSchema>;

export function DefaultLocationSection({
  me,
  config,
  onUpdateMe,
  isSaving,
  fieldErrors,
}: ProfileSectionProps): React.ReactElement {
  const t = useTranslations("profile");
  const appT = useTranslations("app");
  const [patternError, setPatternError] = React.useState<string | null>(null);

  const {
    control,
    setValue,
    handleSubmit,
    reset,
    formState: { isDirty },
  } = useForm<LocationFormValues>({
    resolver: createZodResolver(LocationFormSchema),
    defaultValues: {
      default_location: me.default_location ?? {},
      profile_extra: me.profile_extra ?? {},
    },
  });

  React.useEffect(() => {
    reset({
      default_location: me.default_location ?? {},
      profile_extra: me.profile_extra ?? {},
    });
  }, [me.default_location, me.profile_extra, reset]);

  const locationValues = useWatch({ control, name: "default_location" });
  const extraValues = useWatch({ control, name: "profile_extra" });

  return (
    <form
      onSubmit={handleSubmit(async (vals) => {
        setPatternError(null);
        for (const pf of config.profileFields) {
          const val = (vals.profile_extra[pf.id] ?? "").trim();
          if (val && pf.pattern && !new RegExp(pf.pattern).test(val)) {
            setPatternError(pf.id);
            return;
          }
        }
        try {
          await onUpdateMe({
            default_location: vals.default_location,
            profile_extra: vals.profile_extra,
          });
          reset(vals);
        } catch {
          // Error surfaced via ProfileView mutation state
        }
      })}
      className="space-y-4"
    >
      <ConfigLocationFields
        config={config}
        locationValues={locationValues}
        extraValues={extraValues}
        disabled={isSaving}
        onLocationChange={(next) =>
          setValue("default_location", next, { shouldDirty: true, shouldValidate: true })
        }
        onExtraChange={(next) =>
          setValue("profile_extra", next, { shouldDirty: true, shouldValidate: true })
        }
      />

      {patternError || fieldErrors?.default_location || fieldErrors?.profile_extra ? (
        <p className="text-xs font-medium text-danger" role="alert">
          {fieldErrors?.default_location ??
            fieldErrors?.profile_extra ??
            `${patternError}: invalid format`}
        </p>
      ) : null}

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
