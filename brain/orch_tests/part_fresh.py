"""
Orchestrator selftest part: a later week searches somewhere new, and "nobody to contact" is not a question
(2026-12-22, live QuickICP Main week 2: the same company search as week 1 -> the same people -> 12 task_failed
questions). Fake tools only: no network, no LLM, nothing paid.
"""

from datetime import datetime, timezone

from orchestrator import *  # noqa: F401,F403
from orch_tests.common import *  # noqa: F401,F403
from company_loop import request_size
from quickicp import CompanyPayload


def selftest_fresh_search() -> bool:
    """Earlier weeks' searches, the skipped repeat, the repeat guard, the plain 'run out' question, nobody to contact."""
    import company_loop
    import runner_calls
    import runner_quickicp_accounts as acc
    from runner_calls import FakeCallTools
    from runner_quickicp_accounts import FakeAccountsTools
    from runner_whatsapp import FakeWhatsAppTools
    from state_store import get_steps
    customer = "selftest-" + datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-%f")
    print(f"\nOrchestrator FRESH SEARCH selftest: customer '{customer}'")
    saved = {name: WIRED_RUNNERS[name] for name in ("quickicp_accounts", "calls", "whatsapp")}
    real_reuse = runner_calls.reuse_approval
    runs, ok = [], False
    try:
        # F1. pure rules
        auto = {"industries": ["Automotive"], "locations": ["Pune, India", "Delhi, India"], "company_size": ["51-100"],
                "company_count": 300, "coveredpages": 0}
        expect("F1 same filters: order, count and page do not matter; another city does",
               acc.same_filters(auto, {**auto, "locations": ["Delhi, India", "Pune, India"], "company_count": 9,
                                       "coveredpages": 4})
               and not acc.same_filters(auto, {**auto, "locations": ["Noida, India"]})
               and not acc.same_filters(None, auto))
        earlier = [{"week_task": "W1-C1-ACC", "payload": auto, "received": 108}]
        expect("F1 used up: an earlier week got fewer than it asked with these filters; a full page or other "
               "filters are still worth a search",
               acc.used_up(auto, earlier)["week_task"] == "W1-C1-ACC"
               and acc.used_up(auto, [{**earlier[0], "received": 300}]) is None
               and acc.used_up({**auto, "locations": ["Noida, India"]}, earlier) is None)
        expect("F1 week_of: W3-C1-ACC -> 3, T4 -> None", acc.week_of("W3-C1-ACC") == 3 and acc.week_of("T4") is None)
        task = {"task_id": "W2-C1-ACC", "work_order": {"campaign": {"id": "C1", "name": "Auto Components"}}}
        text, ran_out = acc.goal_text(task, 95, 675, 3, 0, earlier, False)
        plain, normal = acc.goal_text(task, 95, 675, 3, 4, earlier, False)
        expect("F1 the goal question says the search has run out when a later week found nothing new; otherwise "
               "the old words, unchanged",
               ran_out and "no new companies found for Auto Components" in text and "has run out" in text
               and "more = 2 more rounds with a wider search" in text and not normal
               and plain == "W2-C1-ACC companies: 95 of 675 (short by 580) after 3 round(s). continue = go on with 95, "
                            "more = 2 more rounds, stop = stop this task.")
        final, _ = acc.goal_text(task, 95, 675, 5, 0, earlier, True)
        expect("F1 the final goal question has no 'more'", "more =" not in final)
        found = {"Noida": ["Noida, India"], "Faridabad": ["Faridabad, India", "Faridabad District"], "Mars": []}
        expect("F1 exact names: every new city keyword is kept even when the pick skipped it; only Prospeo's names",
               company_loop.exact_names(["Noida, India", "Atlantis"], found, every_keyword=True)
               == ["Noida, India", "Faridabad, India"]
               and company_loop.exact_names(["Noida, India"], found) == ["Noida, India"])
        log = [{"round": 0, "payload": auto}, {"round": 1, "error": "x"}]
        expect("F1 previous search = this task's latest round (a skipped repeat counts); none before any",
               company_loop.previous_payload(log) == auto
               and company_loop.previous_payload([{"repeat_of": auto}]) == auto
               and company_loop.previous_payload([]) is None)
        payload = CompanyPayload(**{**auto, "locations": ["Pune, India"]})
        expect("F1 the note always names what is really searched",
               company_loop.described("Added Noida.", payload) == "Added Noida. Searching: Pune, India | Automotive.")
        expect("F1 switch: a campaign whose rounds found under 25% of the shortfall, once; never a task-list plan",
               acc.should_switch(19, 401, True, None) and not acc.should_switch(135, 240, True, None)
               and not acc.should_switch(0, 10, True, {"round": 1}) and not acc.should_switch(0, 10, False, None)
               and not acc.should_switch(0, 0, True, None))
        state = company_loop.LoopState(work_order={}, target=10, log=[
            {"round": 0, "payload": auto}, {"round": 1, "error": "x"},
            {"round": 2, "payload": {**auto, "locations": ["Chennai, India"], "industries": ["Auto Parts"]}}])
        state.all_judged = [{"validation": {"status": "pass"}}] * 5
        state.payload, state.covered, state.received = CompanyPayload(**{**auto, "company_count": 25}), 1, 25
        moved = acc.switch_result(state, {"round": 1, "before": 2, "from": auto})
        expect("F1 switch result: from / to groups and the new companies after the switch; none when nothing ran",
               moved["to"]["locations"] == ["Chennai, India"] and moved["from"]["industries"] == ["Automotive"]
               and moved["new"] == 3 and acc.switch_result(state, {"round": 2, "before": 0, "from": auto}) is None
               and acc.group_words(moved["to"]) == "Chennai, India | Auto Parts")
        carry = acc.group_to_carry(state, moved, None)
        expect("F1 the next week carries the latest group at its next page; nothing to carry without a switch",
               carry["payload"]["coveredpages"] == 1 and carry["full"] is True
               and acc.group_to_carry(state, None, None) is None)

        # F2. week 2 of a campaign whose week 1 search came back short: no repeat search, a guarded wider search,
        #     the plain question, then a really new search finds new companies.
        class Market(FakeAccountsTools):
            """QuickICP with a small market: 3 companies for 'good', 4 new ones for 'wider', nothing past page 1."""

            def __init__(self, existing=None, adjust_to=()):
                super().__init__(existing=existing)
                self.adjust_to, self.searched, self.adjust_logs = list(adjust_to), [], []

            def search(self, payload):
                self.calls["search"] += 1
                self.searched.append(payload.model_dump())
                if payload.coveredpages:
                    return []
                pool = {"good": ["m1", "m2", "m3"], "wider": ["w1", "w2", "w3", "w4"]}.get(payload.industries[0], [])
                return [self.company(f"{d}.test", True) for d in pool]

            def judge(self, companies):
                self.calls["judge"] += 1
                return [{**c, "validation": {"status": "pass", "score": 90, "reason": "fake", "checked_by": "llm"}}
                        for c in companies]

            def adjust(self, work_order, log, summary, shortfall, switch=False):
                self.calls["adjust"] += 1
                self.calls["switch"] = self.calls.get("switch", 0) + (1 if switch else 0)
                self.adjust_logs.append(log)
                industry = self.adjust_to.pop(0) if self.adjust_to else "good"
                return "fake adjust", CompanyPayload(industries=[industry], locations=["Delhi, India"],
                                                     company_size=["201-500"], company_count=request_size(shortfall),
                                                     coveredpages=0)

        proof = {"approved_at": "2026-10-09T08:00:00+00:00", "approved_by": "Test Person", "answer": "yes",
                 "overridden": False, "override_reason": None, "validation_errors_at_approval": [],
                 "work_orders_count": 3, "work_orders_sha256": "x" * 64, "month_plan_sha256": "y" * 64,
                 "revenue_analysis_sha256": "z" * 64}
        campaign = {"id": "C1", "name": "Auto Components"}

        def wo(task_id, target, deps):
            return {"work_order_id": f"WO-{task_id}", "task_id": task_id, "agent": "QuickICP", "output_type": "accounts",
                    "task_type": "data_build", "week": 1, "depends_on": deps, "target": target,
                    "instructions": ["test"], "campaign": campaign}
        month = "2029-03"
        run, _ = load_run(customer, month, [wo("W1-C1-ACC", "5 accounts", []), wo("W2-C1-ACC", "6 accounts", ["W1-C1-ACC"]),
                                            wo("W3-C1-ACC", "10 accounts", ["W2-C1-ACC"])],
                          {"month": "Month 1", "revenue_analysis": {}}, {}, True, proof)
        runs.append(run)
        task_of = lambda tid: next(t for t in get_tasks(run["id"]) if t["task_id"] == tid)
        open_q = lambda tid: [d for d in get_decisions(run["id"]) if d["status"] == "open"
                              and d["task_row_id"] == task_of(tid)["id"]]

        week1 = Market(adjust_to=["empty"])                 # its own wider search finds nothing
        WIRED_RUNNERS["quickicp_accounts"] = (saved["quickicp_accounts"][0], lambda ctx: week1)
        cmd_run(customer, month)
        cmd_answer(customer, open_q("W1-C1-ACC")[0]["id"], "continue", "go on with 3")
        cmd_run(customer, month)
        expect("F2 week 1: 3 of 5 (the market is small), continued by a person",
               task_of("W1-C1-ACC")["status"] == "done" and task_of("W1-C1-ACC")["achieved_number"] == 3)

        week1_ids = {f"m{i}.test": 500 + i for i in (1, 2, 3)}
        week2 = Market(existing=[{**FakeAccountsTools.company(d, True), "_id": i} for d, i in week1_ids.items()],
                       adjust_to=["good", "wider"])        # 1st wider search = a repeat (refused), then a new group
        WIRED_RUNNERS["quickicp_accounts"] = (saved["quickicp_accounts"][0], lambda ctx: week2)
        cmd_run(customer, month)
        first = [p for p in week2.searched if p["industries"] == ["good"]]
        skipped = [s for s in get_steps(task_of("W2-C1-ACC")["id"]) if s["step"] == "state" and s["status"] == "done"]
        log0 = (skipped[-1]["output"]["loop"]["log"] or [{}])[0] if skipped else {}
        expect("F2 week 2: the same search as week 1 is not bought again (week 1 got every company there is)",
               not first and log0.get("strategy") == "skipped" and "W1-C1-ACC" in log0.get("explanation", ""))
        expect("F2 week 2: the brain's wider search sees week 1's search, and a repeat of it is never sent",
               week2.adjust_logs and any(e.get("week_task") == "W1-C1-ACC" for e in week2.adjust_logs[0])
               and [p["industries"] for p in week2.searched] == [["wider"]])
        w2 = task_of("W2-C1-ACC")
        result2 = w2["result"] or {}
        expect("F2 week 2: the group is used up (0 new) -> the brain moves to a new group BY ITSELF, no question; "
               "it finds 4 new companies -> done, 3 reused + 4 new",
               not open_q("W2-C1-ACC") and week2.calls.get("switch") == 1
               and w2["status"] == "done" and w2["achieved_number"] == 7 and result2.get("bought") == 4
               and [p["industries"] for p in week2.searched] == [["wider"]])
        expect("F2 week 2: the result says from / to, carries the new group, and the note says it plainly",
               result2.get("switched", {}).get("to", {}).get("industries") == ["wider"]
               and result2["switched"]["new"] == 4 and result2.get("group", {}).get("payload", {}).get("industries")
               == ["wider"] and "now searching Delhi, India | wider" in result2.get("note", ""))

        # F2b. week 3 starts from week 2's group (never the used-up plan group); when the new group is used up too
        #      and another new group finds nothing, a person is asked, and the question says a new group was tried.
        week3 = Market(adjust_to=["good", "nowhere"])
        WIRED_RUNNERS["quickicp_accounts"] = (saved["quickicp_accounts"][0], lambda ctx: week3)
        cmd_run(customer, month)
        w3 = task_of("W3-C1-ACC")
        payload_steps = [s for s in get_steps(w3["id"]) if s["step"] == "payload" and s["status"] == "done"]
        expect("F2b week 3: its search starts from week 2's new group at the next page (no keywords built)",
               week3.calls["build_payload"] == 0 and payload_steps
               and payload_steps[-1]["output"]["industries"] == ["wider"] and payload_steps[-1]["output"]["coveredpages"] == 1)
        question = open_q("W3-C1-ACC")
        expect("F2b week 3: everything used up -> one switch, then the plain question naming the group tried",
               week3.calls.get("switch", 0) >= 1 and len(question) == 1 and question[0]["kind"] == "goal_check"
               and question[0]["question"]["used_up"] is True
               and "A new group was tried too (Delhi, India | nowhere)" in question[0]["question"]["text"]
               and "has run out" in question[0]["question"]["text"])

        # F3. nobody this channel can reach: done with 0, the reason as the note, no question
        runner_calls.reuse_approval = lambda ctx, kind, question, field_name="version": None
        rows = [{"id": 61 + i, "customer": customer, "full_name": f"P{i}", "phone_number": "",
                 "email": f"p{i}@prospect.test", "company": {"company_name": f"C{i}"}} for i in range(3)]
        for channel, agent, output, tools in (("calls", "Quickhowl", "calls", FakeCallTools(rows)),
                                              ("whatsapp", "WhatsApp Agent", "messages", FakeWhatsAppTools(rows))):
            WIRED_RUNNERS[channel] = (saved[channel][0], lambda ctx, t=tools: t)
            month = "2029-04" if channel == "calls" else "2029-05"
            run = outreach_fixture(customer, month, agent, output, [r["id"] for r in rows])
            runs.append(run)
            cmd_run(customer, month)
            t2 = next(t for t in get_tasks(run["id"]) if t["task_id"] == "T2")
            failed = [d for d in get_decisions(run["id"]) if d["kind"] == "task_failed"]
            expect(f"F3 {channel}: nobody with a phone -> done with 0 and the reason, no task_failed question",
                   t2["status"] == "done" and t2["achieved_number"] == 0 and not failed
                   and "Nobody new to contact" in ((t2["result"] or {}).get("note") or ""))
        ok = True
    except AssertionError as error:
        print(f"  FAIL  {error}")
    finally:
        WIRED_RUNNERS.update(saved)
        runner_calls.reuse_approval = real_reuse
        total, left = sweep_selftest_runs(customer)
        print(f"  {'FAIL' if left else 'PASS'}  cleanup: {total} test rows deleted, {'SOME' if left else 'none'} left")
        ok = ok and not left
    print("ORCHESTRATOR SELFTEST (fresh search) OK" if ok else "ORCHESTRATOR SELFTEST (fresh search) FAILED")
    return ok
