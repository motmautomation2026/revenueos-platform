"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Loader2,
  Mail,
  MessageCircle,
  Phone,
  Search,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  MAX_NOTE_LENGTH,
  answerHelp,
  answerOptions,
  answerProblem,
  noteNeeded,
  numberProblem,
  numberRequired,
  type AnswerOption,
} from "@/lib/brain/answers";
import { describeDecision } from "@/lib/brain/decision-words";
import type { DecisionCard, Step } from "@/lib/brain/view";
import { cn } from "@/lib/utils";
import { answerDecision } from "@/app/(app)/projects/[id]/execution/actions";

const STEP_ICON: Record<Step, LucideIcon> = {
  companies: Search,
  people: Search,
  email: Mail,
  whatsapp: MessageCircle,
  calls: Phone,
};

/**
 * The questions the Brain is waiting on, as one list: each says in plain words what happened and what every button
 * does. One is open at a time, so the page stays short however many are waiting; after an answer the next one opens.
 */
export function DecisionList({ projectId, decisions }: { projectId: string; decisions: DecisionCard[] }) {
  // null = nobody has chosen yet: the first one is open. "none" = closed by hand.
  const [chosen, setChosen] = useState<number | "none" | null>(null);
  const stillThere = chosen === "none" || decisions.some((d) => d.id === chosen);
  const openId = stillThere ? chosen : decisions[0]?.id;

  return (
    <ul className="divide-y">
      {decisions.map((decision) => (
        <DecisionItem
          key={decision.id}
          projectId={projectId}
          decision={decision}
          open={decision.id === openId}
          onToggle={() => setChosen(decision.id === openId ? "none" : decision.id)}
        />
      ))}
    </ul>
  );
}

