"""
orch/week.py
============

Weekly mode, LIVE (behind the brain env WEEKLY_MODE; off = none of this runs). weekly/planner.py makes the plan (pure
+ free reads); this file writes it, always under the run's lock or before the run has started:

    plan_at_load(run)       orch/load.py, before a weekly-mode month run is set running: W1 is added and the plan's
                            own not-started tool tasks are replaced (+ their open decisions closed, the tasks after
                            them re-pointed), so old-style and weekly tasks can never both launch. W1 cannot be planned
                            (a source unreadable, no channel can send, no work order to copy) -> STOPPED, nothing
                            started; loading again continues from there.
    week_tick(customer)     jobs_tick.py (host cron, every 15 min): this week's batch for the customer's weekly run
                            (this month's run approved in weekly mode only; other months are never touched); a planned
                            week is a no-op; a busy run is tried again at the next tick.
    weekly_open(run)        orch/run.py settle_run: a weekly run is not closed before its month's last week started.
    is_replaced(task)       settle_run: a task the W batches replaced does not count as stopped.
"""

from datetime import date

from quickicp import ToolError
from state_store import (
    add_tasks, answer_decision, now_iso, release_run_lock, take_run_lock, update_task,
)
from weekly import weekly_mode
from weekly.planner import REPLACE_REASON, Reads, mondays, plan_customer, report, run_month


def week_reads():
    """The planner's reads (a selftest replaces this)."""
    return Reads()


def week_today() -> date:
    """Today (a selftest replaces this)."""
    return date.today()


def apply_week(plan: dict) -> list[str]:
    """Write one planned week: add the W tasks, re-point, close the replaced tasks' decisions, stop them. Repeatable."""
    from orch.close import close_answer                   # here: orch.close imports orch.run, which imports this file
    run, lines = plan["run"], []
    if plan["add"]:
        add_tasks(run["id"], plan["add"])
        lines.append(f"{run['run_key']}: added {', '.join(wo['task_id'] for wo in plan['add'])}")
    replace = plan.get("replace") or {"tasks": [], "decisions": [], "repoint": []}
    answers = {d["id"]: close_answer(d["kind"]) for d in replace["decisions"]}   # every kind checked before writing
    for task, _, new in replace["repoint"]:
        update_task(task["id"], depends_on=new)
    for d in replace["decisions"]:
        answer_decision(d["id"], answers[d["id"]], decided_by="brain", reason=REPLACE_REASON)
    for task in replace["tasks"]:
        update_task(task["id"], status="stopped", waiting_for=None, last_error=REPLACE_REASON, finished_at=now_iso())
    if replace["tasks"]:
        lines.append(f"{run['run_key']}: {REPLACE_REASON}: {', '.join(t['task_id'] for t in replace['tasks'])}"
                     + "".join(f"; {t['task_id']} now after {','.join(new) or '-'}" for t, _, new in replace["repoint"]))
    return lines


def plan_at_load(run: dict) -> list[str]:
    """W1 for a weekly-mode month run that is still 'planning' (orch/load.py). Not weekly -> [] (today's behaviour)."""
    if not weekly_mode() or not (run.get("plan") or {}).get("targets"):
        return []
    plan = plan_customer(run["customer"], week_reads(), week_today(), live=True, run=run)
    planned = plan["add"] or any("already planned" in note for note in plan["notes"])
    if not planned:
        raise ToolError(f"STOPPED: weekly mode: the first week of {run['run_key']} cannot be planned, so nothing was "
                        f"started: {'; '.join(plan['notes'])}. Fix that, then load again.")
    return apply_week(plan)


def week_tick(customer: str, holder: str, day: date | None = None) -> str:
    """This week's batch for the customer's weekly run, under its lock. One line for the cron log."""
    if not weekly_mode():
        return "weekly: WEEKLY_MODE off"
    day = day or week_today()
    plan = plan_customer(customer, week_reads(), day, live=True)
    if not plan or not plan.get("targets") and not (plan.get("replace") or {}).get("tasks"):
        return "weekly: " + ("no active run" if not plan else "; ".join(plan["notes"]) or "nothing to do")
    run = plan["run"]
    try:
        take_run_lock(run["id"], holder)
    except ToolError as error:
        return f"weekly: {run['run_key']} busy, next tick ({error})"
    try:
        plan = plan_customer(customer, week_reads(), day, live=True)     # again under the lock: the run may have moved
        lines = apply_week(plan)
    finally:
        release_run_lock(run["id"], holder)
    return "weekly: " + ("; ".join(lines) or "; ".join(plan["notes"]) or "nothing to do") + "\n" + report(plan)


def weekly_open(run: dict, day: date | None = None) -> bool:
    """A weekly run whose month's last week has not started yet: settle_run leaves it running."""
    if not weekly_mode() or not (run.get("plan") or {}).get("targets"):
        return False
    month = run_month(run)
    try:
        last = mondays(date.fromisoformat(month + "-01"))[-1]
    except ValueError:
        return False
    return (day or week_today()) < last


def is_replaced(task: dict) -> bool:
    return task["status"] == "stopped" and (task.get("last_error") or "") == REPLACE_REASON
