"""
call_retry.py  -  same-week retries of unanswered AI calls (behind the brain env CALL_RETRIES; default off).

The calling tool never re-dials: a call nobody picked up is final there. So the brain does it, per calls task:

    first call     the normal W{n}-C{k}-CALL-A|B task
    retry 1  (R1)  the next working day (Mon-Sat), 16:00-19:00 India time: only the people not reached
    retry 2  (R2)  the next working day after R1 finished, 09:00-12:00: only the people still not reached
    then           at most 3 counted calls per person (MAX_TRIES); after that the normal 90-day pause

    Counted try    no answer, busy, voicemail (campaign_monitor.expect.call_state 'no_answer')
    Not counted    'failed' = our side (line / system, before anyone answered): retried, at most MAX_FAILS times
    Never again    reached (answered, callback asked, interested ...), blocked (do-not-call, wrong number, cancelled)
    Before each retry the calls runner drops anyone the CRM now works, do-not-contact, or reached on another batch.

How: campaign_monitor saves on the task's monitor step, once the tool has called everyone, `tool_finished`, `reach`
({last 10 digits: state}) and `last_call_day`. retry_tick (jobs_tick.py, every 15 min) reads that, and on the retry's
day, before its window closes, adds the retry task under the run lock: the SAME batch (depends_on), the SAME approved
script (work order content_from = the task it retries, so the brain answers call_start itself), only those people
(work order `retry`). The task it retries gets `result.retry` = what was decided (next task, who, who gave up), once.
Nothing is called here: the calls runner launches the retry like any calls task.

`python call_retry.py selftest` (pure, no DB, no network).
"""

import datetime
import os

MAX_TRIES = 3                    # counted calls per person (the first call included)
MAX_FAILS = 2                    # our-side failures retried per person
MAX_ROUNDS = 4                   # retry tasks per first call at most (R1..R4: failures may need more rounds)
LATE_DAYS = 3                    # a retry day further back than this is not made (older batches when switched on)
WINDOWS = {"evening": ("16:00", "19:00"), "morning": ("09:00", "12:00")}
CALLING_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat"]
IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
CALLS = ("Quickhowl", "calls")
ACTIVE = ("running", "waiting_human")
SETTLED_STOP = "STOPPED: no task can move"     # orch/run.py settle_run's own words (never a person's or a month's close)


def enabled() -> bool:
    return (os.getenv("CALL_RETRIES") or "off").strip().lower() in ("on", "true", "1", "yes")


def window_of(round_no: int) -> str:
    """R1 evening, R2 morning, R3 evening, ... (a different time of day each try)."""
    return "evening" if round_no % 2 == 1 else "morning"


def schedule_of(window: str) -> dict:
    start, end = WINDOWS[window]
    return {"calling_window_start": start, "calling_window_end": end, "calling_days": CALLING_DAYS,
            "timezone": "Asia/Kolkata"}


def next_working_day(day: datetime.date) -> datetime.date:
    day += datetime.timedelta(days=1)
    while day.weekday() == 6:                       # Sunday: no calls
        day += datetime.timedelta(days=1)
    return day


def last10(phone) -> str:
    digits = "".join(ch for ch in str(phone or "") if ch.isdigit())
    return digits[-10:] if len(digits) >= 10 else ""


def latest_reach(steps: list[dict]) -> dict | None:
    """The newest done monitor output that says the tool called everyone (with reach), else None."""
    for step in sorted(steps, key=lambda s: s["id"], reverse=True):
        output = step.get("output") or {}
        if step.get("step") == "monitor" and step.get("status") == "done" and output.get("tool_finished") \
                and isinstance(output.get("reach"), dict):
            return output
    return None


def due(last_day: str | None, round_no: int, now: datetime.datetime) -> tuple[bool, str]:
    """(may the retry be added now?, the day it is for). Its day = the next working day after the last call.
    The day is 'late' (a string starting "late") when it is more than LATE_DAYS back: decided, never called."""
    local = now.astimezone(IST)
    try:
        day = next_working_day(datetime.date.fromisoformat(last_day)) if last_day else local.date()
    except ValueError:
        day = local.date()
    closes = datetime.time(*(int(x) for x in WINDOWS[window_of(round_no)][1].split(":")))
    if (local.date() - day).days > LATE_DAYS:
        return True, "late " + day.isoformat()
    ok = local.date() >= day and local.weekday() != 6 and local.time() < closes
    return ok, day.isoformat()


