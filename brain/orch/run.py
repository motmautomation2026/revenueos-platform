"""
orch/run.py
===========

The run loop: one step per 'run' (answers, human tasks, ONE tool runner, settle), --until-wait, --dry, review, unlock, and WIRED_RUNNERS (the one dict of runners every caller shares).
Moved unchanged from orchestrator.py (Stage C, 2026-10-15). Import it through orchestrator, which
re-exports every name; this file never imports orchestrator.
"""

import time
from datetime import datetime, timezone

from quickicp import ToolError
from state_store import (
    ALLOWED_ANSWERS, answer_decision, force_unlock, get_decisions, get_run, get_tasks, list_open_decisions,
    lock_holder, now_iso, open_decision, ready_tasks, record_decision, release_run_lock, renew_run_lock,
    take_run_lock, update_run, update_task,
)
from auto_approve import auto_answer_for
from runner_kit import CrmWait, RunnerContext, RunnerResult, run_understanding
from runner_quickicp_accounts import RealAccountsTools, run_quickicp_accounts
from runner_quickicp_contacts import RealContactsTools, run_quickicp_contacts
from runner_email import RealEmailTools, run_email
from runner_calls import RealCallTools, run_calls
from runner_whatsapp import RealWhatsAppTools, run_whatsapp
from orch.common import approval_of, find_run, month_of


# ================= RUN (part 1: human tasks; tool runners plug in later) =================

# People do these tasks: the orchestrator opens a decision and the person answers it.
HUMAN_AGENTS = {"CAM", "Content & Training", "Human Tele Calling", "LinkedIn Agent", "Sales Engineer", "Human Field", "Digital Visibility"}
# Gate tasks can never be skipped: only done or stop (code rule, enforced by the decision kind).
GATE_TYPES = {"data_approval", "content", "client_training", "readiness"}
HUMAN_KINDS = {"human_task", "human_gate_task"}

# Tool tasks: (agent, output_type) -> runner name. A runner is wired when it is in WIRED_RUNNERS.
TOOL_ROUTES = {
    ("QuickICP", "accounts"): "quickicp_accounts",   # company_loop -> save_companies
    ("QuickICP", "contacts"): "quickicp_contacts",   # people_loop, emails, phones -> save_people
    ("Email Agent", "emails"): "email",              # email_tool launch -> samples -> approve
    ("Quickhowl", "calls"): "calls",                 # quickhowl launch -> start -> results
    ("WhatsApp Agent", "messages"): "whatsapp",      # whatsapp_tool launch -> samples -> approve -> start
}
# Wired runners: name -> (runner function, toolset factory). The selftest swaps the factory for fakes.
WIRED_RUNNERS: dict = {
    "quickicp_accounts": (run_quickicp_accounts, lambda ctx: RealAccountsTools(
        ctx.run["run_key"], ctx.task["task_id"], run_understanding(ctx.run), ctx.task["work_order"])),
    "quickicp_contacts": (run_quickicp_contacts, lambda ctx: RealContactsTools(
        ctx.run["run_key"], ctx.task["task_id"], run_understanding(ctx.run), ctx.task["work_order"])),
    "email": (run_email, lambda ctx: RealEmailTools(run_understanding(ctx.run), ctx.task["work_order"])),
    "calls": (run_calls, lambda ctx: RealCallTools(
        ctx.run["run_key"], ctx.task["task_id"], run_understanding(ctx.run), ctx.task["work_order"])),
    "whatsapp": (run_whatsapp, lambda ctx: RealWhatsAppTools(
        ctx.run["run_key"], ctx.task["task_id"], run_understanding(ctx.run), ctx.task["work_order"])),
}
# Every real toolset gets the run's understanding (brain_customer_runs) and THIS task's work order:
# a run never reads data/understanding.json or data/work_orders.json (they belong to the latest plan).
# Decisions a tool task can wait for; the runner itself reads and acts on the answer.
TOOL_DECISION_KINDS = {"goal_check", "goal_check_final", "paid_call_unknown", "email_approve", "call_start", "whatsapp_send",
                       "budget_over"}


