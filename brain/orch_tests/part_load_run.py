"""
orch_tests/part_load_run.py
===========================

Parts 'load' and 'run' (human tasks).
Moved unchanged from orchestrator_selftest.py (2026-10-16). Run through: python orchestrator.py selftest.
"""

from datetime import datetime, timezone
from orchestrator import *
from orch_tests.common import expect, fake_work_orders, raises, run_work_orders, sweep_selftest_runs



def fake_review_llm():
    """The Monday review's LLM in selftests: a fixed answer (never a real call)."""
    return lambda schema, prompt, name: schema(cause="fake cause from the stage numbers", next_step="fake next step")

def selftest_load() -> bool:
    """Exercise load / status / next / answer on a selftest-* customer; delete every row at the end."""
    customer = "selftest-" + datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-%f")
    month = "2026-10"
    print(f"Orchestrator selftest: customer '{customer}'")
    orders = fake_work_orders()
    run, ok = None, False
    try:
        # Pure code checks (nothing written)
        expect("month format checked", raises(lambda: check_month("2026-13")) and raises(lambda: check_month("Oct")))
        expect("good plan has no errors", plan_errors(orders) == [])
        bad_dep = [dict(o) for o in orders]
        bad_dep[3] = {**bad_dep[3], "depends_on": ["T9"]}
        expect("unknown dependency refused", any("T9" in e for e in plan_errors(bad_dep)))
        loop = [dict(o) for o in orders]
        loop[0] = {**loop[0], "depends_on": ["T4"]}
        expect("dependency loop refused", any("loop" in e for e in plan_errors(loop)))
        dup = orders + [dict(orders[0])]
        expect("duplicate task id refused", any("more than once" in e for e in plan_errors(dup)))
        proof = {"approved_at": "2026-10-09T08:00:00+00:00", "approved_by": "Test Person", "answer": "override",
                 "overridden": True, "override_reason": "selftest", "work_orders_count": len(orders),
                 "validation_errors_at_approval": ["T4 test rule"], "work_orders_sha256": "x" * 64,
                 "month_plan_sha256": "y" * 64}
        expect("load with a broken plan writes nothing",
               raises(lambda: load_run(customer, month, loop, {}, {}, True, proof))
               and get_run(run_key_for(customer, month)) is None)
        expect("load WITHOUT approval proof refused, writes nothing",
               raises(lambda: load_run(customer, month, orders, {}, {}, True, None, "STOPPED: no approval proof (test)"))
               and get_run(run_key_for(customer, month)) is None)
        expect("proof for a different number of work orders refused, writes nothing",
               raises(lambda: load_run(customer, month, orders, {}, {}, True, {**proof, "work_orders_count": 9}))
               and get_run(run_key_for(customer, month)) is None)

        # Plan + revenue analysis
        revenue = {"revenue_goal": "not stated", "expected_orders_low": 4.0}
        full_plan = plan_for_run({"month": "Month 1"}, revenue)
        expect("plan_for_run adds 'revenue_analysis'", full_plan == {"month": "Month 1", "revenue_analysis": revenue})
        expect("plan_for_run refuses to overwrite an existing key",
               raises(lambda: plan_for_run({"month": "Month 1", "revenue_analysis": {}}, revenue)))
        expect("new run without plan (revenue analysis missing) refused, writes nothing",
               raises(lambda: load_run(customer, month, orders, None, {}, True, proof, None,
                                       "STOPPED: data/revenue_analysis.json is missing (test)"))
               and get_run(run_key_for(customer, month)) is None)

        # Load
        run, created = load_run(customer, month, orders, full_plan, {"customer_name": "Selftest"}, True, proof)
        tasks = get_tasks(run["id"])
        approvals = [d for d in get_decisions(run["id"]) if d["kind"] == "plan_approval"]
        expect("load creates run, 4 pending tasks, 1 approval, status running",
               created and len(tasks) == 4 and all(t["status"] == "pending" for t in tasks)
               and len(approvals) == 1 and run["status"] == "running")
        expect("run plan holds the month plan AND the revenue analysis",
               run["plan"]["month"] == "Month 1" and run["plan"]["revenue_analysis"] == revenue)
        expect("approval decision stores the full proof", approvals[0]["question"]["proof"] == proof)
        expect("status shows the override honestly",
               approval_line(approval_of(run["id"])).startswith("Plan approval: yes with OVERRIDE by Test Person")
               and "reason: selftest" in approval_line(approval_of(run["id"])))
        expect("a decision without proof shows 'no proof'",
               approval_line({"question": {"text": "Approve the month plan?"}})
               == "Plan approval: yes, approved BEFORE approval proof existed (no proof)")
        again, created = load_run(customer, month, orders, None, {}, True, None, "STOPPED: no approval proof (test)",
                                  "STOPPED: data/revenue_analysis.json is missing (test)")
        expect("load again needs no proof or revenue file: same run, plan kept, nothing added",
               not created and again["id"] == run["id"] and len(get_tasks(run["id"])) == 4
               and again["plan"]["revenue_analysis"] == revenue
               and len([d for d in get_decisions(run["id"]) if d["kind"] == "plan_approval"]) == 1)
        changed = [dict(o) for o in orders]
        changed[0] = {**changed[0], "target": "80 accounts"}
        expect("changed plan refused, tasks untouched",
               raises(lambda: load_run(customer, month, changed, {}, {}, True, proof))
               and get_tasks(run["id"])[0]["work_order"]["target"] == "40 accounts")

        # Ready / next
        expect("ready = T2 (week 1) then T1 (week 2); T3 waits",
               [t["task_id"] for t in ready_tasks(run["id"])] == ["T2", "T1"])
        for t in get_tasks(run["id"]):
            if t["task_id"] in ("T1", "T2"):
                update_task(t["id"], status="done")
        expect("after T1+T2 done, next is T3", [t["task_id"] for t in ready_tasks(run["id"])] == ["T3"])

        # Answer
        t3 = [t for t in get_tasks(run["id"]) if t["task_id"] == "T3"][0]
        update_task(t3["id"], status="waiting_human", waiting_for="goal_check")
        question = open_decision(run["id"], "goal_check", {"text": "8 of 10 passed. Continue?"}, t3["id"])
        expect("wrong answer refused", raises(lambda: cmd_answer(customer, question["id"], "yes", None)))
        expect("another customer's decision refused",
               raises(lambda: cmd_answer("anvixa-ai-product", question["id"], "continue", None)))
        cmd_answer(customer, question["id"], "continue", "selftest")
        expect("second answer refused", raises(lambda: cmd_answer(customer, question["id"], "stop", None)))

        # Views do not crash
        show_status(find_run(customer, month))
        show_next(find_run(customer, None))
        ok = True
    except AssertionError as error:
        print(f"  FAIL  {error}")
    finally:
        deleted, left = sweep_selftest_runs(customer)
        print(f"  {'FAIL' if left else 'PASS'}  cleanup: {deleted} test rows deleted, {'SOME' if left else 'none'} left")
        ok = ok and not left
    print("ORCHESTRATOR SELFTEST (load) OK" if ok else "ORCHESTRATOR SELFTEST (load) FAILED")
    return ok


