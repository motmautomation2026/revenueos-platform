"use client";

import { useState } from "react";
import Link from "next/link";
import { Eye, EyeOff, TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FormField } from "@/components/form-field";
import { ProjectTypeFields } from "@/components/project-type-fields";
import { updateProject } from "@/app/(app)/projects/actions";
import { editProjectSchema, type EditProjectInput } from "@/lib/validation";

export function ProjectEditForm({
  projectId,
  emailFixed,
  goBackTo,
  defaults,
}: {
  projectId: string;
  /** Tool accounts are made with the client email: it can no longer be changed. */
  emailFixed: boolean;
  /** The email those accounts were made with, when the project has another one now. */
  goBackTo: string | null;
  defaults: EditProjectInput;
}) {
  const router = useRouter();
  const [showPassword, setShowPassword] = useState(false);
  // Set when the new client email is already on another project; the next submit is "Use it anyway".
  const [warning, setWarning] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    setValue,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<EditProjectInput>({
    resolver: zodResolver(editProjectSchema),
    defaultValues: defaults,
  });

  const onSubmit = handleSubmit(async (values) => {
    const result = await updateProject(projectId, values, warning !== null);
    if ("warning" in result) {
      setWarning(result.warning);
      return;
    }
    if ("error" in result) {
      setError("root", { message: result.error });
      return;
    }
    if (result.notice) toast.warning(`Project saved. ${result.notice}`, { duration: 15000 });
    else toast.success("Project updated.");
    router.push(`/projects/${projectId}`);
    router.refresh();
  });

  return (
    <form onSubmit={onSubmit} className="grid gap-4" noValidate>
      <FormField id="clientName" label="Client name" error={errors.clientName?.message}>
        <Input id="clientName" autoComplete="off" {...register("clientName")} />
      </FormField>

      <FormField
        id="clientEmail"
        label="Client email"
        error={errors.clientEmail?.message}
        hint={
          emailFixed
            ? "Fixed: the tool accounts are made with it. To send from another address, add a mailbox in Credentials."
            : "The login of the client's tool accounts. It can't be changed once they are made."
        }
      >
        <Input
          id="clientEmail"
          type="email"
          autoComplete="off"
          readOnly={emailFixed}
          className={emailFixed ? "bg-muted text-muted-foreground" : undefined}
          {...register("clientEmail", { onChange: () => setWarning(null) })}
        />
      </FormField>

      {goBackTo && watch("clientEmail").trim().toLowerCase() !== goBackTo && (
        <div role="status" className="grid gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="break-words">
            This client&apos;s tool accounts were made with {goBackTo}. Until the project has that email again, Landing Page,
            SEO Pages or calls can be refused.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-fit max-w-full"
            onClick={() => {
              setWarning(null);
              setValue("clientEmail", goBackTo, { shouldDirty: true, shouldValidate: true });
            }}
          >
            Use the accounts&apos; email
          </Button>
        </div>
      )}

      <FormField
        id="clientPassword"
        label="Client password"
        error={errors.clientPassword?.message}
        hint="Used to open the client's email and calling tools. At least 8 characters. Hidden: click the eye to show it."
      >
        <div className="relative">
          <Input
            id="clientPassword"
            type={showPassword ? "text" : "password"}
            autoComplete="new-password"
            className="pr-9"
            {...register("clientPassword")}
          />
          <button
            type="button"
            onClick={() => setShowPassword((v) => !v)}
            aria-label={showPassword ? "Hide password" : "Show password"}
            aria-pressed={showPassword}
            className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-muted-foreground hover:text-foreground"
          >
            {showPassword ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
          </button>
        </div>
      </FormField>

      <ProjectTypeFields register={register} errors={errors} projectType={watch("projectType")} />

      <FormField id="description" label="Short description (optional)" error={errors.description?.message}>
        <Textarea id="description" rows={3} {...register("description")} />
      </FormField>

      {errors.root && (
        <p role="alert" className="text-sm text-destructive">
          {errors.root.message}
        </p>
      )}
      {warning && (
        <div role="alert" className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p>{warning}</p>
        </div>
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? "Saving…" : warning ? "Use it anyway" : "Save changes"}
        </Button>
        <Link href={`/projects/${projectId}`} className={buttonVariants({ variant: "ghost" })}>
          Cancel
        </Link>
      </div>
    </form>
  );
}