def auto_resolve_overdue(run: dict, timeout_seconds) -> list[str]:
    """
    Timed auto-approval (opt-in per project): answer routine gate decisions that have been open longer
    than `timeout_seconds` as 'auto (timer)', so the run does not park in "Needs a person" while no one
    objects. Which gates and which answer are decided by auto_approve.auto_answer_for (a human work task
    is auto-'skip', a gate is auto-'done', email/call sends are auto-'yes'; exception decisions are left
    for a person). A no-op when the window is unset / <= 0, so the default behaviour is unchanged.
    A decision a human answered in the meantime is skipped (answer_decision refuses a non-open decision).
    """
    try:
        timeout = int(timeout_seconds)
    except (TypeError, ValueError):
        return []
    if timeout <= 0:
        return []
    now = datetime.now(timezone.utc)
    applied = []
    for decision in list_open_decisions(run["id"]):
        answer = auto_answer_for(decision, timeout, now)
        if not answer:
            continue
        try:
            answer_decision(decision["id"], answer, decided_by="auto (timer)",
                            reason=f"auto-approved after {timeout}s (no one objected)")
            applied.append(f"{decision['kind']} #{decision['id']} -> {answer} (auto after {timeout}s)")
        except ToolError:
            continue   # a human answered it just now, or that answer is not offered: leave it
    return applied


def task_types(task: dict) -> set[str]:
    """The task's types from its work order ('requirements, coordination' or a list)."""
    raw = task["work_order"].get("task_types") or task["work_order"].get("task_type") or ""
    items = raw if isinstance(raw, list) else str(raw).split(",")
    return {item.strip() for item in items if item.strip()}


def route(task: dict) -> tuple[str, str | None]:
    """('human', None) or ('tool', runner_name). Code decides from agent and output type."""
    if task["agent"] in HUMAN_AGENTS:
        return "human", None
    runner = TOOL_ROUTES.get((task["agent"], task["output_type"]))
    if runner:
        return "tool", runner
    raise ToolError(f"STOPPED: no human or tool route for {task['task_id']} "
                    f"(agent '{task['agent']}', output '{task['output_type']}').")


def human_kind(task: dict) -> str:
    """'human_gate_task' (done / stop only) for gate tasks, otherwise 'human_task' (done / skip / stop)."""
    return "human_gate_task" if task_types(task) & GATE_TYPES else "human_task"


def human_question(task: dict) -> dict:
    """What the person is asked to do, from the work order."""
    wo = task["work_order"]
    return {"text": f"Do {task['task_id']} ({task['agent']} / {task['output_type']}). Done when: {wo.get('done_when')}",
            "target": wo.get("target"), "instructions": wo.get("instructions", []),
            "done_when": wo.get("done_when"), "escalate_if": wo.get("escalate_if")}


def start_human_task(run: dict, task: dict) -> dict:
    """
    pending/running -> decision open -> waiting_human. Each step is safe to repeat after a crash:
    open_decision() returns the SAME open decision if one already exists for this task and kind.
    """
    kind = human_kind(task)
    if task["status"] == "pending":
        task = update_task(task["id"], status="running", started_at=now_iso())
    # After a crash the decision may already exist, even already ANSWERED: reuse it, never ask twice.
    earlier = [d for d in get_decisions(run["id"]) if d["task_row_id"] == task["id"] and d["kind"] == kind]
    decision = earlier[-1] if earlier else open_decision(run["id"], kind, human_question(task), task["id"])
    update_task(task["id"], status="waiting_human", waiting_for=kind)
    return decision


def latest_answer(decisions: list[dict], task: dict) -> dict | None:
    """
    The answer to what this task is waiting for NOW: its newest question of that kind, once answered. While the
    newest one is open, an older answer never counts (live, quickicp-main 2026-12-21: a task that failed again
    after 'retry' was retried on that old answer in every step, so no other task ever ran).
    """
    mine = [d for d in decisions if d["task_row_id"] == task["id"] and d["kind"] == task["waiting_for"]]
    return mine[-1] if mine and mine[-1]["status"] == "answered" else None


