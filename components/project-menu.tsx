"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Archive, ArchiveRestore, Ellipsis, Loader2, Pencil, Users } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { archiveProject, restoreProject } from "@/app/(app)/projects/actions";

/** The project's rare actions, out of the way in one menu: edit, access, and archive (after confirming) or restore. */
export function ProjectMenu({
  projectId,
  customerName,
  archived,
  isOwner,
}: {
  projectId: string;
  customerName: string;
  archived: boolean;
  /** Editing and access are the owner's only. */
  isOwner: boolean;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setConfirming(false);
    setBusy(true);
    try {
      const result = await (archived ? restoreProject(projectId) : archiveProject(projectId));
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(archived ? `${customerName} is active again.` : `${customerName} was archived.`);
      if (archived) router.refresh();
      else router.push("/projects");
    } catch {
      toast.error("That could not be saved. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={busy}
          render={<Button variant="outline" size="icon" aria-label="More: edit, access, archive" title="More" />}
        >
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Ellipsis aria-hidden />}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          {isOwner && (
            <>
              <DropdownMenuItem className="cursor-pointer py-1.5" render={<Link href={`/projects/${projectId}/edit`} />}>
                <Pencil aria-hidden />
                Edit project
              </DropdownMenuItem>
              <DropdownMenuItem className="cursor-pointer py-1.5" render={<Link href={`/projects/${projectId}/access`} />}>
                <Users aria-hidden />
                Manage access
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem className="cursor-pointer py-1.5" onClick={() => (archived ? void run() : setConfirming(true))}>
            {archived ? <ArchiveRestore aria-hidden /> : <Archive aria-hidden />}
            {archived ? "Restore project" : "Archive project"}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive {customerName}?</AlertDialogTitle>
            <AlertDialogDescription>
              It moves out of your Projects list into Archived. Nothing is deleted: the documents, checklist, plan and
              results all stay, and you can restore it at any time.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button onClick={() => void run()}>Archive</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
