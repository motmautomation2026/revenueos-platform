"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2, MessageCircle, QrCode, Send, TriangleAlert, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { ensureWhatsAppAccount, pollWhatsAppDevice, sendTestWhatsApp, startWhatsAppLink } from "./actions";

type Account = {
  exists: boolean;
  known: boolean;
  email: string | null;
  connected: boolean;
  devices: { id: number; name: string; phone: string | null; status: string }[];
  error?: string | null;
};

type Phase = "idle" | "starting" | "waiting" | "connected" | "error";

export function WhatsAppLinkCard({
  projectId,
  account,
  toolUrl,
}: {
  projectId: string;
  account: Account;
  toolUrl: string;
}) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>(account.connected ? "connected" : "idle");
  const [qr, setQr] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const deviceRef = useRef<number | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const triesRef = useRef(0);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);
  useEffect(() => () => stopPolling(), [stopPolling]);

  const poll = useCallback(async () => {
    const id = deviceRef.current;
    if (!id) return;
    triesRef.current += 1;
    const r = await pollWhatsAppDevice({ projectId, deviceId: id });
    if (!r.ok) {
      setError(r.error);
      setPhase("error");
      stopPolling();
      return;
    }
    if (r.state.qr) setQr(r.state.qr);
    if (r.state.status === "connected") {
      stopPolling();
      setQr(null);
      setPhase("connected");
      router.refresh();
      return;
    }
    if (triesRef.current > 60) {
      stopPolling();
      setPhase("error");
      setError("The QR code expired before it was scanned. Try again.");
    }
  }, [projectId, router, stopPolling]);

  const start = useCallback(async () => {
    setError(null);
    setQr(null);
    setPhase("starting");
    triesRef.current = 0;
    const r = await startWhatsAppLink({ projectId });
    if (!r.ok || !r.state.deviceId) {
      setError(r.ok ? "Couldn't start linking." : r.error);
      setPhase("error");
      return;
    }
    deviceRef.current = r.state.deviceId;
    setPhase("waiting");
    stopPolling();
    await poll();
    pollRef.current = setInterval(poll, 1500);
  }, [projectId, poll, stopPolling]);

  const [retrying, startRetry] = useTransition();
  const [retryError, setRetryError] = useState<string | null>(null);
  const retry = () =>
    startRetry(async () => {
      const r = await ensureWhatsAppAccount({ projectId });
      setRetryError(r.ok ? null : r.error ?? null);
      router.refresh();
    });

  const cancel = useCallback(() => {
    stopPolling();
    setQr(null);
    setPhase(account.connected ? "connected" : "idle");
  }, [account.connected, stopPolling]);

  const connected = phase === "connected" || account.connected;
  const tone = connected
    ? "border-emerald-500/40 bg-emerald-500/5"
    : account.known && account.exists
      ? "border-border"
      : "border-amber-500/50 bg-amber-500/5";

  const connectedDevice = account.devices.find((d) => d.status === "connected");
  const connectedPhones = account.devices
    .filter((d) => d.status === "connected")
    .map((d) => d.phone || d.name)
    .filter(Boolean);

  return (
    <div className={cn("grid gap-3 rounded-xl border p-4", tone)}>
      <div className="flex flex-wrap items-center gap-2">
        <MessageCircle className="size-4 text-muted-foreground" aria-hidden />
        <span className="font-semibold">WhatsApp account</span>
        <StatusChip account={account} connected={connected} />
      </div>

      {/* Account acknowledgement */}
      {!account.known ? (
        <p className="flex items-center gap-2 text-sm text-amber-800">
          <TriangleAlert className="size-4 shrink-0" aria-hidden />
          Can&apos;t reach the WhatsApp tool right now. Check it&apos;s deployed and the key is set, then reload.
        </p>
      ) : !account.exists ? (
        <div className="grid gap-2">
          <p className="flex items-start gap-2 text-sm text-amber-800">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              No WhatsApp account exists for this project yet. It uses the project&apos;s own email &amp; password (same
              as Email and Calls) — once it&apos;s provisioned, link a phone here.
              {(retryError ?? account.error) && (
                <span className="mt-1 block font-medium">{retryError ?? account.error}</span>
              )}
            </span>
          </p>
          <button type="button" onClick={retry} disabled={retrying} className={cn(buttonClass, "w-fit")}>
            {retrying && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
            Try again
          </button>
        </div>
      ) : (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <CheckCircle2 className="size-4 shrink-0 text-emerald-600" aria-hidden />
          <span>
            <span className="font-medium text-foreground">Account created</span> — uses this project&apos;s email &amp;
            password{account.email ? ` (${account.email})` : ""}.
          </span>
        </p>
      )}

      {/* Device linking */}
      {account.known && account.exists && (
        <div className="grid gap-3">
          {connected ? (
            <>
              <p className="text-sm text-muted-foreground">
                Phone connected{connectedPhones.length ? `: ${connectedPhones.join(", ")}` : ""}. Messages send from here.
              </p>
              {connectedDevice && <TestMessage projectId={projectId} deviceId={connectedDevice.id} />}
              {phase !== "waiting" && (
                <button type="button" onClick={start} className={cn(buttonClass, "w-fit")}>
                  <QrCode className="size-3.5" aria-hidden />
                  Link another phone
                </button>
              )}
            </>
          ) : phase === "idle" ? (
            <div className="grid gap-2">
              <button type="button" onClick={start} className={cn(buttonClass, "w-fit")}>
                <QrCode className="size-3.5" aria-hidden />
                Connect a phone
              </button>
              <p className="text-xs text-muted-foreground">
                Scanning links the phone that sends messages — the one-time step WhatsApp needs. Once it&apos;s
                connected, a <span className="font-medium">Send a test message</span> box appears here so you can check it.
              </p>
            </div>
          ) : null}

          {phase === "starting" && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden /> Starting…
            </p>
          )}

          {phase === "waiting" && (
            <div className="grid gap-3 sm:grid-cols-[auto_1fr] sm:items-center">
              <div className="flex size-48 items-center justify-center rounded-xl border bg-white p-2">
                {qr ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={qr} alt="WhatsApp linking QR code" className="size-full object-contain" />
                ) : (
                  <Loader2 className="size-6 animate-spin text-muted-foreground" aria-hidden />
                )}
              </div>
              <div className="grid gap-2 text-sm">
                <p className="font-medium">Scan to link your phone</p>
                <ol className="ml-4 list-decimal text-muted-foreground">
                  <li>Open WhatsApp on the phone</li>
                  <li>Tap ⋮ → Linked devices → Link a device</li>
                  <li>Point it at this QR</li>
                </ol>
                <p className="flex items-center gap-2 text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" aria-hidden /> Waiting for the scan…
                </p>
                <p className="text-xs text-muted-foreground">
                  Once the phone connects, a <span className="font-medium">Send a test message</span> box appears below so
                  you can send yourself a sample message to check it.
                </p>
                <button type="button" onClick={cancel} className={cn(buttonClass, "w-fit")}>
                  Cancel
                </button>
              </div>
            </div>
          )}

          {phase === "error" && (
            <div className="grid gap-2">
              <p className="flex items-center gap-2 text-sm text-destructive">
                <XCircle className="size-4 shrink-0" aria-hidden /> {error ?? "Something went wrong."}
              </p>
              <button type="button" onClick={start} className={cn(buttonClass, "w-fit")}>
                Try again
              </button>
            </div>
          )}
        </div>
      )}

      {/* Fallback link to the tool, for admin tasks beyond linking */}
      {!account.exists && (
        <a
          href={toolUrl}
          target="_blank"
          rel="noreferrer"
          className={cn(buttonClass, "w-fit")}
        >
          Open WhatsApp tool
        </a>
      )}
    </div>
  );
}

