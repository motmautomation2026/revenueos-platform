"""
runner_kit.py
=============

Shared pieces for tool runners (one runner per tool task: quickicp_accounts now; quickicp_contacts,
email and calls later). The orchestrator calls a runner; the runner returns a RunnerResult.

WHY
---
One place enforces the reliability rules, so every runner gets them the same way:
    - SAVE BEFORE ACTING: every external call gets a brain_tool_calls row BEFORE it is made.
    - PAID calls (company search, later: people/email/phone search, launches): a row still
      'running' on the next run means we crashed during the call. It becomes 'unknown' and a human
      decides (paid_call_unknown: rerun / skip / stop). It is NEVER repeated automatically.
    - FREE calls (LLM, Prospeo suggestion lookups, judging, Supabase saves): recorded with
      paid = false. A crash during one simply repeats it. A finished one is reused, not repeated.
    - The run lock is renewed before every paid call.

FLOW (inside a runner)
----
    ctx.free_call("payload", fn)        -> fixed key: done once, reused on every later run
    ctx.free_call("adjust", fn, seq=n)  -> new key each time (repeatable, recorded)
    ctx.paid_call("search", fn, seq=n)  -> new key each time; 'running' row BEFORE the call
    ctx.paid_batch("people:r0:b2", ...) -> a batch a later run may reach again: finished -> replayed
    ctx.resendable_call(step, reference, ...) -> the tool de-duplicates by reference: a crashed or
                                           failed call resends the SAVED request (email, Quickhowl)
    return RunnerResult.done(...) / .waiting(kind, question) / .stopped(note) / .failed(error)

KEYS (brain_tool_calls.idempotency_key)
----
    <run_key>:<task_id>:<step>            e.g. anvixa-ai-product-2026-10:T3:payload
    <run_key>:<task_id>:<step>:<seq>      e.g. anvixa-ai-product-2026-10:T3:search:2

DRY MODE (python orchestrator.py run <YYYY-MM> --dry)
---------
    ctx.dry = True: free calls run but are NOT recorded, paid calls are refused, no lock.

DEBUGGING
---------
    "STOPPED: paid call refused in --dry mode"  -> a runner tried to buy in a dry run (bug in the runner)
    "STOPPED: paid call key ... already used"   -> a runner reused a sequence number (bug in the runner)
    "STOPPED: lost the run lock"                -> the lock expired and another run took it over
    See every call: Supabase table brain_tool_calls, filtered on idempotency_key like '<run_key>:T3:%'.
"""

import json
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Callable

from quickicp import COUNTED_TOOL_TASKS, ToolError, percent_base, percent_of
from state_store import finish_step, get_decisions, get_steps, renew_run_lock, start_step


# Ledger keys of paid calls sent but not yet saved, in this process (read by quickicp.network_stop_line).
PAID_IN_FLIGHT: list[str] = []


class NothingToSend(ToolError):
    """
    A batch with nobody this channel can reach (no phone, all reached in the last 90 days, all worked in the CRM,
    all do-not-contact). Not a fault: the calls and WhatsApp runners finish the task with 0 and this note, so no
    person is asked (live 2026-12-22: QuickICP Main week 2 opened 12 task_failed questions that Retry cannot fix).
    Other runners still treat it as a ToolError (it is one), as before.
    """


@dataclass
class RunnerResult:
    """What a runner tells the orchestrator. Code decides which one."""
    kind: str                         # 'done' | 'waiting' | 'stopped' | 'failed' | 'running' | 'dry'
    achieved: int | None = None
    target: int | None = None
    output: dict = field(default_factory=dict)
    decision_kind: str | None = None  # for 'waiting': goal_check, goal_check_final, paid_call_unknown
    question: dict | None = None
    note: str | None = None           # for 'stopped' / 'failed' / 'dry'

    @classmethod
    def done(cls, achieved: int, target: int, output: dict, note: str) -> "RunnerResult":
        return cls("done", achieved, target, output, note=note)

    @classmethod
    def waiting(cls, kind: str, question: dict) -> "RunnerResult":
        return cls("waiting", decision_kind=kind, question=question)

    @classmethod
    def stopped(cls, note: str) -> "RunnerResult":
        return cls("stopped", note=note)

    @classmethod
    def failed(cls, error: str) -> "RunnerResult":
        return cls("failed", note=error)

    @classmethod
    def running(cls, note: str) -> "RunnerResult":
        """Still working (e.g. calls in progress): the task stays 'running', the next 'run' continues it."""
        return cls("running", note=note)