def selftest_run() -> bool:
    """'run' with human tasks, gate rule, stop rule, crash recovery; the email route is unwired here."""
    email_entry = WIRED_RUNNERS.pop("email")
    try:
        return selftest_run_body()
    finally:
        WIRED_RUNNERS["email"] = email_entry


def selftest_run_body() -> bool:
    """Exercise 'run' with human tasks, gate rule, stop rule and crash recovery. No tool, no LLM."""
    customer = "selftest-" + datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-%f")
    print(f"\nOrchestrator RUN selftest: customer '{customer}'")
    proof = {"approved_at": "2026-10-09T08:00:00+00:00", "approved_by": "Test Person", "answer": "yes",
             "overridden": False, "override_reason": None, "validation_errors_at_approval": [],
             "work_orders_count": 6, "work_orders_sha256": "x" * 64, "month_plan_sha256": "y" * 64,
             "revenue_analysis_sha256": "z" * 64}
    plan = {"month": "Month 1", "revenue_analysis": {}}
    runs, ok = [], False

    def task(run, task_id):
        return [t for t in get_tasks(run["id"]) if t["task_id"] == task_id][0]

    def decision_for(run, task_id):
        row = task(run, task_id)
        return [d for d in get_decisions(run["id"]) if d["task_row_id"] == row["id"] and d["kind"] in HUMAN_KINDS]

    try:
        run, _ = load_run(customer, "2026-11", run_work_orders(), plan, {}, True, proof)
        runs.append(run)

        # 1. first run: only T1 is ready -> human decision, waiting
        result = cmd_run(customer, "2026-11")
        t1 = task(run, "T1")
        expect("run 1: T1 started as a human task, waiting, 1 decision",
               result["started"] == "T1" and t1["status"] == "waiting_human" and t1["waiting_for"] == "human_task"
               and len(decision_for(run, "T1")) == 1)
        d1 = decision_for(run, "T1")[0]
        expect("normal human task offers done / skip / stop", d1["question"]["allowed_answers"] == ["done", "skip", "stop"])
        result = cmd_run(customer, "2026-11")
        expect("run 2: nothing new while T1 waits; still 1 decision, run running",
               result["started"] is None and len(decision_for(run, "T1")) == 1 and result["run_status"] == "running")

        # 2. answer needs a note; done -> applied on the next run
        expect("answer without a note refused", raises(lambda: cmd_answer(customer, d1["id"], "done", None)))
        cmd_answer(customer, d1["id"], "done", "requirements meeting held")
        result = cmd_run(customer, "2026-11")
        expect("run 3: T1 done (note kept); tool task T4 reported 'not wired', stays pending; T2 started",
               task(run, "T1")["status"] == "done" and task(run, "T1")["result"]["note"] == "requirements meeting held"
               and any("T4" in w for w in result["not_wired"]) and task(run, "T4")["status"] == "pending"
               and result["started"] == "T2")

        # 3. GATE rule: T2 (client_training, content) offers only done / stop; skip refused
        d2 = decision_for(run, "T2")[0]
        expect("gate task T2: decision kind human_gate_task, answers done / stop only",
               d2["kind"] == "human_gate_task" and d2["question"]["allowed_answers"] == ["done", "stop"])
        expect("gate task: 'skip' refused", raises(lambda: cmd_answer(customer, d2["id"], "skip", "no time")))

        # 4. crash recovery on T3: 'running' without a decision, then 'running' WITH an open decision
        t3 = task(run, "T3")
        update_task(t3["id"], status="running", started_at=now_iso())          # crash after 'running'
        result = cmd_run(customer, "2026-11")
        expect("crash after 'running' (no decision): resumed, 1 decision, waiting_human",
               "T3" in result["resumed"] and len(decision_for(run, "T3")) == 1
               and task(run, "T3")["status"] == "waiting_human")
        update_task(t3["id"], status="running", waiting_for=None)              # crash after the decision opened
        cmd_run(customer, "2026-11")
        expect("crash after decision opened: SAME decision reused (still 1), waiting_human",
               len(decision_for(run, "T3")) == 1 and task(run, "T3")["status"] == "waiting_human")

        # 5. skip on a normal task -> done with skipped = true. Crash case: answered while the task
        #    was still 'running' (crash before waiting_human): the answer must be used, not asked again.
        d3 = decision_for(run, "T3")[0]
        update_task(t3["id"], status="running", waiting_for=None)
        cmd_answer(customer, d3["id"], "skip", "review merged into T1 meeting")
        # 6. STOP rule: stop gate T2 -> only T2 stopped; T5, T6 depend on it and never start
        cmd_answer(customer, d2["id"], "stop", "client cancelled training")
        result = cmd_run(customer, "2026-11")
        expect("skip -> T3 done with result.skipped = true",
               task(run, "T3")["status"] == "done" and task(run, "T3")["result"]["skipped"] is True)
        expect("answered while 'running' after a crash: answer used, no second question",
               len(decision_for(run, "T3")) == 1 and "T3" in result["resumed"])
        expect("stop -> ONLY T2 stopped, note in last_error",
               task(run, "T2")["status"] == "stopped" and "client cancelled training" in task(run, "T2")["last_error"])
        expect("tasks after the stopped one never start; run still 'running' (T4 can still move)",
               task(run, "T5")["status"] == "pending" and task(run, "T6")["status"] == "pending"
               and result["started"] is None and result["run_status"] == "running")
        expect("blocked tasks found: T5 and T6 blocked by T2",
               blocked_tasks(get_tasks(run["id"])) == {"T5": ["T2"], "T6": ["T2"]})

        # 7. when nothing can move anymore -> run 'stopped' with a stop_reason listing the stopped task
        update_task(task(run, "T4")["id"], status="done")                      # stands in for a future tool runner
        result = cmd_run(customer, "2026-11")
        stopped_run = get_run(run["run_key"])
        expect("nothing ready / waiting / running + T2 stopped -> run 'stopped', reason lists T2, T5, T6",
               result["run_status"] == "stopped" and "T2 (" in stopped_run["stop_reason"]
               and "T5, T6" in stopped_run["stop_reason"])
        expect("a stopped run does nothing", cmd_run(customer, "2026-11")["started"] is None)

        # 8. all done -> run 'done' (second run with only human tasks)
        done_run, _ = load_run(customer, "2026-12", run_work_orders()[:1], plan, {}, True, {**proof, "work_orders_count": 1})
        runs.append(done_run)
        cmd_run(customer, "2026-12")
        cmd_answer(customer, decision_for(done_run, "T1")[0]["id"], "done", "ok")
        expect("every task done -> run 'done'", cmd_run(customer, "2026-12")["run_status"] == "done")

        # 9. no tool module was imported anywhere in this test
        expect("no runner was called for the unwired tool task", task(run, "T4")["started_at"] is None)
        ok = True
    except AssertionError as error:
        print(f"  FAIL  {error}")
    finally:
        deleted, left = sweep_selftest_runs(customer)
        print(f"  {'FAIL' if left else 'PASS'}  cleanup: {deleted} test rows deleted, {'SOME' if left else 'none'} left")
        ok = ok and not left
    print("ORCHESTRATOR SELFTEST (run) OK" if ok else "ORCHESTRATOR SELFTEST (run) FAILED")
    return ok