def decide(task: dict, reach: dict, phones: dict) -> dict:
    """Pure: who of this calls task gets called again. -> {again, gave_up, reached, tries, fails}."""
    old = (task.get("work_order") or {}).get("retry") or {}
    tries, fails = dict(old.get("tries") or {}), dict(old.get("fails") or {})
    again, gave_up, reached = [], [], 0
    for pid in (task.get("result") or {}).get("people_ids") or []:
        key, state = str(pid), reach.get(last10(phones.get(int(pid))))
        if state == "no_answer":
            tries[key] = tries.get(key, 0) + 1
            (gave_up if tries[key] >= MAX_TRIES else again).append(int(pid))
        elif state == "failed":
            fails[key] = fails.get(key, 0) + 1
            if fails[key] <= MAX_FAILS:
                again.append(int(pid))
        elif state == "reached":
            reached += 1
    return {"again": again, "gave_up": gave_up, "reached": reached, "tries": tries, "fails": fails}


def retry_may_open(run: dict) -> bool:
    """An active run, or one that only closed itself because every task was done (or nothing could move): a month's last
    batch is done at launch, so its run closes before the retry's day. Closed by a person or a new month: never."""
    status = run.get("status")
    return status in ACTIVE or status == "done" or (
        status == "stopped" and str(run.get("stop_reason") or "").startswith(SETTLED_STOP))


def candidates(run: dict, tasks: list[dict]) -> list[dict]:
    """Done, tracked (real, not test) calls tasks of a run retries may use that have not been decided yet."""
    if not retry_may_open(run) or run.get("test_mode"):
        return []
    return [t for t in tasks if (t.get("agent"), t.get("output_type")) == CALLS and t.get("status") == "done"
            and (t.get("result") or {}).get("tracking") and not (t.get("result") or {}).get("test_mode")
            and (t.get("result") or {}).get("people_ids") and "retry" not in (t.get("result") or {})
            and int(((t.get("work_order") or {}).get("retry") or {}).get("round") or 0) < MAX_ROUNDS]


def plan(run: dict, tasks: list[dict], steps_of, phones_of, now: datetime.datetime) -> list[dict]:
    """
    Pure (reads injected): one entry per calls task decided now -> {task, decision, add (work order | None), line}.
    A task whose tool has not finished, or whose retry day / window has not come, is left for a later tick.
    """
    out, ids = [], {t["task_id"] for t in tasks}
    for task in candidates(run, tasks):
        check = latest_reach(steps_of(task["id"]))
        if not check:
            continue
        wo = task.get("work_order") or {}
        old = wo.get("retry") or {}
        round_no = int(old.get("round") or 0) + 1
        ok, day = due(check.get("last_call_day"), round_no, now)
        if not ok:
            continue
        decision = decide(task, check["reach"], phones_of(task))
        root = old.get("root") or task["task_id"]
        child = f"{root}-R{round_no}"
        add, late = None, day.startswith("late")
        if late:
            decision = {**decision, "gave_up": [], "too_late": True}
        if decision["again"] and child not in ids and not late:
            window = window_of(round_no)
            add = {k: v for k, v in wo.items() if k not in ("split", "manager", "retry", "content_from", "waiting")}
            add.update(task_id=child, work_order_id=f"WO-{child}", target="retry: the people not reached",
                       depends_on=list(task.get("depends_on") or []), content_from=task["id"],
                       retry={"root": root, "of": task["task_id"], "round": round_no, "window": window, "day": day,
                              "people_ids": decision["again"], "tries": decision["tries"], "fails": decision["fails"],
                              "max_tries": MAX_TRIES})
        line = (f"{task['task_id']}: {decision['reached']} reached, "
                + (f"too late for a same-week retry ({day[5:]})" if late else
                   f"{len(decision['again'])} called again in {child} ({day} {window})" if add else "nobody to call again")
                + (f", {len(decision['gave_up'])} not reached after {MAX_TRIES} calls" if decision["gave_up"] else ""))
        out.append({"task": task, "decision": decision, "add": add, "line": line})
    return out