@dataclass
class RunnerContext:
    """What a runner gets: the run, its task, the lock holder, and the ledger helpers."""
    run: dict
    task: dict
    lock_holder: str | None           # None in --dry mode (no lock is taken)
    dry: bool = False

    def key(self, step: str, seq: int | None = None) -> str:
        """Idempotency key for one call of this task."""
        base = f"{self.run['run_key']}:{self.task['task_id']}:{step}"
        return base if seq is None else f"{base}:{seq}"

    def steps(self, step: str | None = None) -> list[dict]:
        """This task's brain_tool_calls rows (optionally one step name), oldest first."""
        rows = get_steps(self.task["id"])
        return [row for row in rows if step is None or row["step"] == step]

    def next_seq(self, step: str) -> int:
        """The next unused sequence number for a repeatable step."""
        return len(self.steps(step)) + 1

    def decisions(self, kind: str) -> list[dict]:
        """This task's decisions of one kind, oldest first."""
        return [d for d in get_decisions(self.run["id"]) if d["task_row_id"] == self.task["id"] and d["kind"] == kind]

    def free_call(self, step: str, fn: Callable[[], object], seq: int | None = None,
                  tool: str = "quickicp", request: dict | None = None):
        """
        A FREE, repeatable call (LLM, Prospeo lookups, judge, Supabase save), recorded with paid = false.
        Finished before -> its saved output is returned (not repeated). Crashed before -> repeated.
        """
        if self.dry:
            return fn()
        row, _ = start_step(self.task["id"], step, self.key(step, seq), tool, False, request)
        if row["status"] == "done":
            return row["output"]
        try:
            output = fn()
        except ToolError as error:
            finish_step(row["id"], "failed", error=str(error))
            raise
        finish_step(row["id"], "done", output=output)
        return output

    def paid_call(self, step: str, seq: int, fn: Callable[[], object], request: dict, tool: str = "quickicp"):
        """
        A PAID call. The 'running' row is saved BEFORE the call. A known failure (ToolError) is saved
        as 'failed'. A crash leaves it 'running' -> next run: 'unknown' + a human decides.
        """
        if self.dry:
            raise ToolError("STOPPED: paid call refused in --dry mode.")
        if self.lock_holder:
            renew_run_lock(self.run["id"], self.lock_holder)
        row, is_new = start_step(self.task["id"], step, self.key(step, seq), tool, True, request)
        if not is_new:
            raise ToolError(f"STOPPED: paid call key {self.key(step, seq)} already used; refusing to call again.")
        PAID_IN_FLIGHT.append(row["idempotency_key"])  # for the network-drop line only; cleared once saved
        try:
            response = fn()
        except ToolError as error:
            finish_step(row["id"], "failed", error=str(error))
            PAID_IN_FLIGHT.remove(row["idempotency_key"])
            raise
        finish_step(row["id"], "done", response={"items": response} if isinstance(response, list) else response)
        PAID_IN_FLIGHT.remove(row["idempotency_key"])
        return response

    def resendable_call(self, step: str, key: str, fn: Callable[[], object], request: dict, tool: str):
        """
        A PAID call the TOOL itself de-duplicates (same reference + same content -> duplicate / already
        started): email launch + approve, Quickhowl store + start. Saved BEFORE the call under our
        reference. Finished before -> the saved reply (not called again). Crashed or failed before ->
        the SAVED request is sent again automatically (no human needed, nothing is bought twice).
        """
        if self.dry:
            raise ToolError("STOPPED: paid call refused in --dry mode.")
        if self.lock_holder:
            renew_run_lock(self.run["id"], self.lock_holder)
        row, _ = start_step(self.task["id"], step, key, tool, True, request)
        if row["status"] == "done":
            return row["response"]
        try:
            response = fn()
        except ToolError as error:
            finish_step(row["id"], "failed", error=str(error))
            raise
        finish_step(row["id"], "done", response=response)
        return response

    def paid_batch(self, base: str, fn: Callable[[], list], request: dict, skipped: list[str],
                   tool: str = "quickicp") -> list:
        """
        A PAID batch that a later run may reach again (after a crash, the same round is redone):
            a finished attempt of this batch -> its SAVED reply (never bought again)
            a batch a human chose to skip    -> [] (treated as empty)
            otherwise                        -> a new attempt: <base>:a<n>, saved BEFORE the call
        base: '<step>:<batch id>', e.g. 'people:r0:b2' or 'emails:b1'.
        """
        step, batch_id = base.split(":", 1)
        rows = [r for r in self.steps(step) if r["idempotency_key"].startswith(self.key(base) + ":a")]
        done = [r for r in rows if r["status"] == "done"]
        if done:
            return done[-1]["response"]["items"]
        if base in skipped:
            return []
        return self.paid_call(step, f"{batch_id}:a{len(rows) + 1}", fn, request, tool)


