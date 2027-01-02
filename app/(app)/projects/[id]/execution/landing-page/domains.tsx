"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, ExternalLink, Loader2, Plus, RefreshCw, Trash2, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import type { LpDomain } from "@/lib/brain/landingpage";
import { answered } from "@/lib/answered";
import { addCustomDomain, verifyCustomDomain, deleteCustomDomain } from "./actions";

const smallButton =
  "inline-flex items-center gap-1.5 rounded-lg border bg-background px-2.5 py-1 text-xs font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60";
const inputClass =
  "min-w-0 flex-1 rounded-lg border bg-background px-3 py-1.5 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

/** The DNS record a customer must set for a domain — mirrors the tool's own POST /domains response. */
function dnsRecord(d: LpDomain): { type: string; name: string; value: string } | null {
  if (!d.dnsTarget) return null;
  return d.isApex
    ? { type: "A", name: "@", value: d.dnsTarget }
    : { type: "CNAME", name: d.domain.split(".")[0], value: d.dnsTarget };
}

function DomainStatus({ status }: { status: string }) {
  const map: Record<string, { label: string; tone: string; dot: string }> = {
    active: { label: "Live", tone: "text-emerald-700 dark:text-emerald-400", dot: "bg-emerald-500" },
    dns_verified: { label: "Activating HTTPS…", tone: "text-primary", dot: "bg-primary animate-pulse" },
    pending: { label: "DNS pending", tone: "text-amber-700 dark:text-amber-400", dot: "bg-amber-500" },
    failed: { label: "Failed", tone: "text-destructive", dot: "bg-destructive" },
  };
  const s = map[status] ?? map.pending;
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium", s.tone)}>
      <span className={cn("size-1.5 rounded-full", s.dot)} aria-hidden />
      {s.label}
    </span>
  );
}

export function CustomDomains({
  projectId,
  targetProjectId,
  domains,
}: {
  projectId: string;
  targetProjectId: string;
  domains: LpDomain[];
}) {
  const router = useRouter();
  const [adding, startAdd] = useTransition();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [justAdded, setJustAdded] = useState<{ type: string; name: string; value: string } | null>(null);

  const add = () => {
    setError(null);
    setJustAdded(null);
    startAdd(async () => {
      const r = await answered(addCustomDomain({ projectId, targetProjectId, domain: value }));
      if (!r.ok) {
        setError(r.error);
        return;
      }
      if (r.instructions) setJustAdded(r.instructions);
      setValue("");
      router.refresh();
    });
  };

  const verify = (domainId: string) => {
    setError(null);
    setBusyId(domainId);
    startAdd(async () => {
      const r = await answered(verifyCustomDomain({ projectId, domainId }));
      setBusyId(null);
      if (!r.ok) setError(r.error);
      else router.refresh();
    });
  };

  const remove = (domainId: string) => {
    setError(null);
    setBusyId(domainId);
    startAdd(async () => {
      const r = await answered(deleteCustomDomain({ projectId, domainId }));
      setBusyId(null);
      if (!r.ok) setError(r.error);
      else router.refresh();
    });
  };

  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted-foreground">
        Show the page at an address you own, such as www.yourcompany.com. Add it here, then set one record where you
        bought the address.
      </p>

      {domains.length > 0 && (
        <ul className="grid gap-2">
          {domains.map((d) => {
            const rec = dnsRecord(d);
            const busy = busyId === d.id && adding;
            return (
              <li key={d.id} className="grid gap-1.5 rounded-md border bg-background p-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  {d.status === "active" ? (
                    <a
                      href={`https://${d.domain}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-w-0 items-center gap-1 truncate text-sm font-medium text-primary hover:underline"
                    >
                      <span className="truncate">{d.domain}</span>
                      <ExternalLink className="size-3 shrink-0" aria-hidden />
                    </a>
                  ) : (
                    <span className="min-w-0 truncate text-sm font-medium">{d.domain}</span>
                  )}
                  <DomainStatus status={d.status} />
                  <span className="ml-auto flex items-center gap-2">
                    {d.status !== "active" && (
                      <button type="button" onClick={() => verify(d.id)} disabled={adding} className={smallButton}>
                        {busy ? <Loader2 className="size-3 animate-spin" aria-hidden /> : <RefreshCw className="size-3" aria-hidden />}
                        Verify
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => remove(d.id)}
                      disabled={adding}
                      className={cn(smallButton, "text-destructive hover:bg-destructive/10")}
                      aria-label={`Remove ${d.domain}`}
                    >
                      <Trash2 className="size-3" aria-hidden />
                    </button>
                  </span>
                </div>

                {d.status !== "active" && rec && (
                  <p className="text-xs text-muted-foreground">
                    Set a <span className="font-medium text-foreground">{rec.type}</span> record —{" "}
                    <code className="rounded bg-muted px-1 py-0.5">{rec.name}</code> →{" "}
                    <code className="rounded bg-muted px-1 py-0.5 break-all">{rec.value}</code>, then Verify.
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {justAdded && (
        <p className="flex items-start gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/5 p-2 text-xs text-muted-foreground">
          <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-600" aria-hidden />
          <span>
            Added. At your DNS provider, set a <span className="font-medium text-foreground">{justAdded.type}</span> record:{" "}
            <code className="rounded bg-muted px-1 py-0.5">{justAdded.name}</code> →{" "}
            <code className="rounded bg-muted px-1 py-0.5 break-all">{justAdded.value}</code>. It verifies automatically, or hit Verify.
          </span>
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && value.trim() && add()}
          placeholder="acme.com or www.acme.com"
          className={inputClass}
        />
        <button type="button" onClick={add} disabled={adding || !value.trim()} className={smallButton}>
          {adding && !busyId ? <Loader2 className="size-3 animate-spin" aria-hidden /> : <Plus className="size-3" aria-hidden />}
          Add domain
        </button>
      </div>

      {error && (
        <p className="flex items-center gap-1 text-xs text-destructive">
          <XCircle className="size-3.5 shrink-0" aria-hidden /> {error}
        </p>
      )}
    </div>
  );
}