def retry_tick(customer: str, holder: str, now: datetime.datetime | None = None, points=None) -> str:
    """Every active run of the customer: add the retries that are due, under each run's lock. One line for the cron log.
    points: {person id: {phone}} reader (a selftest replaces supabase_store.people_contact_points)."""
    if not enabled():
        return "call retries: CALL_RETRIES off"
    from quickicp import ToolError
    from state_store import (add_tasks, get_runs, get_steps, get_tasks, release_run_lock, take_run_lock, update_run,
                             update_task)
    if points is None:
        from supabase_store import people_contact_points as points
    people_contact_points = points
    now = now or datetime.datetime.now(datetime.timezone.utc)
    phones_of = lambda task: {pid: p.get("phone") for pid, p in people_contact_points(
        customer, [int(x) for x in task["result"]["people_ids"]]).items()}
    lines = []
    for run in get_runs(customer):
        if not plan(run, get_tasks(run["id"]), get_steps, lambda t: {}, now):
            continue                        # first look without phones: nothing finished and due -> no lock, no read
        try:
            take_run_lock(run["id"], holder)
        except ToolError as error:
            lines.append(f"{run['run_key']} busy, next tick ({error})")
            continue
        try:
            for entry in plan(run, get_tasks(run["id"]), get_steps, phones_of, now):   # again, under the lock
                if entry["add"]:
                    add_tasks(run["id"], [entry["add"]])
                    if run.get("status") not in ACTIVE:      # closed itself: open again so the worker runs the retry
                        update_run(run["id"], status="running", stop_reason=None)
                        lines.append(f"{run['run_key']}: opened again for {entry['add']['task_id']}")
                fresh = next(t for t in get_tasks(run["id"]) if t["id"] == entry["task"]["id"])
                d = entry["decision"]
                update_task(fresh["id"], result={**(fresh.get("result") or {}), "retry": {
                    "next": (entry["add"] or {}).get("task_id"), "again": d["again"], "gave_up": d["gave_up"],
                    "reached": d["reached"], "too_late": bool(d.get("too_late")), "decided_at": now.isoformat()}})
                lines.append(f"{run['run_key']}: {entry['line']}")
        finally:
            release_run_lock(run["id"], holder)
    return "call retries: " + ("; ".join(lines) or "nothing due")


# ================= SELFTEST (pure: no DB, no network) =================