OUTREACH_TASKS = {("Email Agent", "emails"), ("Quickhowl", "calls"), ("WhatsApp Agent", "messages")}
COOLDOWN_DAYS = 90       # nobody contacted on ANY channel in this many days goes into a new campaign


def contacts_source(task: dict, tasks: list[dict]) -> dict | None:
    """
    The done QuickICP contacts task (the batch) whose people an outreach task uses: the one it depends on (weekly
    batches: each week's campaigns depend on that week's contacts task), else, for older plans, the latest done one.
    """
    done = [t for t in tasks if t["agent"] == "QuickICP" and t["output_type"] == "contacts"
            and t["status"] == "done" and (t["result"] or {}).get("people_ids")]
    mine = [t for t in done if t["task_id"] in (task.get("depends_on") or [])]
    return (mine or done or [None])[-1]


def version_half(people_ids: list[int], split) -> list[int]:
    """
    A version's share of its batch: work order 'split' = [index, count], e.g. [0, 2] = version A's half, [1, 2] = B's.
    Every count-th id in id order, so the halves are fixed, disjoint and mixed. No split = the whole batch.
    """
    if split is None:
        return people_ids
    if not (isinstance(split, (list, tuple)) and len(split) == 2 and all(type(x) is int for x in split)
            and 0 <= split[0] < split[1]):
        raise ToolError(f"STOPPED: work order 'split' must be [index, count] with 0 <= index < count, got {split!r}.")
    return sorted(people_ids)[split[0]::split[1]]


def contacts_people_ids(ctx: RunnerContext) -> list[int]:
    """This task's person ids: its batch (contacts_source), its version's half (version_half). Stops if there is none.
    A call retry (work order `retry`, call_retry.py): only the people it names (still of the same batch)."""
    from state_store import get_tasks
    retry = (ctx.task.get("work_order") or {}).get("retry")
    if retry:
        return [int(p) for p in retry.get("people_ids") or []]
    source = contacts_source(ctx.task, get_tasks(ctx.run["id"]))
    if not source:
        raise ToolError(f"STOPPED: {ctx.task['task_id']} needs the people ids of a done QuickICP contacts task "
                        "in this run (e.g. T4). Run that task first.")
    return version_half(source["result"]["people_ids"], ctx.task["work_order"].get("split"))


def _when(value) -> datetime | None:
    """An ISO time from Supabase or SQLite as an aware datetime (no zone = UTC); unreadable -> None."""
    try:
        moment = datetime.fromisoformat(str(value).replace("Z", "+00:00").replace(" ", "T"))
    except (TypeError, ValueError):
        return None
    return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)


def e164(phone, country: str = "91") -> str:
    """A phone as E.164 ('+919811300501'); a bare 10-digit or 0-prefixed number is Indian (+91). Unusable -> ''."""
    raw = str(phone or "").strip()
    digits = "".join(ch for ch in raw if ch.isdigit())
    if raw.startswith("00"):
        raw, digits = "+", digits[2:]
    if raw.startswith("+"):
        return "+" + digits if 8 <= len(digits) <= 15 else ""
    if len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    if len(digits) == 10:
        return "+" + country + digits
    return "+" + digits if 11 <= len(digits) <= 15 else ""


