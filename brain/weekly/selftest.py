"""weekly selftest: rates, caps, spread and the realism check on fixed numbers (pure; no network, no Supabase)."""

from weekly import caps, rates

failures: list[str] = []


def expect(label: str, condition: bool) -> None:
    print(f"  {'PASS' if condition else 'FAIL'}  {label}")
    if not condition:
        failures.append(label)


def selftest() -> bool:
    failures.clear()
    print("\nweekly SELFTEST")

    # rates: interested = call outcome or reply label (never a deal); warm separate; one row per lead
    leads = ([{"customer": "a", "channel": "call", "campaign_ref": "q1", "contact_id": i, "call_outcome": "no_answer"}
              for i in range(97)]
             + [{"customer": "a", "channel": "call", "campaign_ref": "q1", "contact_id": 97, "call_outcome": "interested"},
                {"customer": "a", "channel": "call", "campaign_ref": "q1", "contact_id": 98, "call_outcome": "callback_requested"},
                {"customer": "a", "channel": "call", "campaign_ref": "q1", "contact_id": 99, "call_outcome": None},
                {"customer": "a", "channel": "email", "campaign_ref": "e1", "contact_id": 5, "call_outcome": None},
                {"customer": "a", "channel": "email", "campaign_ref": "e1", "contact_id": 6, "call_outcome": None},
                {"customer": "b", "channel": "email", "campaign_ref": "e2", "contact_id": 7, "call_outcome": None}])
    labels = {"email:e1:5:2026-11-20T10:00:00+00:00": {"label": "interested"},
              "email:e1:6:2026-11-21T10:00:00+00:00": {"label": "not_now"},
              "email:e2:7:2026-11-22T10:00:00+00:00": {"label": "interested"},
              "email:e2:7:2026-11-23T10:00:00+00:00": {"label": "not_now"},
              "bad-key": {"label": "interested"}}
    counts = rates.count(leads, labels)
    expect("calls: 100 sent, 1 interested (outcome), 1 warm (callback)",
           counts["a"]["call"] == {"sent": 100, "interested": 1, "warm": 1})
    expect("email: a reply label counts (interested 1, warm 1); the colons in replied_at are kept",
           counts["a"]["email"] == {"sent": 2, "interested": 1, "warm": 1})
    expect("a lead labelled interested AND not_now is interested, not warm",
           counts["b"]["email"] == {"sent": 1, "interested": 1, "warm": 0})
    mine = rates.rates(counts, "a")
    expect("rate = (interested + 300 x default) / (sent + 300)",
           abs(mine["call"]["rate"] - (1 + 1.5) / 400) < 1e-12)
    expect("no results at all = the default (WhatsApp 0.5%), never 0",
           mine["whatsapp"]["sent"] == 0 and mine["whatsapp"]["rate"] == 0.005)
    expect("zero interested after many sends: lower, still above 0",
           0 < rates.rate(0, 3000, 0.003) < 0.003)
    pooled = rates.rates(counts)
    expect("pooled adds every customer", pooled["email"]["sent"] == 3 and pooled["email"]["interested"] == 2)

    # caps: every limit in one place
    expect("email: a mailbox older than 3 weeks = 50/day; on hold = 0",
           caps.email_per_day([{"age_days": 30}, {"age_days": 40, "hold": True}]) == 50)
    expect("email warm-up: 3 days 10, 10 days 20, 14 days 35",
           [caps.email_per_day([{"age_days": d}]) for d in (3, 10, 14)] == [10, 20, 35])
    expect("email: a 30-minute window caps by spacing (60 s) at 30", caps.email_per_day([{"age_days": 99}], 0.5) == 30)
    expect("whatsapp: 50 per 25 h = 48/day per phone; paused = 0",
           caps.whatsapp_per_day([{"age_days": 99}, {"age_days": 99, "paused": True}]) == 48)
    expect("whatsapp: 3 phones are held to 30/day per campaign (2 versions = 60)",
           caps.whatsapp_per_day([{"age_days": 99}] * 3) == 60)
    expect("whatsapp warm-up: a 4-day-old phone 10/day", caps.whatsapp_per_day([{"age_days": 4}]) == 10)
    expect("calls: one at a time in 10 h; measured 156 s attempt + 86 s gap = 148/day",
           caps.calls_per_day(156, 86) == 148)
    expect("calls: a fast pace is held to the config max (150/day; another max when set)",
           caps.calls_per_day(30, 30) == 150 and caps.calls_per_day(30, 30, max_per_day=90) == 90)
    expect("calls: no measured calls -> defaults 150 s + 30 s = 200, capped at 150", caps.calls_per_day() == 150)
    expect("calls: measured facts are used, Mon-Sat = 6 days a week",
           caps.weekly_capacity({"calls": {"call_attempt_seconds": 156, "call_gap_seconds": 86}})["call"] == 148 * 6)
    week = caps.weekly_capacity({"mailboxes": [{"age_days": 30}], "phones": [{"age_days": 30}], "leads_per_week": 200})
    expect("weekly = daily x 5 working days, capped by the lead budget",
           week == {"email": 200, "whatsapp": 200, "call": 200})
    expect("no mailbox / phone = 0 for that channel",
           caps.weekly_capacity({}) == {"email": 0, "whatsapp": 0, "call": 900})

    # facts: read-only rows -> caps inputs (a hold or a pause = 0 for that mailbox / phone)
    from datetime import datetime, timezone
    from weekly import facts
    now = datetime(2026, 12, 9, 12, 0, tzinfo=timezone.utc)
    ok = {"mailbox_id": "m1", "workspace_status": "ACTIVE", "sending_restriction_reason": None,
          "connection_state": "CONNECTED", "policy_state": "ENABLED", "circuit_state": "CLOSED", "blocked_until": None,
          "created_at": "2026-11-25T09:15:49+00:00", "safety_hold": False}
    rows = [ok, {**ok, "safety_hold": True}, {**ok, "circuit_state": "OPEN"}, {**ok, "connection_state": "DISCONNECTED"},
            {**ok, "blocked_until": "2026-12-10T00:00:00+00:00"}, {**ok, "blocked_until": "2026-12-01T00:00:00+00:00"},
            {**ok, "workspace_status": "RESTRICTED"}, {**ok, "mailbox_id": None}]
    got = facts.mailbox_facts(rows, now)
    expect("mailboxes: ACTIVE safety hold, circuit OPEN, disconnected, blocked now, workspace restricted = hold; "
           "a past block is fine; a workspace without mailbox adds none",
           [m["hold"] for m in got] == [False, True, True, True, True, False, True] and got[1]["why"] == "safety hold ACTIVE")
    expect("mailbox age from created_at (14 days -> warm-up 35/day)",
           got[0]["age_days"] == 14 and caps.email_per_day(got) == 35 + 35)
    phones = facts.phone_facts([{"status": "connected", "created_at": "2026-12-05T08:08:11+00:00"},
                                {"status": "disconnected", "created_at": "2026-01-01T00:00:00+00:00"}], now)
    expect("phones: linked 4 days ago -> 10/day; not connected = paused",
           phones[0] == {"age_days": 4, "paused": False, "why": None} and phones[1]["paused"]
           and caps.whatsapp_per_day(phones) == 10)
    expect("call pace: measured attempt + gap; none measured -> {} (defaults)",
           facts.call_facts([{"attempts": 322, "avg_attempt_seconds": 156, "avg_gap_seconds": 86}])
           == {"call_attempt_seconds": 156, "call_attempts": 322, "call_gap_seconds": 86} and facts.call_facts([]) == {})

    class Broken:
        def table(self, name):
            raise OSError("view missing")
    read, problems = facts.read_facts("x", now, db=Broken())
    expect("unreadable sources -> None + named (the CLI refuses to plan them blind)",
           read == {"mailboxes": None, "phones": None, "calls": None} and len(problems) == 3
           and "028" in problems[0])

    # spread: even, catch-up at most +30%, never above the daily cap
    expect("spread 52 over 5 days = 11,11,10,10,10", caps.spread(52, 50) == [11, 11, 10, 10, 10])
    expect("catch-up adds at most 30% a day", caps.spread(100, 50, behind=100) == [26, 26, 26, 26, 26])
    expect("catch-up never above the daily cap", caps.spread(200, 45, behind=50) == [45] * 5)
    expect("a week above the daily cap is cut to the cap", caps.spread(300, 50) == [50] * 5)

    # realism: target -> sends a week within capacity; verdicts; options never stop a channel
    flat = {c: {"rate": 0.005} for c in rates.CHANNELS}
    cap = {"email": 250, "whatsapp": 250, "call": 500}
    small = rates.realism(4, flat, cap)               # full capacity = 1000 x 0.005 x 4 = 20
    expect("target 4 of 20 at full capacity: fits, every channel at least 40 a week",
           small["verdict"] == "fits" and all(v >= 40 for v in small["sends_per_week"].values())
           and small["full_capacity_interested"] == 20.0 and small["options"] == [])
    middle = rates.realism(18, flat, cap)
    expect("target 18 of 20: stretch, 90% of each channel's capacity",
           middle["verdict"] == "stretch" and middle["sends_per_week"] == {"email": 225, "whatsapp": 225, "call": 450})
    big = rates.realism(50, flat, cap)
    expect("target 50 of 20: won't fit, every channel at capacity, options offered",
           big["verdict"] == "wont_fit" and big["sends_per_week"] == cap and len(big["options"]) == 4)
    expect("no option ever stops or pauses a channel",
           not any("stop" in o or "pause" in o for o in big["options"] + middle["options"]))
    held = rates.realism(4, flat, {"email": 0, "whatsapp": 250, "call": 500})
    expect("a channel on a safety hold (capacity 0) sends 0, the others still run",
           held["sends_per_week"]["email"] == 0 and held["sends_per_week"]["call"] >= 40)

    targets_and_planner(flat)
    print(f"\nweekly SELFTEST: {'OK' if not failures else 'FAILED'} ({len(failures)} failed)")
    return not failures