def selftest_replace_older() -> bool:
    """A new weekly-mode month replaces the older runs: never-launched outreach stopped + its open decision closed,
    human tasks after it skipped (chains too), launched / done / other tasks and test runs untouched."""
    import state_store as ss
    from orch.load import replace_older_runs
    customer = "selftest-new-month-" + datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S%f")
    ok = False
    try:
        def wo(task_id, agent, output, deps=()):
            return {"task_id": task_id, "agent": agent, "output_type": output, "depends_on": list(deps), "target": "5"}
        old = ss.create_run(f"{customer}-2026-11", customer, False)
        ss.add_tasks(old["id"], [wo("T1", "QuickICP", "contacts"), wo("T2", "Email Agent", "emails", ["T1"]),
                                 wo("T3", "Quickhowl", "calls", ["T1"]), wo("T4", "WhatsApp Agent", "messages", ["T1"]),
                                 wo("T5", "Human Tele Calling", "qualified_leads", ["T3"]),
                                 wo("T6", "CAM", "handover", ["T5"]), wo("T7", "CAM", "review", ["T1"])])
        ss.update_run(old["id"], status="running")
        rows = {t["task_id"]: t for t in ss.get_tasks(old["id"])}
        ss.update_task(rows["T1"]["id"], status="done")
        ss.update_task(rows["T3"]["id"], status="waiting_human", waiting_for="call_start")
        asked = ss.open_decision(old["id"], "call_start", {"text": "start?"}, rows["T3"]["id"])
        ss.update_task(rows["T4"]["id"], status="waiting_human", waiting_for="campaign_health")
        step, _ = ss.start_step(rows["T4"]["id"], "start", f"{customer}-wa:start", "whatsapp", True)
        ss.finish_step(step["id"], "done", {"ok": True})
        test_run = ss.create_run(f"{customer}-2026-10", customer, True)
        ss.add_tasks(test_run["id"], [wo("T1", "Email Agent", "emails")])
        ss.update_run(test_run["id"], status="running")
        new = ss.create_run(f"{customer}-2026-12", customer, False)
        lines = replace_older_runs(new, "selftest")
        after = {t["task_id"]: t for t in ss.get_tasks(old["id"])}
        expect("never-launched outreach stopped 'replaced by new month' (T2 pending, T3 waiting)",
               after["T2"]["status"] == after["T3"]["status"] == "stopped"
               and "replaced by new month" in after["T3"]["last_error"])
        closed = next(d for d in ss.get_decisions(old["id"]) if d["id"] == asked["id"])
        expect("its open decision is answered by the brain with the closing answer",
               closed["status"] == "answered" and closed["answer"] == "no" and closed["decided_by"] == "brain")
        expect("human tasks after it are skipped, chains too (T5 -> T6), never left blocked",
               after["T5"]["status"] == after["T6"]["status"] == "done" and after["T6"]["result"]["skipped"] is True)
        expect("launched WhatsApp (T4), done contacts (T1) and an unrelated human task (T7) are untouched",
               after["T4"]["status"] == "waiting_human" and after["T1"]["status"] == "done"
               and after["T7"]["status"] == "pending")
        expect("test runs are ignored; one line names what changed",
               ss.get_tasks(test_run["id"])[0]["status"] == "pending" and len(lines) == 1 and "T2, T3" in lines[0])
        expect("the old run's lock is released", ss.get_run(old["run_key"])["locked_by"] is None)
        ok = True
    finally:
        _, left = sweep_selftest_runs(customer)
        expect("replace-older selftest rows deleted", not left)
    return ok


