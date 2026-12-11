"use client";

import type { FieldErrors, UseFormRegister } from "react-hook-form";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/form-field";
import { PROJECT_TYPE_LABELS, type ProjectType } from "@/lib/projects";

type TypeFields = { projectType: ProjectType; signupUrl?: string };

/** Client project or own product; an own product also gives its sign-up link. Shared by the new and edit forms. */
export function ProjectTypeFields<T extends TypeFields>({
  register,
  errors,
  projectType,
}: {
  register: UseFormRegister<T>;
  errors: FieldErrors<T>;
  projectType: ProjectType | undefined;
}) {
  // react-hook-form's generic paths cannot see that T has these two fields; the casts name them.
  const reg = register as unknown as UseFormRegister<TypeFields>;
  const errs = errors as FieldErrors<TypeFields>;
  return (
    <>
      <fieldset className="grid gap-1.5">
        <legend className="mb-1.5 text-sm font-medium">Project type</legend>
        {(Object.keys(PROJECT_TYPE_LABELS) as ProjectType[]).map((type) => (
          <label key={type} className="flex items-center gap-2 text-sm">
            <input type="radio" value={type} {...reg("projectType")} className="size-4 accent-primary" />
            {PROJECT_TYPE_LABELS[type]}
          </label>
        ))}
        <p className="text-sm text-muted-foreground">
          The Brain plans by it: a client project aims at interested leads; an own product at sign-ups.
        </p>
      </fieldset>
      {projectType === "own_product" && (
        <FormField
          id="signupUrl"
          label="Sign-up link"
          error={errs.signupUrl?.message}
          hint="Every campaign message points to this link."
        >
          <Input id="signupUrl" type="url" autoComplete="off" placeholder="https://" {...reg("signupUrl")} />
        </FormField>
      )}
    </>
  );
}