def recently_contacted(ctx, days: int = COOLDOWN_DAYS, read=None, now: datetime | None = None) -> set[int]:
    """
    QuickICP person ids this customer reached on ANY channel in the last `days`: the CRM's lead results (027) + the
    people of the brain's own launched outreach tasks (result.people_ids; test runs reached only our test numbers).
    Not counted: this task and the other outreach tasks of THIS run that use the SAME batch (one batch gets every
    channel). CRM unreadable -> CrmWait (fail-closed, like do-not-contact).
    """
    from state_store import get_runs, get_tasks
    if read is None:
        from supabase_store import crm_recent_contacts as read
    since = (now or datetime.now(timezone.utc)) - timedelta(days=days)
    here = get_tasks(ctx.run["id"])
    batch = (contacts_source(ctx.task, here) or {}).get("task_id")

    def same_batch(task: dict) -> bool:
        return task["task_id"] == ctx.task["task_id"] or (contacts_source(task, here) or {}).get("task_id") == batch

    by_id = {t["task_id"]: t for t in here}
    try:
        crm = read(ctx.run["customer"], since.isoformat())
    except Exception as error:                                   # noqa: BLE001 -- any read problem = wait
        raise CrmWait(f"waiting: the CRM's contact history cannot be read now ({type(error).__name__}); "
                      "nothing is launched until it can (90-day cooldown).") from error
    ids = {int(r["quickicp_person_id"]) for r in crm if str(r.get("quickicp_person_id") or "").isdigit()
           and not (r.get("run_key") == ctx.run["run_key"] and r.get("task_id") in by_id and same_batch(by_id[r["task_id"]]))}
    for run in get_runs(ctx.run["customer"]):
        if run.get("test_mode"):
            continue
        for task in (here if run["id"] == ctx.run["id"] else get_tasks(run["id"])):
            people = (task.get("result") or {}).get("people_ids") or []
            finished = _when(task.get("finished_at"))
            if ((task["agent"], task["output_type"]) in OUTREACH_TASKS and people and finished and finished >= since
                    and not (run["id"] == ctx.run["id"] and same_batch(task))):
                ids.update(int(p) for p in people)
    return ids


def cooled_people(ctx, batch: list[int], read=None, points=None, now: datetime | None = None) -> list[int]:
    """
    The batch's people the 90-day cooldown leaves out: the same QuickICP id as someone reached lately, OR the same
    email (lowercase) OR the same phone (E.164), so one human found again under a new id is still left out.
    Emails / phones come from the people table (supabase_store.people_contact_points). Unreadable -> CrmWait.
    """
    if points is None:
        from supabase_store import people_contact_points as points
    reached = recently_contacted(ctx, read=read, now=now)
    if not reached:
        return []
    try:
        known = points(ctx.run["customer"], sorted(reached | set(batch)))
    except Exception as error:                                   # noqa: BLE001 -- any read problem = wait
        raise CrmWait(f"waiting: contact details cannot be read now ({type(error).__name__}); "
                      "nothing is launched until they can (90-day cooldown).") from error
    emails = {((known.get(p) or {}).get("email") or "").strip().lower() for p in reached} - {""}
    phones = {e164((known.get(p) or {}).get("phone")) for p in reached} - {""}
    out = []
    for pid in batch:
        mine = known.get(pid) or {}
        if (pid in reached or (mine.get("email") or "").strip().lower() in emails
                or e164(mine.get("phone")) in phones):
            out.append(pid)
    return out


def contacts_split(ctx: RunnerContext, read=None, points=None) -> tuple[list[int], list[int], list[int]]:
    """
    This task's person ids split into (to contact, left out because the CRM is already working them, left out by
    the 90-day cooldown). Every outreach runner selects its people through this, so the brain never re-contacts
    a lead a human already handled or one any channel reached lately. The CRM-handled feed is fail-open (a feed
    problem skips nobody); the cooldown is fail-closed (CrmWait). The runner records the skipped ids.
    """
    batch = contacts_people_ids(ctx)
    cooled_out = cooled_people(ctx, batch, read=read, points=points)
    people_ids = [pid for pid in batch if pid not in cooled_out]
    if batch and not people_ids:
        raise NothingToSend(f"STOPPED: all {len(batch)} of {ctx.task['task_id']}'s contacts were reached on some channel "
                        f"in the last {COOLDOWN_DAYS} days; nothing to send. A new batch of contacts is needed.")
    from orch import brain_log
    if cooled_out:
        brain_log.write("INFO", f"cooldown: {ctx.task['task_id']} left out {len(cooled_out)} of {len(batch)} "
                                f"contact(s) reached in the last {COOLDOWN_DAYS} days.")
    from supabase_store import crm_handled_quickicp_ids
    handled = crm_handled_quickicp_ids(ctx.run["customer"])
    if not handled:
        return people_ids, [], cooled_out
    kept = [pid for pid in people_ids if pid not in handled]
    skipped = [pid for pid in people_ids if pid in handled]
    if skipped:
        brain_log.write("INFO", f"crm feedback: {ctx.task['task_id']} left out {len(skipped)} of "
                                f"{len(people_ids)} contact(s) already being worked in the CRM.")
    return kept, skipped, cooled_out