def week_fakes(mailboxes: int = 2):
    """Fake sending facts for orch.week (2 mailboxes, a working calling account, no phones) + a work order maker."""
    import orch.week as week

    class FakeWeekReads(week.Reads):
        def facts(self, customer):
            return {"mailboxes": [{"age_days": 60}] * mailboxes, "phones": [], "calls": {},
                    "calls_account": {"status": "reused", "caller_line": True}}, []

        def rates(self, customer):
            return {c: {"rate": 0.005, "sent": 0, "interested": 0, "warm": 0} for c in ("call", "email", "whatsapp")}

        def reached(self, customer):
            return set()

        def dnc(self, customer):
            return []

    def wo(task_id, agent, output, deps, target):
        return {"work_order_id": f"WO-{task_id}", "task_id": task_id, "agent": agent, "output_type": output,
                "week": 1, "depends_on": deps, "target": target, "instructions": ["test"]}
    return FakeWeekReads, wo


def selftest_weekly_gates() -> bool:
    """The real Anvixa Ai Version2 plan shape (CAM inputs, training, content, CAM list + content approval): W1 inherits
    every gate of the tasks it replaces, outreach never starts before them; W2 reuses content / training and gets its
    own copy of the list approval."""
    import os
    from datetime import date
    import orch.week as week
    import state_store as ss

    FakeWeekReads, wo = week_fakes()
    orders = [wo("T1", "CAM", "coordination", [], "Obtain missing revenue inputs"),
              wo("T12", "CAM", "coordination", ["T1"], "Teams allocated and briefed"),
              wo("T2", "Content & Training", "client_training", ["T1"], "Training completed and readiness assessed"),
              wo("T3", "QuickICP", "accounts", ["T1"], "150-200 accounts"),
              wo("T4", "QuickICP", "contacts", ["T3"], "250-350 contacts"),
              wo("T5", "CAM", "coordination", ["T4"], "Client approval obtained on target data"),
              wo("T6", "Content & Training", "assets", ["T2"], "Outreach content assets ready and approved"),
              wo("T7", "CAM", "coordination", ["T5", "T6"], "Client approval on outreach content"),
              wo("T14", "Email Agent", "emails", ["T7"], "250-350 emails sent (100% of T4 contacts)"),
              wo("T15", "LinkedIn Agent", "outreach", ["T7"], "250-350 LinkedIn outreaches"),
              wo("T8", "Quickhowl", "calls", ["T7"], "250-350 AI calls (100% of T4 contacts)"),
              wo("T9", "Content & Training", "assessments", ["T2"], "Caller readiness pass rate 100%"),
              wo("T10", "Human Tele Calling", "qualified_leads", ["T8", "T9"], "Qualify 10-12 leads"),
              wo("T11", "CAM", "handover", ["T10"], "Qualified leads handed over promptly"),
              wo("T13", "CAM", "review", ["T1"], "Weekly reviews scheduled and conducted")]
    proof = {"approved_at": "2026-12-09T08:00:00+00:00", "approved_by": "Test Person", "answer": "yes",
             "overridden": False, "override_reason": None, "work_orders_count": len(orders),
             "validation_errors_at_approval": [], "work_orders_sha256": "x" * 64, "month_plan_sha256": "y" * 64}
    plan = {"month": "December 2026", "tasks": [], "suggested_target": 1, "lead_budget": 350, "revenue_analysis": {},
            "objectives": ["Generate 10-12 qualified leads/enquiries", "Reach 250-350 contacts"]}
    key = f"selftest-gates-{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S%f')}"
    saved = (week.week_reads, week.week_today, os.environ.pop("WEEKLY_MODE", None), week.week_ask)
    week.week_reads, week.week_today, week.week_ask = FakeWeekReads, (lambda: date(2026, 12, 9)), fake_review_llm
    ok = False

    def by_id():
        return {t["task_id"]: t for t in ss.get_tasks(run["id"])}

    def done(*ids):
        for t in ss.get_tasks(run["id"]):
            if t["task_id"] in ids:
                ss.update_task(t["id"], status="done", achieved_number=t["target_number"])

    def ready():
        return {t["task_id"] for t in ss.ready_tasks(run["id"])}
    try:
        run, _ = load_run(key, "2026-12", orders, plan, {}, False, proof)
        tasks = by_id()
        print("  W1 tasks (depends_on):")
        for t in sorted(tasks.values(), key=lambda t: t["id"]):
            if t["task_id"].startswith("W1"):
                print(f"    {t['task_id']:<11} {t['agent']:<12} {t['target_number']:>4} {t['output_type']:<9} "
                      f"after {', '.join(t['depends_on']) or '-'}")
        expect("objectives use the weekly numbers (1 lead, 350 people), never the LLM's 10-12",
               run["plan"]["objectives"][0].startswith("Weekly mode: 1 interested")
               and run["plan"]["objectives"][1:] == ["Generate 1 qualified lead/enquiry", "Reach 350 contacts"])
        expect("W1-ACC waits for CAM's inputs (T1), as the replaced accounts task did",
               tasks["W1-ACC"]["depends_on"] == ["T1"] and tasks["W1-CON"]["depends_on"] == ["W1-ACC", "T1"])
        expect("W1 outreach waits for its contacts AND directly the list approval (T5) + the content approval (T7)",
               all(tasks[t]["depends_on"] == ["W1-CON", "T7", "T5"] for t in ("W1-EMAIL-A", "W1-EMAIL-B", "W1-CALL-A", "W1-CALL-B")))
        expect("the list approval (T5) now approves W1-CON's list; the human calls after W1 calls + readiness (T9)",
               tasks["T5"]["depends_on"] == ["W1-CON"] and set(tasks["T10"]["depends_on"]) == {"T9", "W1-CALL-A", "W1-CALL-B"})
        expect("at load only CAM's first task can start", ready() == {"T1"})
        done("T1", "T12", "T13", "T2", "T6", "T9", "W1-ACC", "W1-CON")
        expect("contacts bought, content ready, but the list not approved: no W1 outreach can start",
               not ready() & {"W1-EMAIL-A", "W1-CALL-A"} and "T5" in ready())
        done("T5")
        expect("list approved, content approval still open: still no W1 outreach", not ready() & {"W1-EMAIL-A", "W1-CALL-A"})
        done("T7")
        expect("every gate done: W1 outreach can start", {"W1-EMAIL-A", "W1-EMAIL-B", "W1-CALL-A", "W1-CALL-B"} <= ready())
        done("W1-EMAIL-A", "W1-EMAIL-B", "W1-CALL-A", "W1-CALL-B")
        week.week_tick(key, "selftest", date(2026, 12, 14))
        tasks = by_id()
        expect("W2: no content / training gates again (T7 done is reused); no weekly list approval (W1 only)",
               tasks["W2-ACC"]["depends_on"] == ["T1"] and not any(t.startswith("W2-LIST") for t in tasks)
               and all(tasks[t]["depends_on"] == ["W2-CON", "T7", "T5"] for t in ("W2-EMAIL-A", "W2-CALL-B")))
        reviews = [d for d in ss.get_decisions(run["id"]) if d["kind"] == "weekly_review"]
        expect("W2 added -> W1's Monday review saved once as an answered weekly_review (code: first stage behind = "
               "sent; the explanation from the (fake) LLM)",
               len(reviews) == 1 and reviews[0]["status"] == "answered" and reviews[0]["decided_by"] == "brain"
               and reviews[0]["question"]["numbers"]["first_behind"] == "sent" and "fake cause" in reviews[0]["reason"])
        note = reviews[0]["question"]
        expect("the review carries the manager's note: the month (target, so far, on track), per channel W2's winner "
               "and B's change", note["numbers"]["month"]["target"] == 1 and note["numbers"]["month"]["so_far"] == 0
               and set(note["manager"]["channels"]) == {"email", "call"}
               and note["manager"]["channels"]["email"]["winner"] == "A" and note["manager"]["channels"]["call"]["next_change"])
        from orch.answer import cmd_answer
        asked = ss.open_decision(run["id"], "manager_change", {"text": "x", "reason": "forecast", "lead_budget": 350,
                                                                "allowed_answers": ["budget", "keep", "lower_target"]})
        refused = [raises(lambda: cmd_answer(key, asked["id"], "budget", "more please")),
                   raises(lambda: cmd_answer(key, asked["id"], "budget", None, 1751)),
                   raises(lambda: cmd_answer(key, asked["id"], "lower_target", None, 0))]
        cmd_answer(key, asked["id"], "budget", None, 1750)
        got = [d for d in ss.get_decisions(run["id"]) if d["id"] == asked["id"]][0]
        expect("manager_change budget: no number, over 5x the budget (350 -> 1751) or 0 -> refused (still open); 1750 "
               "-> saved in its own field, the note optional", refused == [True, True, True]
               and got["status"] == "answered" and got["question"]["answer_number"] == 1750 and got["reason"] is None)
        done("W2-ACC", "W2-CON")
        expect("W2 contacts done: W2 outreach can start (no human list check)", "W2-EMAIL-A" in ready())
        ok = True
    finally:
        week.week_reads, week.week_today, week.week_ask = saved[0], saved[1], saved[3]
        if saved[2] is not None:
            os.environ["WEEKLY_MODE"] = saved[2]
        expect("gates selftest rows deleted", not sweep_selftest_runs(key)[1])
    return ok