def selftest() -> bool:
    ok = True

    def expect(name, cond):
        nonlocal ok
        ok = ok and bool(cond)
        print(("PASS " if cond else "FAIL ") + name)

    # Saturday 26 Dec 2026 -> Monday 28 Dec; Monday -> Tuesday
    expect("next working day skips Sunday", next_working_day(datetime.date(2026, 12, 26)) == datetime.date(2026, 12, 28))
    expect("windows alternate", [window_of(n) for n in (1, 2, 3)] == ["evening", "morning", "evening"])
    at = lambda d, h, m=0: datetime.datetime(2026, 12, d, h, m, tzinfo=IST)
    expect("not on the same day", not due("2026-12-21", 1, at(21, 10))[0])
    expect("next day before 19:00 (evening)", due("2026-12-21", 1, at(22, 0, 15)) == (True, "2026-12-22"))
    expect("next day after the evening window: wait", not due("2026-12-21", 1, at(22, 19, 5))[0])
    expect("morning retry closes at 12:00", not due("2026-12-22", 2, at(23, 12, 1))[0] and due("2026-12-22", 2, at(23, 8))[0])
    expect("never on Sunday", not due("2026-12-25", 1, at(27, 10))[0] and due("2026-12-25", 1, at(26, 10))[0])

    phones = {1: "+91 98111 00001", 2: "9811100002", 3: "09811100003", 4: "+919811100004", 5: "+919811100005", 6: None}
    reach = {"9811100001": "reached", "9811100002": "no_answer", "9811100003": "failed", "9811100004": "blocked",
             "9811100005": "no_answer"}
    first = {"id": 10, "task_id": "W3-C1-CALL-A", "agent": "Quickhowl", "output_type": "calls", "status": "done",
             "depends_on": ["W3-C1-CON"], "result": {"tracking": True, "people_ids": [1, 2, 3, 4, 5, 6]},
             "work_order": {"task_id": "W3-C1-CALL-A", "week_start": "2026-12-21", "split": [0, 2], "variant": "A",
                            "campaign": {"id": "C1"}, "manager": {"state": {}}}}
    d = decide(first, reach, phones)
    expect("first call: no answer + failed are called again", d["again"] == [2, 3, 5] and d["reached"] == 1)
    expect("first call: tries counted, failure not", d["tries"] == {"2": 1, "5": 1} and d["fails"] == {"3": 1})
    r2 = {**first, "work_order": {"retry": {"round": 2, "tries": {"2": 2, "5": 1}, "fails": {"3": 2}}}}
    d2 = decide(r2, {**reach, "9811100003": "failed"}, phones)
    expect("3rd unanswered call = gave up; 3rd failure = no more", d2["gave_up"] == [2] and d2["again"] == [5])

    run = {"id": 1, "run_key": "c-2026-12", "status": "running"}
    steps = {10: [{"id": 5, "step": "monitor", "status": "done",
                   "output": {"tool_finished": True, "reach": reach, "last_call_day": "2026-12-21"}}]}
    plans = plan(run, [first], lambda i: steps.get(i, []), lambda t: phones, at(22, 9))
    wo = plans[0]["add"]
    expect("R1 added the next day, same batch + script, only those people",
           wo["task_id"] == "W3-C1-CALL-A-R1" and wo["depends_on"] == ["W3-C1-CON"] and wo["content_from"] == 10
           and wo["retry"]["people_ids"] == [2, 3, 5] and wo["retry"]["window"] == "evening"
           and "split" not in wo and "manager" not in wo and wo["week_start"] == "2026-12-21")
    expect("retry target has no number (never counted as a shortfall)", not any(ch.isdigit() for ch in wo["target"]))
    expect("not before the retry day", not plan(run, [first], lambda i: steps.get(i, []), lambda t: phones, at(21, 20)))
    expect("tool not finished: nothing", not plan(run, [first], lambda i: [], lambda t: phones, at(22, 9)))
    decided = {**first, "result": {**first["result"], "retry": {"next": "W3-C1-CALL-A-R1"}}}
    expect("decided once", not plan(run, [decided], lambda i: steps.get(i, []), lambda t: phones, at(22, 9)))
    look = lambda r: plan(r, [first], lambda i: steps.get(i, []), lambda t: phones, at(22, 9))
    expect("test run, or closed by a person / a new month: nothing",
           not look({**run, "test_mode": True})
           and not look({**run, "status": "stopped", "stop_reason": "CLOSED by user: replaced by new month"})
           and not look({**run, "status": "cancelled"}))
    expect("a run that closed itself (all done / nothing could move): still retried",
           look({**run, "status": "done"})
           and look({**run, "status": "stopped", "stop_reason": "STOPPED: no task can move. Stopped: T9 (x)"}))
    r1 = {**first, "id": 11, "task_id": "W3-C1-CALL-A-R1", "work_order": wo,
          "result": {"tracking": True, "people_ids": [2, 3, 5]}}
    steps[11] = [{"id": 9, "step": "monitor", "status": "done", "output": {
        "tool_finished": True, "reach": {"9811100002": "no_answer", "9811100003": "reached", "9811100005": "no_answer"},
        "last_call_day": "2026-12-22"}}]
    p2 = plan(run, [first, r1], lambda i: steps.get(i, []), lambda t: phones, at(23, 8))
    second = [p for p in p2 if p["task"]["id"] == 11][0]["add"]
    expect("R2 = morning, named from the first call, tries carried",
           second["task_id"] == "W3-C1-CALL-A-R2" and second["retry"]["window"] == "morning"
           and second["retry"]["people_ids"] == [2, 5] and second["retry"]["tries"] == {"2": 2, "5": 2}
           and second["content_from"] == 11)
    old = plan(run, [first], lambda i: steps.get(i, []), lambda t: phones, at(28, 9))
    expect("more than 3 days late: decided, nobody called", old and old[0]["add"] is None
           and old[0]["decision"]["too_late"] and "too late" in old[0]["line"])
    expect("schedule for the calling tool", schedule_of("evening")["calling_window_start"] == "16:00"
           and "sun" not in schedule_of("morning")["calling_days"])
    print("ALL PASS" if ok else "SOME FAILED")
    return ok


if __name__ == "__main__":
    import sys
    if sys.argv[1:] == ["selftest"]:
        sys.exit(0 if selftest() else 1)
    print(__doc__)