const buttonClass =
  "inline-flex items-center gap-1.5 rounded-lg border bg-background px-3 py-1.5 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50";

const inputClass =
  "rounded-lg border bg-background px-3 py-1.5 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

function TestMessage({ projectId, deviceId }: { projectId: string; deviceId: number }) {
  const [phone, setPhone] = useState("");
  const [message, setMessage] = useState("Test message from RevenueOS ✅");
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; error?: string } | null>(null);

  const send = () => {
    setResult(null);
    startTransition(async () => {
      setResult(await sendTestWhatsApp({ projectId, deviceId, phone, message }));
    });
  };

  return (
    <details className="rounded-lg border bg-background/60 p-3">
      <summary className="cursor-pointer list-none text-sm font-medium [&::-webkit-details-marker]:hidden">
        Send a test message
      </summary>
      <div className="mt-3 grid max-w-md gap-2">
        <input
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="Phone with country code, e.g. 919876543210"
          inputMode="numeric"
          className={inputClass}
        />
        <textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={2} className={inputClass} />
        <button type="button" onClick={send} disabled={pending} className={cn(buttonClass, "w-fit")}>
          {pending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Send className="size-3.5" aria-hidden />}
          Send test
        </button>
        {result && (
          <p className={cn("text-sm", result.ok ? "text-emerald-700" : "text-destructive")}>
            {result.ok ? "Sent ✓ — check WhatsApp on that number." : result.error}
          </p>
        )}
      </div>
    </details>
  );
}

function StatusChip({ account, connected }: { account: Account; connected: boolean }) {
  if (connected) return <span className="ml-auto text-sm font-medium text-emerald-700">Device connected</span>;
  if (!account.known) return <span className="ml-auto text-sm font-medium text-amber-800">Tool unreachable</span>;
  if (!account.exists) return <span className="ml-auto text-sm font-medium text-amber-800">Not set up</span>;
  return <span className="ml-auto text-sm font-medium text-amber-800">Phone not linked</span>;
}