def selftest_weekly_anvixa_dec() -> bool:
    """The real Anvixa Ai Version2 December plan (request 9b984345, test mode): contacts BEFORE accounts, the list
    approval (T7) fed by accounts. 1 mailbox, calls working, no WhatsApp phone."""
    import os
    from datetime import date
    import orch.week as week
    import state_store as ss

    FakeWeekReads, wo = week_fakes(mailboxes=1)
    shape = [("T1", "CAM", "coordination", []), ("T2", "CAM", "coordination", ["T1"]),
             ("T3", "Content & Training", "assets", ["T2"]), ("T4", "Content & Training", "assessments", ["T2"]),
             ("T5", "QuickICP", "contacts", ["T1"]), ("T6", "QuickICP", "accounts", ["T5"]),
             ("T7", "CAM", "coordination", ["T6"]), ("T8", "Quickhowl", "calls", ["T3", "T4", "T7"]),
             ("T9", "Email Agent", "emails", ["T5", "T6", "T7"]),
             ("T10", "Human Tele Calling", "qualified_leads", ["T8"]),
             ("T11", "Human Tele Calling", "qualified_leads", ["T9", "T4", "T7"]),
             ("T12", "CAM", "handover", ["T10", "T11"]), ("T13", "Sales Engineer", "opportunities", ["T12"]),
             ("T14", "LinkedIn Agent", "outreach", ["T2"]), ("T15", "WhatsApp Agent", "messages", ["T7"]),
             ("T16", "CAM", "coordination", ["T1"]), ("T17", "CAM", "review", ["T1"])]
    targets = {"contacts": "200 contacts", "accounts": "100 accounts", "calls": "200 calls", "emails": "200 emails",
               "messages": "200 messages", "qualified_leads": "10-12 leads"}
    orders = [wo(t, a, o, d, targets.get(o, "no numeric target")) for t, a, o, d in shape]
    proof = {"approved_at": "2026-12-09T08:00:00+00:00", "approved_by": "Test Person", "answer": "yes",
             "overridden": False, "override_reason": None, "work_orders_count": len(orders),
             "validation_errors_at_approval": [], "work_orders_sha256": "x" * 64, "month_plan_sha256": "y" * 64}
    plan = {"month": "December 2026", "tasks": [], "suggested_target": 1, "lead_budget": 200, "revenue_analysis": {},
            "objectives": ["Generate 10-12 qualified leads/enquiries"]}
    key = f"selftest-anvixa-dec-{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S%f')}"
    saved = (week.week_reads, week.week_today, os.environ.pop("WEEKLY_MODE", None), week.week_ask)
    week.week_reads, week.week_today, week.week_ask = FakeWeekReads, (lambda: date(2026, 12, 9)), fake_review_llm
    ok = False
    try:
        run, _ = load_run(key, "2026-12", orders, plan, {}, True, proof)
        tasks = {t["task_id"]: t for t in ss.get_tasks(run["id"])}
        print("  Anvixa Ai Version2 December, every task after load (depends_on):")
        for t in sorted(tasks.values(), key=lambda t: t["id"]):
            print(f"    {t['task_id']:<11} {t['agent'] + '/' + t['output_type']:<36} {t['target_number'] or '':>4} {t['status']:<8} "
                  f"after {', '.join(t['depends_on']) or '-'}")
        replaced = {"T5", "T6", "T8", "T9", "T15"}
        outreach = ("W1-EMAIL-A", "W1-EMAIL-B", "W1-CALL-A", "W1-CALL-B")
        expect("replaced: T5, T6, T8, T9, T15 (WhatsApp: no phone, no W task)",
               {t for t, row in tasks.items() if row["last_error"] == week.REPLACE_REASON} == replaced
               and not any(t.startswith("W1-WA") for t in tasks))
        expect("contacts before accounts in the plan still gives W1-ACC -> W1-CON (both after CAM's T1)",
               tasks["W1-ACC"]["depends_on"] == ["T1"] and tasks["W1-CON"]["depends_on"] == ["W1-ACC", "T1"])
        expect("W1 outreach waits directly for the list approval (T7) and the content / readiness gates (T3, T4)",
               all(set(tasks[t]["depends_on"]) == {"W1-CON", "T3", "T4", "T7"} for t in outreach))
        expect("the list approval (T7, fed by accounts) now approves W1-CON's list",
               tasks["T7"]["depends_on"] == ["W1-CON"])
        expect("T10 after the W1 calls, T11 after the W1 email (+ its own gates T4, T7)",
               tasks["T10"]["depends_on"] == ["W1-CALL-A", "W1-CALL-B"]
               and tasks["T11"]["depends_on"] == ["W1-EMAIL-A", "W1-EMAIL-B", "T4", "T7"])
        expect("no live task waits on a replaced task",
               not any(set(t["depends_on"]) & replaced for t in tasks.values() if t["task_id"] not in replaced))
        expect("objectives: '1 qualified lead/enquiry' (singular)",
               run["plan"]["objectives"] == ["Weekly mode: 1 interested lead this month from a lead budget of 200 "
                                             "people, sent in weekly batches", "Generate 1 qualified lead/enquiry"])
        line = week.week_tick(key, "selftest", date(2026, 12, 14))
        tasks = {t["task_id"]: t for t in ss.get_tasks(run["id"])}
        expect("test mode: next Monday the cron adds W2 too (same rules), and no copy of the list approval (T7)",
               run["test_mode"] and "added" in line and tasks["W2-CON"]["target_number"] == 65   # 50 + 30% catch-up: W1 was not sent
               and not any(t.startswith("W2-LIST") for t in tasks) and "W2-CON" in tasks["W2-CALL-A"]["depends_on"])
        ok = True
    finally:
        week.week_reads, week.week_today, week.week_ask = saved[0], saved[1], saved[3]
        if saved[2] is not None:
            os.environ["WEEKLY_MODE"] = saved[2]
        expect("anvixa selftest rows deleted", not sweep_selftest_runs(key)[1])
    return ok


