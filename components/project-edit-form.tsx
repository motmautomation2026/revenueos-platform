"use client";

import { useState } from "react";
import Link from "next/link";
import { Eye, EyeOff } from "lucide-react";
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
  defaults,
}: {
  projectId: string;
  defaults: EditProjectInput;
}) {
  const router = useRouter();
  const [showPassword, setShowPassword] = useState(false);
  const {
    register,
    handleSubmit,
    setError,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<EditProjectInput>({
    resolver: zodResolver(editProjectSchema),
    defaultValues: defaults,
  });

  const onSubmit = handleSubmit(async (values) => {
    const result = await updateProject(projectId, values);
    if ("error" in result) {
      setError("root", { message: result.error });
      return;
    }
    toast.success("Project updated.");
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
        hint="Opens the client's email and calling workspaces. Avoid changing it once execution has started: the tool accounts are made with it, and running campaigns stay in the old ones."
      >
        <Input id="clientEmail" type="email" autoComplete="off" {...register("clientEmail")} />
      </FormField>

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
      <div className="flex gap-2">
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? "Saving…" : "Save changes"}
        </Button>
        <Link href={`/projects/${projectId}`} className={buttonVariants({ variant: "ghost" })}>
          Cancel
        </Link>
      </div>
    </form>
  );
}