def nothing_to_send(ctx: "RunnerContext", reason: str) -> RunnerResult:
    """
    The task's batch has nobody this channel can reach (NothingToSend): done with 0, the reason as its note, and no
    question for a person. --dry says what would happen.
    """
    note = reason.removeprefix("STOPPED: ").rstrip(".") + ". Nobody new to contact on this channel this week; nothing was sent."
    if ctx.dry:
        return RunnerResult("dry", achieved=0, target=ctx.task.get("target_number"), note=note,
                            output={"lines": [f"Would do:               nothing ({note})"]})
    return RunnerResult.done(0, ctx.task.get("target_number") or 0,
                             {"nothing_to_send": reason, "launched": 0, "person_ids": []}, note)


def budget_over(ctx, target: int) -> dict | None:
    """
    Would this contacts task (target people) take the run past the month's lead budget (plan 'targets', weekly mode)?
    The other contacts tasks count as the planner counts them: done / stopped = the people they got, the rest = their
    target (reserved). None = no budget on this run, or within it; else {'budget', 'others', 'total', 'left'}.
    """
    from state_store import get_tasks
    budget = ((ctx.run.get("plan") or {}).get("targets") or {}).get("lead_budget")
    if not budget:
        return None
    others = sum((t.get("achieved_number") or 0) if t["status"] in ("done", "stopped") else (t.get("target_number") or 0)
                 for t in get_tasks(ctx.run["id"]) if t["output_type"] == "contacts" and t["id"] != ctx.task["id"])
    total = others + target
    return {"budget": budget, "others": others, "total": total, "left": max(0, budget - others)} if total > budget else None


def target_titles(ctx) -> list[str]:
    """The job titles the batch's contacts task searched for (its 'titles' step), [] if none were recorded."""
    from state_store import get_tasks
    source = contacts_source(ctx.task, get_tasks(ctx.run["id"]))
    rows = [s for s in get_steps(source["id"]) if s["step"] == "titles" and s["status"] == "done"] if source else []
    titles = rows[-1]["output"] if rows else []
    titles = json.loads(titles) if isinstance(titles, str) else titles
    return [str(t) for t in titles or []]


def list_clean(ctx, channel: str, people: list[dict], mx=None) -> tuple[list[dict], dict]:
    """The automatic list clean (list_clean.py) before the do-not-contact filter: (kept, counts per reason)."""
    import list_clean as lc
    chosen = (ctx.task.get("work_order") or {}).get("channels")      # the planner's stamp; none = all three
    kept, counts = lc.clean(people, channel, target_titles(ctx), mx or MX_LOOKUP, channels=chosen)
    if counts["dropped"]:
        from orch import brain_log
        brain_log.write("INFO", f"list clean: {ctx.task['task_id']} ({channel}) kept {counts['kept']} of "
                                f"{counts['checked']}: " + ", ".join(f"{k} {v}" for k, v in counts["dropped"].items()))
    return kept, counts


MX_LOOKUP = None    # None = list_clean.mx_lookup (the system DNS resolver); a selftest sets a fake


# ================= WEEKLY WINNER + APPROVAL REUSE =================

def winner_output(ctx, step: str) -> dict | None:
    """
    W{n}-A copies last week's winning version (weekly/manager.py: work order content_from = the winner's task row):
    that task's latest done `step` output (its saved request), or None (no winner / not built).
    """
    row = (ctx.task.get("work_order") or {}).get("content_from")
    if not row:
        return None
    done = [s for s in get_steps(row) if s["step"] == step and s["status"] == "done"]
    return done[-1]["output"] if done else None


def winner_feedback(ctx, kind: str) -> list[str]:
    """The winner task's answered 'feedback' notes of this decision kind (its content was rewritten with them)."""
    row = (ctx.task.get("work_order") or {}).get("content_from")
    return [d["reason"] or "" for d in get_decisions(ctx.run["id"]) if row and d["task_row_id"] == row
            and d["kind"] == kind and d["status"] == "answered" and d["answer"] == "feedback"]