def apply_answers(run: dict) -> list[str]:
    """Apply every answered decision a waiting task is waiting for. Returns what was applied."""
    applied = []
    decisions = get_decisions(run["id"])
    for task in get_tasks(run["id"]):
        if task["status"] != "waiting_human" or task["waiting_for"] not in HUMAN_KINDS:
            continue
        d = latest_answer(decisions, task)
        if not d:
            continue
        note = {"answer": d["answer"], "note": d["reason"], "decided_by": d["decided_by"], "decision_id": d["id"]}
        if d["answer"] == "stop":
            update_task(task["id"], status="stopped", waiting_for=None, last_error=f"stopped by {d['decided_by']}: "
                        f"{d['reason']}", result=note, finished_at=now_iso())
        else:   # done, or skip (never offered for gate tasks)
            update_task(task["id"], status="done", waiting_for=None,
                        result={**note, "skipped": d["answer"] == "skip"}, finished_at=now_iso())
        applied.append(f"{task['task_id']} -> {'stopped' if d['answer'] == 'stop' else 'done'} "
                       f"({d['answer']}: {d['reason']})")
    return applied


def blocked_tasks(tasks: list[dict]) -> dict[str, list[str]]:
    """Pending tasks that can never start, with the stopped task(s) that block them (directly or indirectly)."""
    by_id = {t["task_id"]: t for t in tasks}
    memo: dict[str, set[str]] = {}

    def stoppers(task_id: str) -> set[str]:
        if task_id not in memo:
            memo[task_id] = set()
            for dep in by_id[task_id]["depends_on"]:
                if by_id[dep]["status"] == "stopped":
                    memo[task_id].add(dep)
                memo[task_id] |= stoppers(dep)
        return memo[task_id]

    return {t["task_id"]: sorted(stoppers(t["task_id"])) for t in tasks
            if t["status"] == "pending" and stoppers(t["task_id"])}


def settle_run(run: dict) -> dict:
    """
    Run -> 'done' when every task is done; -> 'stopped' when nothing can move and some task is stopped.
    Weekly mode: a weekly run stays open until its month's last week has started (the next week adds tasks), and a
    task the weekly batches replaced does not count.
    """
    from orch.week import is_replaced, weekly_open
    if weekly_open(run):
        return run
    tasks = [t for t in get_tasks(run["id"]) if not is_replaced(t)]
    statuses = {t["status"] for t in tasks}
    if statuses == {"done"}:
        return update_run(run["id"], status="done")
    can_move = ready_tasks(run["id"]) or statuses & {"waiting_human", "running"}
    if not can_move and "stopped" in statuses:
        stopped = [f"{t['task_id']} ({t['last_error']})" for t in tasks if t["status"] == "stopped"]
        blocked = blocked_tasks(tasks)
        reason = ("STOPPED: no task can move. Stopped: " + "; ".join(stopped)
                  + (f". Blocked by them: {', '.join(sorted(blocked))}" if blocked else ""))
        return update_run(run["id"], status="stopped", stop_reason=reason)
    return run


def apply_task_failed(run: dict) -> list[str]:
    """A tool task waiting on task_failed: retry -> running (the runner runs again), skip -> done, stop -> stopped."""
    applied = []
    decisions = get_decisions(run["id"])
    for task in get_tasks(run["id"]):
        if task["status"] != "waiting_human" or task["waiting_for"] != "task_failed":
            continue
        d = latest_answer(decisions, task)
        if not d:
            continue
        note = {"answer": d["answer"], "note": d["reason"], "decided_by": d["decided_by"], "decision_id": d["id"]}
        if d["answer"] == "retry":
            update_task(task["id"], status="running", waiting_for=None, attempts=task["attempts"] + 1)
        elif d["answer"] == "skip":
            update_task(task["id"], status="done", waiting_for=None, result={**note, "skipped": True},
                        finished_at=now_iso())
        else:
            update_task(task["id"], status="stopped", waiting_for=None, result=note, finished_at=now_iso(),
                        last_error=f"stopped by {d['decided_by']} after a failure: {d['reason']}")
        applied.append(f"{task['task_id']} -> {d['answer']} after a failure ({d['reason']})")
    return applied


