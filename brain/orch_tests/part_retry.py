"""
Orchestrator selftest part: same-week retries of unanswered AI calls (call_retry.py, 2026-12-26).
A first call -> the monitor's reach -> R1 added on the next working day -> the calls runner calls ONLY the people
not reached, in the evening window, with the same approved script (the brain answers call_start itself).
Fake tools only: no network, no LLM, nothing paid. SQLite (the selftest's throwaway file).
"""

import os
from datetime import datetime, timezone

from orchestrator import *  # noqa: F401,F403
from orch_tests.common import *  # noqa: F401,F403


def selftest_call_retry() -> bool:
    import call_retry
    from runner_calls import FakeCallTools
    from state_store import finish_step, get_steps, start_step, update_run
    customer = "selftest-" + datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-%f")
    print(f"\nOrchestrator CALL RETRY selftest: customer '{customer}'")
    saved, env = WIRED_RUNNERS["calls"], os.environ.get("CALL_RETRIES")
    ok = False
    try:
        rows = [{"id": 71 + i, "customer": customer, "full_name": f"P{i}", "phone_number": f"+91981110000{i}",
                 "email": f"p{i}@prospect.test", "company": {"company_name": f"C{i}"}} for i in range(3)]
        tools = FakeCallTools(rows, test_numbers=("+919000000001", "+919000000002", "+919000000003"))
        WIRED_RUNNERS["calls"] = (saved[0], lambda ctx: tools)
        month = "2029-06"
        run = outreach_fixture(customer, month, "Quickhowl", "calls", [r["id"] for r in rows])
        update_run(run["id"], test_mode=False)        # the retry only follows real runs (the fake still dials test numbers)
        cmd_run(customer, month)
        start = [d for d in get_decisions(run["id"]) if d["kind"] == "call_start" and d["status"] == "open"]
        expect("R0 the first call asks a person before dialling", len(start) == 1)
        cmd_answer(customer, start[0]["id"], "yes", "go")
        cmd_run(customer, month)
        task = lambda tid: next((t for t in get_tasks(run["id"]) if t["task_id"] == tid), None)
        t2 = task("T2")
        expect("R0 the first call is done", t2["status"] == "done" and t2["result"]["people_ids"] == [71, 72, 73])
        update_task(t2["id"], result={**t2["result"], "tracking": True, "test_mode": False})
        expect("R0 the run closed itself after its last task (a month's last batch)", get_run(run["run_key"])["status"] == "done")
        row, _ = start_step(t2["id"], "monitor", "monitor:ref:1", "quickhowl", False, {})
        finish_step(row["id"], "done", output={"tool_finished": True, "last_call_day": "2029-06-04",
                                               "reach": {"9811100000": "reached", "9811100001": "no_answer",
                                                         "9811100002": "failed"}})
        points = lambda c, ids: {r["id"]: {"phone": r["phone_number"]} for r in rows if r["id"] in ids}
        os.environ["CALL_RETRIES"] = "off"
        expect("R1 switched off: nothing", "off" in call_retry.retry_tick(customer, "selftest", points=points))
        os.environ["CALL_RETRIES"] = "on"
        monday_evening = datetime(2029, 6, 4, 19, 30, tzinfo=call_retry.IST)    # Monday: the first call's own day
        call_retry.retry_tick(customer, "selftest", now=monday_evening, points=points)
        expect("R1 not on the first call's own day", task("T2-R1") is None)
        line = call_retry.retry_tick(customer, "selftest", now=datetime(2029, 6, 5, 9, 0, tzinfo=call_retry.IST),
                                     points=points)
        r1 = task("T2-R1")
        expect("R1 Tuesday: added for the 2 not reached (no answer + our failure), evening, same batch; run open again",
               get_run(run["run_key"])["status"] == "running" and "opened again" in line and r1 is not None and r1["work_order"]["retry"]["people_ids"] == [72, 73]
               and r1["work_order"]["retry"]["window"] == "evening" and r1["depends_on"] == ["T1"]
               and "2 called again" in line)
        expect("R1 the first call records what was decided, once",
               task("T2")["result"]["retry"]["next"] == "T2-R1"
               and "nothing due" in call_retry.retry_tick(customer, "selftest", now=datetime(
                   2029, 6, 5, 9, 15, tzinfo=call_retry.IST), points=points))
        cmd_run(customer, month)
        r1 = task("T2-R1")
        request = next(s for s in get_steps(r1["id"]) if s["step"] == "request")["output"]
        brain_yes = [d for d in get_decisions(run["id"]) if d["kind"] == "call_start" and d["task_row_id"] == r1["id"]]
        expect("R1 launched without a person: the brain answered call_start (same approved script)",
               r1["status"] == "done" and brain_yes and brain_yes[-1]["decided_by"] == "brain")
        expect("R1 calls only those 2, 16:00-19:00, campaign named as a retry",
               r1["result"]["people_ids"] == [72, 73] and len(request["contacts"]) == 2
               and request["schedule"]["calling_window_start"] == "16:00"
               and "retry 1 (evening)" in request["campaign"]["name"] and r1["result"]["retry_round"] == 1)
        ok = True
    except AssertionError as error:
        print(f"  FAIL  {error}")
    finally:
        WIRED_RUNNERS["calls"] = saved
        if env is None:
            os.environ.pop("CALL_RETRIES", None)
        else:
            os.environ["CALL_RETRIES"] = env
        total, left = sweep_selftest_runs(customer)
        print(f"  {'FAIL' if left else 'PASS'}  cleanup: {total} test rows deleted, {'SOME' if left else 'none'} left")
        ok = ok and not left
    print("ORCHESTRATOR SELFTEST (call retry) OK" if ok else "ORCHESTRATOR SELFTEST (call retry) FAILED")
    return ok