def selftest_weekly_live() -> bool:
    """Weekly mode live (fake sending facts): approving a December plan -> W1 at load, the plan's own tool tasks replaced
    before anything can start, nothing launched twice; next Monday adds W2; the run stays open until its last week;
    WEEKLY_MODE=off -> today's behaviour exactly."""
    import os
    from datetime import date
    import orch.week as week
    import state_store as ss

    REPLACE_REASON = week.REPLACE_REASON
    FakeWeekReads, wo = week_fakes()
    orders =[wo("T1", "QuickICP", "accounts", [], "100 accounts"), wo("T2", "QuickICP", "contacts", ["T1"], "200 contacts"),
              wo("T3", "Email Agent", "emails", ["T2"], "200 emails"), wo("T4", "Quickhowl", "calls", ["T2"], "200 calls"),
              wo("T5", "Human Tele Calling", "qualified_leads", ["T4"], "5 leads"), wo("T6", "CAM", "coordination", [], "1 call")]
    proof = {"approved_at": "2026-12-09T08:00:00+00:00", "approved_by": "Test Person", "answer": "yes",
             "overridden": False, "override_reason": None, "work_orders_count": len(orders),
             "validation_errors_at_approval": [], "work_orders_sha256": "x" * 64, "month_plan_sha256": "y" * 64}
    plan = {"month": "December 2026", "tasks": [], "suggested_target": 2, "lead_budget": 400, "revenue_analysis": {}}
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S%f")
    on, off = f"selftest-weekly-{stamp}", f"selftest-weekly-off-{stamp}"
    saved = (week.week_reads, week.week_today, os.environ.pop("WEEKLY_MODE", None), week.week_ask)
    week.week_reads, week.week_today, week.week_ask = FakeWeekReads, (lambda: date(2026, 12, 9)), fake_review_llm
    ok = False
    try:
        run, _ = load_run(on, "2026-12", orders, plan, {}, False, proof)
        tasks = {t["task_id"]: t for t in ss.get_tasks(run["id"])}
        expect("load (Wed 9 Dec): W1 exists at once (accounts -> contacts -> email + calls, A + B)",
               {"W1-ACC", "W1-CON", "W1-EMAIL-A", "W1-EMAIL-B", "W1-CALL-A", "W1-CALL-B"} <= tasks.keys()
               and run["status"] == "running" and tasks["W1-CON"]["work_order"]["week_start"] == "2026-12-07")
        expect("budget 400 over the 4 weeks left -> W1 buys 100 people",
               tasks["W1-CON"]["target_number"] == 100)
        expect("the plan's own tool tasks are replaced before anything started (T1-T4 stopped, reason given)",
               all(tasks[t]["status"] == "stopped" and tasks[t]["last_error"] == REPLACE_REASON
                   for t in ("T1", "T2", "T3", "T4")))
        expect("the human task after the calls is re-pointed to the W1 calls; the other human task is untouched",
               tasks["T5"]["depends_on"] == ["W1-CALL-A", "W1-CALL-B"] and tasks["T6"]["status"] == "pending")
        expect("nothing can launch twice: only W1-ACC and the independent human task are ready",
               {t["task_id"] for t in ss.ready_tasks(run["id"])} == {"W1-ACC", "T6"})
        count = len(tasks)
        load_run(on, "2026-12", orders, plan, {}, False, proof)
        expect("loading again changes nothing (weekly tasks are not 'plan changes')", len(ss.get_tasks(run["id"])) == count)

        for t in ss.get_tasks(run["id"]):
            if t["task_id"].startswith("W1"):
                ss.update_task(t["id"], status="done", achieved_number=t["target_number"])
        line = week.week_tick(on, "selftest", date(2026, 12, 14))
        tasks = {t["task_id"]: t for t in ss.get_tasks(run["id"])}
        expect("next Monday (14 Dec) the cron adds W2 (100 more people: 300 left over 3 weeks)",
               "W2-ACC" in tasks and tasks["W2-CON"]["target_number"] == 100 and "added" in line)
        week.week_tick(on, "selftest", date(2026, 12, 15))
        expect("a planned week is not planned again; the run's lock is released",
               len(ss.get_tasks(run["id"])) == len(tasks) and ss.get_run(run["run_key"])["locked_by"] is None)

        for t in ss.get_tasks(run["id"]):
            if t["status"] != "stopped":
                ss.update_task(t["id"], status="done")
        expect("everything done before the last week (28 Dec) started: the run stays running (next week adds tasks)",
               settle_run(ss.get_run(run["run_key"]))["status"] == "running")
        week.week_today = lambda: date(2026, 12, 29)
        expect("after the last week started: done (the replaced tasks do not count as stopped)",
               settle_run(ss.get_run(run["run_key"]))["status"] == "done")

        os.environ["WEEKLY_MODE"] = "off"
        week.week_today = lambda: date(2026, 12, 9)
        old_run, _ = load_run(off, "2026-12", orders, plan, {}, False, proof)
        plain = {t["task_id"]: t for t in ss.get_tasks(old_run["id"])}
        expect("WEEKLY_MODE=off: today's behaviour: the plan's tasks only, all pending, no targets, no W tasks",
               set(plain) == {o["task_id"] for o in orders} and all(t["status"] == "pending" for t in plain.values())
               and "targets" not in (old_run["plan"] or {}))
        expect("WEEKLY_MODE=off: the plan's own first tasks are ready; the cron adds nothing",
               {t["task_id"] for t in ss.ready_tasks(old_run["id"])} == {"T1", "T6"}
               and week.week_tick(off, "selftest") == "weekly: WEEKLY_MODE off")
        ok = True
    finally:
        week.week_reads, week.week_today, week.week_ask = saved[0], saved[1], saved[3]
        os.environ.pop("WEEKLY_MODE", None)
        if saved[2] is not None:
            os.environ["WEEKLY_MODE"] = saved[2]
        left = [sweep_selftest_runs(key)[1] for key in (on, off)]
        expect("weekly selftest rows deleted", not any(left))
    return ok