function DecisionItem({
  projectId,
  decision,
  open,
  onToggle,
}: {
  projectId: string;
  decision: DecisionCard;
  open: boolean;
  onToggle: () => void;
}) {
  const human = decision.kind === "human_task" || decision.kind === "human_gate_task";
  const words = describeDecision(decision);
  const { place } = decision;
  const where = [place.campaign, place.version && `Version ${place.version}`, place.batch].filter(Boolean).join(" · ");
  const Icon = human ? UserRound : place.step ? STEP_ICON[place.step] : CircleHelp;
  const panelId = `decision-${decision.id}`;

  return (
    <li className="@container min-w-0">
      <h4>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={onToggle}
          className="flex w-full items-start gap-3 px-4 py-3.5 text-left outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset sm:px-5"
        >
          <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-800">
            <Icon className="size-4" aria-hidden />
          </span>
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="leading-snug font-semibold">{words.title}</span>
            {(where || (human && decision.task?.agent)) && (
              <span className="text-sm font-normal text-muted-foreground">{where || `For ${decision.task!.agent}`}</span>
            )}
          </span>
          <ChevronDown
            className={cn("mt-1.5 size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
            aria-hidden
          />
        </button>
      </h4>

      {open && (
        <div id={panelId} className="grid grid-cols-[minmax(0,1fr)] gap-4 px-4 pb-5 sm:pr-5 sm:pl-16">
          {words.reason && <p className="max-w-[70ch] text-sm leading-relaxed">{words.reason}</p>}
          <DecisionDetails decision={decision} human={human} />
          <Answer key={decision.id} projectId={projectId} decision={decision} human={human} />
          <Technical decision={decision} />
        </div>
      )}
    </li>
  );
}

/** Everything a person should look at before answering. */
function DecisionDetails({ decision, human }: { decision: DecisionCard; human: boolean }) {
  const { task, review } = decision;
  const canChange = decision.allowed.includes("feedback");
  const samplesMissing = review != null && review.status === "failed";
  const outOfDate = review != null && review.status === "stale";
  const writeAgain = canChange
    ? "Nothing was sent. Choose “Ask for changes” and write “try again” to have them written again."
    : "Nothing was sent, and there are no tries left for this version, so it can only be left out.";

  return (
    <>
      {samplesMissing && (
        <div className="grid max-w-[70ch] gap-1 text-sm leading-relaxed">
          <p>{writeAgain}</p>
          {decision.samples.length === 0 && (
            <p className="text-muted-foreground">
              None were written at all, so the email tool&apos;s own AI account may be out of credits. Check that first.
            </p>
          )}
          {decision.samples.length > 0 &&
            review.missing.map((item, i) => (
              <p key={i} className="text-muted-foreground">
                Not written: {item}
              </p>
            ))}
        </div>
      )}
      {outOfDate && (
        <p className="max-w-[70ch] text-sm leading-relaxed">
          The campaign was edited in the email tool after these were written. {canChange && "Choose “Ask for changes” to have them written again."}
        </p>
      )}

      {review && review.checks.length > 0 && (
        <div className="grid max-w-[70ch] gap-1 rounded-lg bg-destructive/5 p-3 text-sm">
          <p className="font-medium text-destructive">
            {review.checks.length === 1 ? "One problem was" : `${review.checks.length} problems were`} found, so this version
            cannot be approved
          </p>
          <ul className="grid list-disc gap-0.5 pl-5">
            {review.checks.map((check, i) => (
              <li key={i}>{check}</li>
            ))}
          </ul>
        </div>
      )}

      {decision.samples.length > 0 && <Samples decision={decision} />}

      {review && review.previousFeedback.length > 0 && (
        <details className="text-sm">
          <summary className="w-fit font-medium text-primary">
            {review.previousFeedback.length === 1 ? "The change" : `The ${review.previousFeedback.length} changes`} you asked for
          </summary>
          <ol className="mt-1.5 grid list-decimal gap-1 pl-5 leading-relaxed text-muted-foreground">
            {review.previousFeedback.map((feedback, i) => (
              <li key={i}>{feedback}</li>
            ))}
          </ol>
        </details>
      )}

      {decision.contacts.length > 0 && (
        <details className="text-sm">
          <summary className="w-fit font-medium text-primary">See who will be called ({decision.contacts.length})</summary>
          <ul className="mt-1.5 max-w-xl divide-y rounded-lg border">
            {decision.contacts.map((contact, i) => (
              <li key={i} className="flex flex-wrap justify-between gap-2 px-3 py-2">
                <span>
                  {contact.name}
                  {contact.company && <span className="text-muted-foreground"> · {contact.company}</span>}
                </span>
                <span className="text-muted-foreground tabular-nums">{contact.phone}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {human && task && task.doneWhen && (
        <p className="max-w-[70ch] text-sm leading-relaxed">
          <span className="font-medium">Done when:</span> {task.doneWhen}
        </p>
      )}
      {human && task && task.steps.length > 0 && (
        <details className="text-sm">
          <summary className="w-fit font-medium text-primary">
            How to do it ({task.steps.length} step{task.steps.length === 1 ? "" : "s"})
          </summary>
          <ol className="mt-1.5 grid max-w-[70ch] list-decimal gap-1 pl-5 leading-relaxed text-muted-foreground">
            {task.steps.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
        </details>
      )}
    </>
  );
}

/** The sample messages, one at a time and in full, the way the person receiving them would read them. */
function Samples({ decision }: { decision: DecisionCard }) {
  const [at, setAt] = useState(0);
  const { samples, review } = decision;
  const index = Math.min(at, samples.length - 1);
  const sample = samples[index];
  const word = decision.kind === "whatsapp_send" ? "message" : "email";
  return (
    <div className="grid max-w-2xl gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p>
          <span className="font-medium">
            Sample {word} {samples.length > 1 && `${index + 1} of ${samples.length}`}
          </span>
          {review && review.version > 1 && <span className="text-muted-foreground"> · version {review.version}</span>}
          {review && review.roundsLeft > 0 && (
            <span className="text-muted-foreground">
              {" "}
              · {review.roundsLeft} round{review.roundsLeft === 1 ? "" : "s"} of changes left
            </span>
          )}
        </p>
        {samples.length > 1 && (
          <div className="flex gap-1.5">
            <Button type="button" variant="outline" size="sm" disabled={index === 0} onClick={() => setAt(index - 1)}>
              <ChevronLeft aria-hidden /> Previous
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={index === samples.length - 1} onClick={() => setAt(index + 1)}>
              Next <ChevronRight aria-hidden />
            </Button>
          </div>
        )}
      </div>
      <article aria-live="polite" className="rounded-xl border bg-muted/30 text-sm">
        {(sample.to || sample.subject) && (
          <header className="grid gap-1 border-b px-4 py-3">
            {sample.to && <p className="text-xs text-muted-foreground">To: {sample.to}</p>}
            {sample.subject && <p className="font-semibold">{sample.subject}</p>}
            {sample.preheader && <p className="text-xs text-muted-foreground">{sample.preheader}</p>}
          </header>
        )}
        <p className="px-4 py-3 leading-relaxed whitespace-pre-line">{sample.text}</p>
      </article>
    </div>
  );
}

/**
 * Two steps: pick what should happen (every choice says what it does), then confirm it with only the fields that
 * choice needs. Nothing is sent on the first click.
 */
function Answer({ projectId, decision, human }: { projectId: string; decision: DecisionCard; human: boolean }) {
  const router = useRouter();
  const [picked, setPicked] = useState<AnswerOption | null>(null);
  const [note, setNote] = useState("");
  const [number, setNumber] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const options = answerOptions(decision.kind, decision.allowed);
  if (!options.length) {
    return <p className="text-sm text-muted-foreground">This kind of question cannot be answered from the app yet.</p>;
  }

  const back = () => {
    setPicked(null);
    setError(null);
  };

  const send = async (option: AnswerOption) => {
    const value = numberRequired(decision.kind, option.answer) ? (number.trim() ? Number(number) : null) : null;
    const problem =
      numberProblem(decision.kind, option.answer, value, decision.leadBudget) ??
      answerProblem(decision.kind, option.answer, note, value, decision.leadBudget);
    if (problem) {
      setError(problem);
      return;
    }
    setSending(true);
    try {
      const result = await answerDecision({ projectId, decisionId: decision.id, answer: option.answer, note, number: value });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.success(result.message);
      router.refresh();
    } catch {
      setError("The answer could not be sent. Check your connection and try again.");
    } finally {
      setSending(false);
    }
  };

  if (!picked) {
    return (
      <div className="grid gap-2.5 border-t pt-4">
        <p className="text-sm font-medium">What should happen?</p>
        <ul className="grid gap-x-4 gap-y-2.5 @lg:grid-cols-[max-content_minmax(0,1fr)]">
          {options.map((option) => (
            <li key={option.answer} className="grid items-center gap-1 @lg:col-span-2 @lg:grid-cols-subgrid @lg:gap-x-4">
              <Button
                type="button"
                variant={option.tone === "primary" ? "default" : option.tone === "danger" ? "destructive" : "outline"}
                className="w-full @lg:min-w-32"
                onClick={() => setPicked(option)}
              >
                {option.label}
              </Button>
              <span className="text-sm text-muted-foreground">{answerHelp(decision.kind, option.answer)}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  const asksNumber = numberRequired(decision.kind, picked.answer);
  const asksNote = noteNeeded(decision.kind, picked.answer);
  const noteId = `note-${decision.id}`;
  const numberId = `number-${decision.id}`;
  const noteLabel = picked.answer === "feedback" ? "What should change?" : human ? "What was done, or why not?" : asksNote ? "What exactly?" : "Note (optional)";

  return (
    <form
      className="grid gap-3 border-t pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        void send(picked);
      }}
    >
      <div className="grid max-w-[70ch] gap-0.5 text-sm">
        <p className="font-medium">{picked.label}</p>
        <p className="leading-relaxed text-muted-foreground">{picked.confirm ?? answerHelp(decision.kind, picked.answer)}</p>
      </div>

      {asksNumber && (
        <div className="grid gap-1.5">
          <label htmlFor={numberId} className="text-sm font-medium">
            {picked.answer === "budget" ? "New lead budget" : "New target"}
            {picked.answer === "budget" && decision.leadBudget ? (
              <span className="font-normal text-muted-foreground"> (now {decision.leadBudget.toLocaleString("en-IN")})</span>
            ) : null}
          </label>
          <Input
            id={numberId}
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            autoFocus
            className="w-40"
            value={number}
            disabled={sending}
            onChange={(e) => {
              setNumber(e.target.value);
              setError(null);
            }}
          />
        </div>
      )}

      <div className="grid max-w-xl gap-1.5">
        <label htmlFor={noteId} className="text-sm font-medium">
          {noteLabel}
        </label>
        <Textarea
          id={noteId}
          rows={2}
          maxLength={MAX_NOTE_LENGTH}
          autoFocus={asksNote && !asksNumber}
          value={note}
          disabled={sending}
          placeholder={picked.answer === "feedback" ? "e.g. Shorter, and mention the 2-year warranty" : undefined}
          onChange={(e) => {
            setNote(e.target.value);
            setError(null);
          }}
        />
      </div>

      {error && (
        <p role="alert" className="max-w-[70ch] text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant={picked.tone === "danger" ? "destructive" : "default"} disabled={sending}>
          {sending && <Loader2 className="animate-spin" aria-hidden />}
          {picked.label}
        </Button>
        <Button type="button" variant="ghost" disabled={sending} onClick={back}>
          <ArrowLeft aria-hidden /> Back
        </Button>
      </div>
    </form>
  );
}

/** The Brain's own words and codes, for whoever has to look into it. */
function Technical({ decision }: { decision: DecisionCard }) {
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="w-fit">Technical details</summary>
      <div className="mt-1.5 grid max-w-[80ch] gap-1 leading-relaxed break-words">
        <p>
          Question #{decision.id}
          {decision.taskId && ` · task ${decision.taskId}`}
          {decision.task?.agent && ` · ${decision.task.agent}`} · {decision.title}
        </p>
        {decision.text && <p>{decision.text}</p>}
        {decision.why && <p>Why: {decision.why}</p>}
      </div>
    </details>
  );
}