def tool_task_to_resume(run: dict) -> dict | None:
    """A tool task the runner must continue: left 'running' (crash / retry), or its decision is answered."""
    decisions = get_decisions(run["id"])
    for task in get_tasks(run["id"]):
        if route(task)[0] != "tool":
            continue
        if task["status"] == "running":
            return task
        if task["status"] == "waiting_human" and task["waiting_for"] in TOOL_DECISION_KINDS:
            if latest_answer(decisions, task):
                return task
    return None


def invoke_runner(run: dict, task: dict, holder: str | None, dry: bool = False) -> RunnerResult:
    """Call the task's runner with its toolset. A known failure (ToolError) becomes a 'failed' result."""
    runner, make_tools = WIRED_RUNNERS[route(task)[1]]
    ctx = RunnerContext(run=run, task=task, lock_holder=holder, dry=dry)
    try:
        return runner(ctx, make_tools(ctx))
    except CrmWait as error:                 # CRM down = wait, not fail: the next 'run' tries again
        if dry:
            raise
        return RunnerResult.running(str(error))
    except ToolError as error:
        if dry:
            raise
        return RunnerResult.failed(str(error))


def apply_result(run: dict, task: dict, result: RunnerResult) -> str:
    """Save what the runner returned on the task (and the brain review). Returns one report line."""
    if result.kind == "done":
        update_task(task["id"], status="done", waiting_for=None, achieved_number=result.achieved,
                    result={**result.output, "note": result.note}, finished_at=now_iso(), last_error=None)
        review = record_decision(run["id"], "brain_review", "done", "brain",
                                 f"code: achieved {result.achieved} of target {result.target}. {result.note}",
                                 question={"achieved": result.achieved, "target": result.target}, task_row_id=task["id"])
        return f"{task['task_id']} -> done: {result.note} (brain review #{review['id']})"
    if result.kind == "waiting":
        decision = open_decision(run["id"], result.decision_kind, result.question, task["id"])
        update_task(task["id"], status="waiting_human", waiting_for=result.decision_kind)
        allowed = " | ".join(sorted(ALLOWED_ANSWERS[result.decision_kind]))
        return (f"{task['task_id']} -> waiting for decision #{decision['id']} ({result.decision_kind}): "
                f"{result.question['text']}\n            answer: python orchestrator.py answer {decision['id']} <{allowed}> \"note\"")
    if result.kind == "stopped":
        update_task(task["id"], status="stopped", waiting_for=None, last_error=result.note, finished_at=now_iso())
        return f"{task['task_id']} -> stopped: {result.note}"
    if result.kind == "running":
        update_task(task["id"], status="running", waiting_for=None)
        return f"{task['task_id']} -> still running: {result.note}\n            next: python orchestrator.py run <YYYY-MM>"
    decision = open_decision(run["id"], "task_failed", {
        "text": f"{task['task_id']} failed: {result.note}. retry = run it again, skip = mark done without "
                "result, stop = stop this task."}, task["id"])
    update_task(task["id"], status="waiting_human", waiting_for="task_failed", last_error=result.note)
    return (f"{task['task_id']} -> FAILED: {result.note}\n            decision #{decision['id']}: "
            f"python orchestrator.py answer {decision['id']} <retry | skip | stop> \"note\"")


MONITOR_WAIT_SECONDS = 30        # the campaign monitor holds a run only for the seconds it takes to save results
MONITOR_BUSY = "a tool is still running (the campaign monitor is saving results; run again later)"