class FakeReads:
    """One project: an old run with launched + never-launched outreach, open decisions, a human task after them."""

    def __init__(self):
        wo = lambda tid, agent, out: {"task_id": tid, "agent": agent, "output_type": out, "target": "x"}
        self.run = {"id": 1, "run_key": "acme-2026-11", "customer": "acme", "status": "running", "test_mode": False,
                    "plan": {}}
        rows = [("T1", "QuickICP", "accounts", "done"), ("T2", "QuickICP", "contacts", "done"),
                ("T3", "Email Agent", "emails", "done"), ("T4", "Quickhowl", "calls", "waiting_human"),
                ("T5", "WhatsApp Agent", "messages", "pending"), ("T6", "Human Tele Calling", "calls", "pending"),
                ("T7", "Email Agent", "emails", "waiting_human"), ("T8", "Quickhowl", "calls", "running")]
        self.task_rows = [{"id": 10 + i, "task_id": t, "agent": a, "output_type": o, "status": s,
                           "depends_on": ["T4"] if t == "T6" else [], "work_order": wo(t, a, o),
                           "target_number": None, "achieved_number": None} for i, (t, a, o, s) in enumerate(rows)]
        self.step_rows = {16: [{"step": "launch", "status": "done"}, {"step": "approve", "status": "done"}]}  # T7 sends
        self.decision_rows = [{"id": 90, "kind": "call_start", "status": "open", "task_row_id": 13},
                              {"id": 91, "kind": "call_start", "status": "answered", "task_row_id": 13}]
        self.mailboxes, self.unreadable, self.approved = [{"age_days": 60}, {"age_days": 60}], False, None
        self.test_run = {**self.run, "id": 2, "run_key": "acme-2026-11-r2", "test_mode": True}

    def customers(self):
        return ["acme", "selftest-x"]

    def runs(self, customer):
        return [self.run, self.test_run] if customer == "acme" else []

    def tasks(self, run_id):
        return self.task_rows if run_id == 1 else []

    def steps(self, task_row_id):
        return self.step_rows.get(task_row_id, [])

    def decisions(self, run_id):
        return self.decision_rows

    def targets(self, run_key):
        return self.approved

    def facts(self, customer):
        if self.unreadable:
            return {"mailboxes": None, "phones": [], "calls": {}}, ["mailboxes: cannot read brain_email_mailboxes"]
        return {"mailboxes": self.mailboxes, "phones": [{"age_days": 30}], "calls": {}}, []

    def rates(self, customer):
        return {c: {"rate": 0.005, "sent": 0, "interested": 0, "warm": 0} for c in rates.CHANNELS}

    def reached(self, customer):
        return {1, 2, 3}

    def dnc(self, customer):
        return [{"scope": "all"}, {"scope": "email"}]


