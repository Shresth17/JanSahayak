import type { FieldErrors, FieldValues, Resolver } from "react-hook-form";
import type { z } from "zod";

export function createZodResolver<T extends FieldValues>(
  schema: z.ZodType<T> | z.ZodTypeAny,
): Resolver<T> {
  return async (values) => {
    const parsed = await schema.safeParseAsync(values);
    if (parsed.success) {
      return { values: parsed.data as T, errors: {} };
    }
    const fieldErrors: FieldErrors<T> = {};
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? "root") as keyof T;
      if (!fieldErrors[key]) {
        fieldErrors[key] = {
          type: issue.code,
          message: issue.message,
        } as FieldErrors<T>[keyof T];
      }
    }
    return { values: {} as Record<string, never>, errors: fieldErrors };
  };
}