def take_lock_after_monitor(run_id: int, holder: str, sleep=time.sleep) -> bool:
    """take_run_lock; held by the campaign monitor -> wait for it (up to MONITOR_WAIT_SECONDS), False if it still
    holds it. Any other holder -> the usual 'run is busy' STOPPED."""
    for waited in range(MONITOR_WAIT_SECONDS + 1):
        try:
            take_run_lock(run_id, holder)
            return True
        except ToolError as busy:
            if "locked by campaign_monitor@" not in str(busy):
                raise
        if waited < MONITOR_WAIT_SECONDS:
            sleep(1)
    return False


def cmd_run(customer: str, month: str) -> dict:
    """
    One step of the run, under the run lock: apply answers, finish half-done tasks, run at most ONE
    tool runner and start at most ONE new task, then settle the run status. Returns a summary (for tests).
    """
    run = find_run(customer, month)
    if run["status"] != "running":
        print(f"Run {run['run_key']} is '{run['status']}', nothing to do. {run.get('stop_reason') or ''}")
        return {"run_status": run["status"], "applied": [], "resumed": [], "started": None, "not_wired": [],
                "tool": None}
    holder = lock_holder()
    if not take_lock_after_monitor(run["id"], holder):
        take_run_lock(run["id"], holder)          # a person's one step: still busy -> the usual STOPPED (Try again)
    try:
        return run_step(run, holder)
    finally:
        release_run_lock(run["id"], holder)   # also after an error; a killed process: the lock expires


def run_step(run: dict, holder: str, stop_before_new_paid: bool = False) -> dict:
    """
    The body of cmd_run (the caller holds the lock).
    stop_before_new_paid (--until-wait): do not START a new QuickICP task (it buys data); report it instead.
    """
    # Timed auto-approval FIRST (opt-in per project): answer routine gate decisions that have waited past
    # the project's window, so the ones answered here are applied in this same step. A no-op when unset.
    from supabase_store import auto_approve_seconds
    auto_applied = auto_resolve_overdue(run, auto_approve_seconds(run.get("customer")))

    # Crash recovery: a human task left 'running' gets its decision (the same one if it exists,
    # even if it was already answered), so the answer below is applied in this same run.
    resumed = []
    for task in get_tasks(run["id"]):
        if task["status"] == "running" and route(task)[0] == "human":
            start_human_task(run, task)
            resumed.append(task["task_id"])

    applied = auto_applied + apply_answers(run) + apply_task_failed(run)

    # At most ONE tool runner per call: first a tool task to continue, else (below) a new one.
    tool_line, tool_kind, started, decision, not_wired, blocked_paid, auto_paid = None, None, None, None, [], None, None
    resume = tool_task_to_resume(run)
    if resume:
        result = invoke_runner(run, resume, holder)
        tool_kind, tool_line = result.kind, apply_result(run, resume, result)
    else:
        for task in ready_tasks(run["id"]):
            kind, runner = route(task)
            if kind == "human":
                decision, started = start_human_task(run, task), task
                break
            if runner in WIRED_RUNNERS:
                if stop_before_new_paid and task["agent"] in PAID_DATA_AGENTS:
                    auto_paid = paid_within_budget(run, task)
                    if not auto_paid:
                        blocked_paid = task["task_id"]
                        break
                    from orch import brain_log
                    brain_log.write("INFO", f"--until-wait: {task['task_id']} {auto_paid}")
                started = update_task(task["id"], status="running", started_at=now_iso())
                result = invoke_runner(run, started, holder)
                tool_kind, tool_line = result.kind, apply_result(run, started, result)
                break
            not_wired.append(f"{task['task_id']} needs runner '{runner}' (not wired yet)")

    run = settle_run(run)

    # Report
    print(f"Run {run['run_key']} | status {run['status']}")
    for line in applied:
        print(f"  Applied:  {line}")
    for task_id in resumed:
        print(f"  Resumed:  {task_id} (half-done after a crash; its decision is open now)")
    for line in not_wired:
        print(f"  Waiting:  {line}")
    if auto_paid:
        print(f"  Paid:     {started['task_id']} {auto_paid}")
    if tool_line:
        print(f"  Tool:     {tool_line}")
    if blocked_paid:
        print(f"  Next:     {blocked_paid} would buy data: run it without --until-wait "
              f"(python orchestrator.py run {month_of(run)})")
    if started and decision:
        allowed = " | ".join(sorted(ALLOWED_ANSWERS[decision["kind"]]))
        print(f"  Started:  {started['task_id']} ({started['agent']} / {started['output_type']}) "
              f"-> waiting for a person, decision #{decision['id']} ({decision['kind']})")
        print(f"            {human_question(started)['text']}")
        print(f'  Next:     do the task, then: python orchestrator.py answer {decision["id"]} <{allowed}> "note"')
    elif run["status"] == "running" and not tool_line and not blocked_paid:
        if list_open_decisions(run["id"]):
            print("  Next:     answer the open decision(s): python orchestrator.py decisions")
        elif not not_wired:
            print("  Next:     nothing to start now")
    if run["status"] == "stopped":
        print(f"  {run['stop_reason']}")
    if run["status"] == "done":
        print("  RUN DONE: every task is done.")
    return {"run_status": run["status"], "applied": applied, "resumed": resumed,
            "started": started["task_id"] if started else None, "not_wired": not_wired, "tool": tool_line,
            "tool_kind": tool_kind, "human_started": bool(decision), "blocked_paid": blocked_paid,
            "auto_paid": auto_paid}