def targets_and_planner(flat: dict) -> None:
    import os
    from datetime import date
    from weekly import planner, targets, weekly_mode

    # the suggestion: what fits (80% of full capacity) and the lead budget it needs
    cap = {"email": 250, "whatsapp": 250, "call": 500}
    got = rates.suggest(flat, cap, 4)                 # full capacity = 20 interested
    expect("suggestion: 16 interested (80% of 20), lead budget = biggest channel a week x 4",
           got["suggested_target"] == 16 and got["lead_budget"] == max(got["sends_per_week"].values()) * 4)
    expect("nothing can send -> target 0, budget 0", rates.suggest(flat, dict.fromkeys(cap, 0))["suggested_target"] == 0)

    # WEEKLY_MODE: the one emergency setting, on unless off
    old = os.environ.pop("WEEKLY_MODE", None)
    on = weekly_mode()
    os.environ["WEEKLY_MODE"] = "off"
    off = weekly_mode() is False and targets.month_plan_targets("acme") == {}
    os.environ.pop("WEEKLY_MODE")
    if old is not None:
        os.environ["WEEKLY_MODE"] = old
    expect("WEEKLY_MODE default on; off -> no suggestion in the month plan", on and off)
    expect("month plan suggestion: unreadable source -> {} (never suggested blind), else the two numbers",
           targets.month_plan_targets("acme", read_facts=lambda c: ({"mailboxes": None}, ["mailboxes: x"])) == {}
           and set(targets.month_plan_targets("acme", read_facts=lambda c: ({"mailboxes": [{"age_days": 60}]}, []),
                                              read_rates=lambda c: flat)) == {"suggested_target", "lead_budget"})

    # load: approved numbers win; else the suggestion; a plan without a suggestion is unchanged
    plan = {"month": "Dec", "suggested_target": 9, "lead_budget": 800}
    row = {"target_interested": 12, "lead_budget": 1000, "approved_by": "Asha"}
    expect("load copies the approved numbers into the run's plan",
           targets.plan_with_targets(plan, "acme-2026-12", read=lambda k: row)["targets"]
           == {"target_interested": 12, "lead_budget": 1000, "source": "approved", "approved_by": "Asha"})

    def broken(key):
        raise OSError("no table")
    expect("no approved row, or unreadable -> the suggestion",
           targets.plan_with_targets(plan, "k", read=lambda k: None)["targets"]["target_interested"] == 9
           and targets.plan_with_targets(plan, "k", read=broken)["targets"]["source"] == "suggested")
    expect("a plan without a suggestion (WEEKLY_MODE off) is saved unchanged",
           targets.plan_with_targets({"month": "Dec"}, "k", read=broken) == {"month": "Dec"})
    expect("an active run without numbers plans with the suggestion, and says so",
           targets.run_targets({"run_key": "k", "plan": None}, got, read=lambda k: None)
           == {"target_interested": 16, "lead_budget": got["lead_budget"], "source": "suggested: no numbers on the run"})

    # weeks: the Monday on or after today; a month has 4 or 5 Mondays
    expect("Wed 2026-12-09 -> Mon 2026-12-14; a Monday stays", planner.week_start(date(2026, 12, 9)) == date(2026, 12, 14)
           and planner.week_start(date(2026, 12, 14)) == date(2026, 12, 14))
    expect("December 2026 has 4 Mondays, November 2026 has 5",
           len(planner.mondays(date(2026, 12, 14))) == 4 and len(planner.mondays(date(2026, 11, 2))) == 5)

    reads = FakeReads()
    out = planner.plan_customer("acme", reads, date(2026, 12, 9))
    ids = [wo["task_id"] for wo in out["add"]]
    expect("W1 = accounts -> contacts -> email / call / WhatsApp, versions A + B",
           ids == ["W1-ACC", "W1-CON", "W1-EMAIL-A", "W1-EMAIL-B", "W1-CALL-A", "W1-CALL-B", "W1-WA-A", "W1-WA-B"])
    by = {wo["task_id"]: wo for wo in out["add"]}
    expect("each version: its half of the week's contacts (split [i,2], variant), after W1-CON, week_start set",
           by["W1-EMAIL-B"]["split"] == [1, 2] and by["W1-EMAIL-B"]["variant"] == "B"
           and by["W1-CALL-A"]["depends_on"] == ["W1-CON"] and by["W1-ACC"]["week_start"] == "2026-12-14")
    leads = max(c["size"] for c in out["channels"].values())
    expect("contacts = the biggest channel (one batch gets every channel); 2 people a company",
           by["W1-CON"]["target"] == f"{leads} contacts" and by["W1-ACC"]["target"] == f"{-(-leads // 2)} accounts")
    expect("no channel above its weekly capacity",
           all(c["size"] <= out["capacity"][ch] for ch, c in out["channels"].items()))
    s = out["switch"]
    expect("switch-over closes never-launched outreach (T4 waiting, T5 pending) + T4's OPEN decision only",
           [t["task_id"] for _, t in s["close"]] == ["T4", "T5"] and [d["id"] for _, d in s["decisions"]] == [90])
    expect("launched (T7 sending) and running (T8) outreach are kept; the human task after T4 is untouched, named",
           [t["task_id"] for _, t, _ in s["keep"]] == ["T7", "T8"] and [t["task_id"] for _, t in s["blocked"]] == ["T6"])
    expect("guards counted: cooldown 3, do-not-contact email 2 / call 1 / WhatsApp 1",
           out["guards"] == {"reached_90d": 3, "dnc": {"email": 2, "call": 1, "whatsapp": 1}})
    text = planner.dry_run(None, date(2026, 12, 9), reads)
    expect("dry run: test runs and selftest customers ignored; says nothing is written",
           "1 active project" in text and "acme-2026-11-r2" not in text and "nothing written" in text)

    early = planner.plan_customer("acme", reads, date(2026, 12, 1))
    expect("before 2026-12-14 nothing is planned or closed", not early["add"] and "starts 2026-12-14" in early["notes"][0])
    reads.unreadable = True
    blind = planner.plan_customer("acme", reads, date(2026, 12, 9))
    expect("a sending source unreadable -> nothing planned, nothing closed", not blind["add"] and "switch" not in blind)
    reads.unreadable, reads.mailboxes = False, [{"age_days": 60, "hold": True}]
    held = planner.plan_customer("acme", reads, date(2026, 12, 9))
    expect("every mailbox on hold -> no email tasks this week, the other channels still added",
           not any("EMAIL" in wo["task_id"] for wo in held["add"]) and any("CALL" in wo["task_id"] for wo in held["add"]))

    # the next week: W2, catch-up of W1's shortfall at most +30%, a planned week is not planned twice
    reads.mailboxes = [{"age_days": 60}, {"age_days": 60}]
    for i, wo in enumerate(out["add"]):
        reads.task_rows.append({"id": 100 + i, "task_id": wo["task_id"], "agent": wo["agent"],
                                "output_type": wo["output_type"], "status": "done", "depends_on": wo["depends_on"],
                                "work_order": wo, "target_number": int(wo["target"].split()[0]),
                                "achieved_number": 0 if wo["task_id"].startswith("W1-CALL") else None})
    again = planner.plan_customer("acme", reads, date(2026, 12, 14))
    expect("the batch for a Monday already planned is not planned again", not again["add"] and "already" in again["notes"][0])
    nxt = planner.plan_customer("acme", reads, date(2026, 12, 21))
    call = nxt["channels"]["call"]
    expect("W2: calls catch up W1's missed calls, at most +30% and within capacity",
           [wo["task_id"] for wo in nxt["add"]][0] == "W2-ACC" and call["behind"] > 0
           and 0 < call["catch_up"] <= int((call["size"] - call["catch_up"]) * 0.3) and call["size"] <= nxt["capacity"]["call"])
    reads.approved = {"target_interested": 2, "lead_budget": 40, "approved_by": "Asha"}
    small = planner.plan_customer("acme", reads, date(2026, 12, 28))
    expect("approved numbers are used; the lead budget left / weeks left caps every channel",
           small["targets"]["source"] == "approved" and all(c["size"] <= small["leads_cap"] for c in small["channels"].values()))
