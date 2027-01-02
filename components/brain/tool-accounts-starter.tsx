"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { prepareToolAccounts } from "@/app/(app)/projects/[id]/credentials/actions";
import { answered } from "@/lib/answered";

/** Makes the missing Email / Landing Page / SEO accounts as soon as Credentials opens, and says why when one is refused. */
export function ToolAccountsStarter({ projectId }: { projectId: string }) {
  const router = useRouter();
  const started = useRef(false);
  const [problems, setProblems] = useState<string[] | null>(null);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void answered(prepareToolAccounts({ projectId })).then((result) => {
      setProblems(!result.ok ? [result.error] : result.pending ? ["The tools are still working. Reload in a minute."] : result.problems);
      router.refresh();
    });
  }, [projectId, router]);

  if (problems?.length === 0) return null;
  return (
    <div role="status" className="max-w-[75ch] text-sm">
      {problems === null ? (
        <p className="flex items-center gap-2 text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Creating the missing accounts…
        </p>
      ) : (
        problems.map((problem) => <p key={problem}>{problem}</p>)
      )}
    </div>
  );
}