# --until-wait STARTS a new task of these agents (they buy data) only inside the approved month budget.
PAID_DATA_AGENTS = {"QuickICP"}


def paid_within_budget(run: dict, task: dict) -> str | None:
    """
    Phase B: the month plan's lead budget is approved once; buys inside it need no person. A paid task may start
    in --until-wait when the plan is approved (plan_approval 'yes' + the brain_targets lead budget) and every
    contacts task's people (done / stopped = got, the rest = target, as runner_kit.budget_over counts) stay
    within it. A contacts task over it starts too: its runner opens budget_over before buying. None = stop.
    """
    targets = (run.get("plan") or {}).get("targets") or {}
    budget = targets.get("lead_budget")
    if not budget or targets.get("source") != "approved" or not approval_of(run["id"]):
        return None
    total = sum((t.get("achieved_number") or 0) if t["status"] in ("done", "stopped") else (t.get("target_number") or 0)
                for t in get_tasks(run["id"]) if t["output_type"] == "contacts")
    if total <= budget:
        return f"auto (within approved budget): {total} of {budget} people"
    if task["output_type"] == "contacts":
        return f"started over the approved budget ({total} of {budget} people): it asks budget_over before buying"
    return None
UNTIL_WAIT_MAX_STEPS = 20


def until_wait_stop(summary: dict) -> str | None:
    """Code decides when --until-wait stops (None = keep going)."""
    if summary["run_status"] in ("done", "stopped"):
        return f"run is {summary['run_status']}"
    if summary["blocked_paid"]:
        return f"next would buy data ({summary['blocked_paid']}): run it without --until-wait"
    if summary["human_started"]:
        return f"{summary['started']} needs a person (decision opened)"
    if summary["tool_kind"] == "failed":
        return None                      # its question is open; the tasks that do not depend on it go on
    if summary["tool_kind"] == "waiting":
        return "a tool task needs a human decision"
    if summary["tool_kind"] == "running":
        return "a tool is still running (run again later)"
    if not (summary["applied"] or summary["resumed"] or summary["started"] or summary["tool"]):
        return "nothing left to do now (open decisions or no ready task)"
    return None