def version_hash(data) -> str:
    """A short, stable hash of one content version (calls: the agent script; WhatsApp: the message inputs)."""
    import hashlib
    return hashlib.sha256(json.dumps(data, sort_keys=True, ensure_ascii=False, default=str).encode()).hexdigest()[:16]


def approved_version(ctx, kind: str, field_name: str, value, reads=None) -> dict | None:
    """
    An earlier 'yes' (kind) whose question[field_name] == value, in any run of this customer with the SAME test mode,
    if NO task that version was approved on ever got a campaign_health warning. None = a person must be asked.
    """
    if not value:
        return None
    if reads is None:
        from state_store import get_runs
        reads = (get_runs, get_decisions)
    get_runs, read_decisions = reads
    yes, warned = [], set()
    for run in get_runs(ctx.run["customer"]):
        if bool(run.get("test_mode")) != bool(ctx.run.get("test_mode")):
            continue
        for d in read_decisions(run["id"]):
            if (d["kind"] == kind and d["status"] == "answered" and d["answer"] == "yes"
                    and (d.get("question") or {}).get(field_name) == value):
                yes.append(d)
            elif d["kind"] == "campaign_health":
                warned.add(d.get("task_row_id"))
    if not yes or any(d.get("task_row_id") in warned for d in yes):
        return None
    return yes[0]


def reuse_approval(ctx, kind: str, question: dict, field_name: str = "version") -> dict | None:
    """The same approved version, never warned about: the brain records the 'yes' itself. -> the earlier decision."""
    prior = approved_version(ctx, kind, field_name, question.get(field_name))
    if prior:
        from state_store import record_decision
        record_decision(ctx.run["id"], kind, "yes", "brain",
                        f"same version ({field_name} {question[field_name]}) as approved in decision #{prior['id']}; "
                        "no campaign_health warning on it", question=question, task_row_id=ctx.task["id"])
    return prior


class CrmWait(ToolError):
    """The CRM's do-not-contact list could not be read: nothing is launched, the task stays 'running' (waits)."""


# Which brain_dnc scopes block a channel: a phone do-not-contact covers calls and WhatsApp (same number).
DNC_SCOPES = {"email": {"all", "email"}, "call": {"all", "phone"}, "whatsapp": {"all", "phone", "whatsapp"}}


def last10(phone) -> str:
    digits = "".join(ch for ch in str(phone or "") if ch.isdigit())
    return digits[-10:] if len(digits) >= 10 else ""


def dnc_block(customer: str, channel: str, read=None) -> dict:
    """{'ids', 'emails', 'phones'} the CRM says must not get this channel. Unreadable -> CrmWait (never launch blind)."""
    if read is None:
        from supabase_store import crm_dnc as read
    try:
        rows = read(customer)
    except Exception as error:                                   # noqa: BLE001 -- any read problem = wait
        raise CrmWait(f"waiting: the CRM's do-not-contact list cannot be read now ({type(error).__name__}); "
                      "nothing is launched until it can.") from error
    rows = [r for r in rows if r.get("scope") in DNC_SCOPES[channel]]
    return {"ids": {int(r["quickicp_person_id"]) for r in rows if str(r.get("quickicp_person_id") or "").isdigit()},
            "emails": {r["email"].strip().lower() for r in rows if r.get("email")},
            "phones": {last10(r.get("phone_e164")) for r in rows if last10(r.get("phone_e164"))}}


def is_blocked(block: dict, person_id=None, email=None, phone=None) -> bool:
    return (person_id in block["ids"] or (email or "").strip().lower() in block["emails"]
            or (bool(last10(phone)) and last10(phone) in block["phones"]))


def dnc_filter(ctx, channel: str, people: list[dict], read=None) -> tuple[list[dict], list[int]]:
    """QuickICP people rows -> (allowed, ids left out because the CRM blocks this channel for them)."""
    block = dnc_block(ctx.run["customer"], channel, read)
    blocked = [p["id"] for p in people
               if is_blocked(block, p["id"], p.get("email"), p.get("phone_number") or p.get("phone"))]
    return [p for p in people if p["id"] not in blocked], blocked