def cmd_run_until_wait(customer: str, month: str, max_steps: int = UNTIL_WAIT_MAX_STEPS) -> dict:
    """
    --until-wait: the normal one-step run, again and again under ONE lock, until a task needs a human,
    a tool is still running, nothing is left, the next task would buy data, or max_steps.
    """
    run = find_run(customer, month)
    if run["status"] != "running":
        print(f"Run {run['run_key']} is '{run['status']}', nothing to do.")
        return {"steps": 0, "stopped_because": f"run is {run['status']}"}
    holder = lock_holder()
    if not take_lock_after_monitor(run["id"], holder):
        # exit 0 + this line: the worker (run_for TOOL_STILL_RUNNING) looks again in a minute, no failed step
        print(f"\nSTOPPED after 0 step(s): {MONITOR_BUSY}")
        return {"steps": 0, "stopped_because": MONITOR_BUSY}
    try:
        for step in range(1, max_steps + 1):
            renew_run_lock(run["id"], holder)
            print(f"\n--- step {step} ---")
            summary = run_step(get_run(run["run_key"]), holder, stop_before_new_paid=True)
            reason = until_wait_stop(summary)
            if reason:
                print(f"\nSTOPPED after {step} step(s): {reason}")
                return {"steps": step, "stopped_because": reason, "last": summary}
        print(f"\nSTOPPED after {max_steps} steps (safety cap). Run again to continue.")
        return {"steps": max_steps, "stopped_because": "safety cap"}
    finally:
        release_run_lock(run["id"], holder)


def cmd_dry(customer: str, month: str, task_id: str | None = None) -> RunnerResult | None:
    """
    --dry: what a tool task WOULD do. Nothing is recorded, nothing is bought, no lock. It may use LLM
    calls (and, for QuickICP accounts, Prospeo lookups + data/quickicp_payload.json, old one archived).
    task_id given (e.g. T7): that wired tool task, even if its human gates are still open.
    No task_id: the tool task to continue, else the first ready one.
    """
    run = find_run(customer, month)
    if task_id:
        task = next((t for t in get_tasks(run["id"]) if t["task_id"] == task_id), None)
        if not task or route(task)[0] != "tool" or route(task)[1] not in WIRED_RUNNERS:
            raise ToolError(f"STOPPED: {task_id} is not a wired tool task in run {run['run_key']}.")
        if task["status"] == "done":
            raise ToolError(f"STOPPED: {task_id} is already done; nothing to dry-run.")
    else:
        task = tool_task_to_resume(run) or next(
            (t for t in ready_tasks(run["id"]) if route(t)[0] == "tool" and route(t)[1] in WIRED_RUNNERS), None)
    if not task:
        print(f"Run {run['run_key']}: no wired tool task is ready (dry run has nothing to check).")
        return None
    result = invoke_runner(run, task, None, dry=True)
    print(f"\nDRY RUN {run['run_key']} {task['task_id']} ({task['agent']} / {task['output_type']}) - nothing recorded, nothing bought")
    if result.note:
        print(f"  {result.note}")
    for line in result.output.get("lines", []):
        print(f"  {line}")
    return result


def cmd_review(customer: str, month: str, ask=None) -> dict:
    """
    review <YYYY-MM>: the brain reviews the run's done tool tasks against the plan (brain_review.py).
    Code computes every number; 1 LLM call writes the explanation + max 3 suggested actions (each an
    open decision: accept / reject). Under the run lock. Nothing runs automatically.
    """
    from brain_review import print_review, review_run
    from quickicp import ask_llm
    run = find_run(customer, month)
    holder = lock_holder()
    take_run_lock(run["id"], holder)
    try:
        result = review_run(run, ask or ask_llm)
    finally:
        release_run_lock(run["id"], holder)
    print_review(result)
    return result


def cmd_unlock(customer: str, month: str) -> None:
    """Free the run lock after a crash. Asks the human to type the run key."""
    run = find_run(customer, month)
    if not run.get("locked_by"):
        print(f"Run {run['run_key']} is not locked.")
        return
    print(f"Run {run['run_key']} is locked by {run['locked_by']} until {run['locked_until']}.")
    print("Only unlock if no other 'run' is still working (e.g. it crashed).")
    if input(f"Type the run key to unlock ({run['run_key']}): ").strip() != run["run_key"]:
        print("Not unlocked.")
        return
    force_unlock(run["id"])
    print("Unlocked.")