def dnc_gate(ctx, channel: str, person_ids: list[int], emails=(), phones=(), read=None) -> None:
    """Right before the step that sends: re-read the list. Unreadable -> CrmWait; anyone blocked now -> STOPPED."""
    block = dnc_block(ctx.run["customer"], channel, read)
    hits = ([f"person {pid}" for pid in person_ids if pid in block["ids"]]
            + [e for e in emails if is_blocked(block, email=e)] + [p for p in phones if is_blocked(block, phone=p)])
    if hits:
        raise ToolError(f"STOPPED: {len(hits)} recipient(s) became do-not-contact in the CRM since the campaign "
                        f"was prepared ({', '.join(hits[:5])}); nothing was sent. Stop this task and re-plan.")


def run_understanding(run: dict) -> dict:
    """
    The brain's understanding saved IN the run (brain_customer_runs.understanding, from 'load').
    Runners and judges use this, never data/understanding.json (that file belongs to the latest plan,
    which may not be this run's). Missing -> STOPPED, never a silent fallback to the file.
    """
    understanding = run.get("understanding")
    if not understanding:
        raise ToolError(f"STOPPED: run {run['run_key']} has no understanding saved. Load the plan again "
                        "(python orchestrator.py load <YYYY-MM>) so the run carries its own understanding.")
    return understanding


def target_for(task: dict, test_cap: int) -> int:
    """
    How many results a tool task needs (code):
        TEST_TARGET_OVERRIDE in .env (test mode only) -> that number
        a % target ('100% of T4 contacts')            -> percent_target: share x T4's achieved number
        TEST_MODE                                     -> min(target_number, test_cap)
        real                                          -> target_number
    Then the platform's Staging limit, if the person set one for this customer (run_for.py):
        STAGING_COMPANIES for an 'accounts' task, STAGING_PEOPLE for a 'contacts' task
                                                      -> never more than that, in test OR real mode
    """
    from quickicp import TEST_MODE
    import os
    override = (os.getenv("TEST_TARGET_OVERRIDE") or "").strip()
    if override:
        if not TEST_MODE:
            raise ToolError("STOPPED: TEST_TARGET_OVERRIDE is only allowed in TEST_MODE. Remove it from .env.")
        if not override.isdigit() or int(override) < 1:
            raise ToolError(f"STOPPED: TEST_TARGET_OVERRIDE must be a whole number > 0, got '{override}'.")
        return int(override)
    number = task["target_number"]
    if number is None and percent_of(task["work_order"].get("target")) is not None:
        number = percent_target(task)[0]                  # '100% of T4 contacts': a share, resolved now
    if number is None:
        raise ToolError(f"STOPPED: {task['task_id']} target has no number: '{task['work_order'].get('target')}'.")
    target = min(number, test_cap) if TEST_MODE else number
    limit = staging_limit(task)
    return min(target, limit) if limit else target


STAGING_LIMITS = {"accounts": "STAGING_COMPANIES", "contacts": "STAGING_PEOPLE"}


def staging_limit(task: dict) -> int | None:
    """The person's own limit for this kind of task in the platform's Staging mode, or None."""
    import os
    value = (os.getenv(STAGING_LIMITS.get(task.get("output_type") or "", "")) or "").strip()
    return int(value) if value.isdigit() and int(value) > 0 else None


def percent_target(task: dict) -> tuple[int, str]:
    """
    A % target as a count (code): ceil(share x the achieved number of the counted task it is a share of),
    e.g. '100% of T4 contacts' with T4 done at 6 -> (6, 'T4'). That task: named in the text, else the only
    counted task this one depends on (quickicp.percent_base). Unknown base or base not done -> STOPPED.
    """
    import math
    from state_store import get_tasks
    text = task["work_order"].get("target")
    share = percent_of(text)
    tasks = {t["task_id"]: t for t in get_tasks(task["run_id"])}
    counted = {tid for tid, t in tasks.items() if (t["agent"], t["output_type"]) in COUNTED_TOOL_TASKS}
    base = percent_base(text, task["depends_on"], counted)
    if base is None:
        raise ToolError(f"STOPPED: {task['task_id']} target '{text}' is a share, but it is not clear of which task: "
                        "name it (e.g. '100% of T4 contacts') or depend on exactly one counted task.")
    if tasks[base]["status"] != "done" or tasks[base]["achieved_number"] is None:
        raise ToolError(f"STOPPED: {task['task_id']} target '{text}' is a share of {base}, which is not done yet.")
    return math.ceil(share * tasks[base]["achieved_number"] / 100), base
