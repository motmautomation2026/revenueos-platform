"""weekly selftest: rates, caps, spread and the realism check on fixed numbers (pure; no network, no Supabase)."""

import os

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
    expect("weekly = daily x working days, capped by the lead budget",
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
    expect("configured, not connected: a pending / connecting phone = NEW (age 0, warms up); the sender answers with "
           "no mailbox row yet = one NEW mailbox; once a mailbox row exists, none is added",
           facts.phone_facts([{"status": "pending", "created_at": "2026-01-01T00:00:00+00:00"}], now)
           == [{"age_days": 0, "paused": False, "why": None, "new": True}]
           and facts.configured_mailboxes(["SENDER-EMAIL", "SENDER-SMTP-PASSWORD"], []) == [
               {"age_days": 0, "hold": False, "why": None, "new": True}]
           and facts.configured_mailboxes(["SENDER-EMAIL"], []) == []
           and facts.configured_mailboxes(["SENDER-EMAIL", "SENDER-SMTP-PASSWORD"], got) == [])
    class Store:                                   # a fake Supabase client: projects + 0023 rows (+ who reads what)
        def __init__(self, rows, accounts=(), projects=None, runs=()):
            self.rows, self.accounts, self.read = rows, list(accounts), []
            self.projects, self.runs = projects or [{"id": "p1"}], list(runs)

        def table(self, name):
            if name == "revenueos_checklists":
                raise OSError("no checklist in this fake")
            if name == "revenueos_projects":
                data = self.projects
            elif name == "brain_customer_runs":
                data = self.runs
            elif name == "revenueos_brain_accounts":
                data = self.accounts
            else:
                data = list(self.rows)
            reply = type("Q", (), {})()
            filters = []
            reply.select = lambda columns: (self.read.append(columns), reply)[1]
            reply.eq = lambda col, value: (filters.append(lambda r: r.get(col, value) == value), reply)[1]
            reply.is_ = lambda col, value: (filters.append(lambda r: r.get(col) is None), reply)[1]
            reply.in_ = lambda col, values: (filters.append(lambda r, c=col, v=values: r.get(c) in v), reply)[1]
            reply.execute = lambda: type("R", (), {"data": [r for r in data if all(f(r) for f in filters)]})()
            return reply
    class NoTable:
        def table(self, name):
            raise OSError("relation does not exist")
    row = lambda address, **kw: {"project_id": "p1", "channel": "email", "address": address, "status": "connected",
                                 "removed_at": None, "public": {}, **kw}
    tab = Store([row("a@x.co", public={"mailboxId": "m1"}), row("b@x.co", public={"mailboxId": "m9"}),
                 row("c@x.co", status="failed"),
                 row("d@x.co", removed_at="2026-12-01")])
    stored = facts.store_rows(tab, "acme")
    expect("Credentials tab: every email row is read (removed / failed too), the secret column never",
           [r["address"] for r in stored] == ["a@x.co", "b@x.co", "c@x.co", "d@x.co"]
           and not any("secret" in columns for columns in tab.read) and facts.store_rows(NoTable(), "x") is None)
    mixed = facts.with_store(got[:1], stored)
    expect("facts from the store: a mailbox the email tool lists keeps its own state; a stored one it does not list "
           "yet = NEW (warms up); removed / failed ones never count",
           len(mixed) == 2 and mixed[0]["mailbox_id"] == "m1" and mixed[0]["shared_by"] == 1
           and mixed[1] == {"age_days": 0, "hold": False, "why": None, "new": True, "shared_by": 1, "address": "b@x.co"}
           and caps.email_per_day(mixed) == 35 + 10)
    keys = [{"id": "p1", "brain_customer_key": "quickicp"}, {"id": "p2", "brain_customer_key": "durel"},
            {"id": "p3", "brain_customer_key": "p3"}, {"id": "p4", "brain_customer_key": "p4"}]
    running = [{"customer": "durel", "status": "running"}, {"customer": "p3", "status": "running"},
               {"customer": "p4", "status": "running"}]
    shared_rows = [row("quickicp@gmail.com", public={"mailboxId": "m1"}),
                   {**row("quickicp@gmail.com"), "project_id": "p2"},             # Durel Company, the same mailbox
                   {**row("quickicp@gmail.com", status="failed"), "project_id": "p3"},
                   {**row("quickicp@gmail.com", removed_at="2026-12-01"), "project_id": "p4"}]
    shared = Store(shared_rows, projects=keys, runs=running)
    split = facts.with_store([{**got[0], "age_days": 30}], facts.store_rows(shared, "quickicp"))
    expect("a shared mailbox (one address in 2 projects) is one real mailbox: each project counts half of it (25 of "
           "50 a day), so together they never book it twice; failed / removed rows elsewhere do not share it",
           split[0]["shared_by"] == 2 and caps.email_per_day(split) == 25
           and caps.email_per_day([{"age_days": 30, "shared_by": 3}] * 3) == 50)
    no_run = facts.store_rows(Store(shared_rows, projects=keys, runs=[{"customer": "durel", "status": "done"}]), "quickicp")
    archived = facts.store_rows(Store(shared_rows, projects=[*keys[:1], {**keys[1], "archived_at": "2026-12-01"}],
                                      runs=running), "quickicp")
    expect("a shared mailbox is split only with projects that have an ACTIVE run: Durel with no run (done) or archived "
           "-> QuickICP gets the whole mailbox",
           no_run[0]["shared_by"] == 1 and archived[0]["shared_by"] == 1)
    durel = Store([{**row("quickicp@gmail.com", status="saved"), "project_id": "p1"},   # moved, never connected here
                   {**row("quickicp@gmail.com", public={"mailboxId": "m1"}), "project_id": "p2"}],
                  projects=[{"id": "p1", "brain_customer_key": "durel"}, {"id": "p2", "brain_customer_key": "quickicp"}],
                  runs=[{"customer": "quickicp", "status": "waiting_human"}])
    reused = facts.with_store([{**got[0], "age_days": 30}], facts.store_rows(durel, "durel"))
    expect("a project reusing another's email account (its row has no tool id): the listed shared mailbox counts half, "
           "no extra NEW one; with nothing listed yet the row is the one NEW mailbox (the old rule)",
           [m.get("new") for m in reused] == [None] and caps.email_per_day(reused) == 25
           and facts.with_store([], facts.store_rows(durel, "durel"))[0]["new"] is True)
    expect("no store row at all = the old fallback: the checklist's sender answers (codes only) still count one NEW "
           "mailbox; any store row (a removed one too) = the store decides",
           facts.store_rows(Store([]), "x") == [] and facts.configured_mailboxes(list(facts.SENDER_NEEDED), []) != []
           and facts.with_store([], [row("e@x.co", removed_at="2026-12-01")]) == [])
    calls_store = Store([{"project_id": "p1", "channel": "call", "address": "calls", "status": "saved", "removed_at": None}],
                        accounts=[{"calls_account_status": None, "calls_did": "+91800", "calls_user_email": None,
                                   "calls_client_reference": None}])
    expect("calls from the store: a saved `call` row (its existence only, never the secret) = configured; the caller "
           "line is the plain did",
           facts.account_rows(calls_store, "acme") == [{"calls_account_status": None, "calls_did": True, "configured": True}]
           and facts.account_rows(Store([], accounts=calls_store.accounts), "acme")[0]["configured"] is False
           and not any("secret" in columns for columns in calls_store.read))
    saved = facts.calls_account([{"calls_account_status": None, "configured": True}])
    expect("calling account: credentials saved, no status yet = configured (counted); an error stays off",
           "call" not in facts.off_channels({"channels": None, "calls_account": saved})
           and "call" in facts.off_channels({"channels": None, "calls_account": {**saved, "status": "error"}}))
    expect("call pace: measured attempt + gap; none measured -> {} (defaults)",
           facts.call_facts([{"attempts": 322, "avg_attempt_seconds": 156, "avg_gap_seconds": 86}])
           == {"call_attempt_seconds": 156, "call_attempts": 322, "call_gap_seconds": 86} and facts.call_facts([]) == {})

    class Broken:
        def table(self, name):
            raise OSError("view missing")
    read, problems = facts.read_facts("x", now, db=Broken())
    expect("unreadable sources (the channel choice too) -> None + named (the CLI refuses to plan them blind)",
           read == {"mailboxes": None, "phones": None, "calls": None, "calls_account": None, "channels": None, "off": {},
                    "limits": None, "ceilings": {"email": "default", "whatsapp": "default"}}
           and len(problems) == 5 and "028" in problems[0] and problems[4].startswith("channels:"))
    expect("calling account: created / reused = working; anything else or no row -> calls 0 with the reason",
           caps.per_day({"off": {"call": "calling account error"}})["call"] == 0
           and facts.calls_account([{"calls_account_status": "reused", "calls_did": False}])
           == {"status": "reused", "caller_line": False, "configured": False} and facts.calls_account([])["status"] is None)

    # sending limits (0024): owner's setting vs the tool's ceiling, history, shared phones
    expect("email: the tool's own cap, whatever the owner's old email number; no tool cap read = the config fallback (50)",
           caps.email_per_day([{"age_days": 99, "cap": 80}], limits={"email_per_mailbox_day": 30}) == 80
           and caps.email_per_day([{"age_days": 99, "cap": 20}], limits={"email_per_mailbox_day": 30}) == 20
           and caps.email_per_day([{"age_days": 99}], limits={"email_per_mailbox_day": 200}) == 50
           and caps.email_per_day([{"age_days": 99, "cap": 120}], limits={"email_per_mailbox_day": 7}) == 120)
    expect("warm-up skipped: the owner's toggle, or a sender that sent before; else a new one ramps up",
           caps.email_per_day([{"age_days": 0}], limits={"skip_warmup": True}) == 50
           and caps.email_per_day([{"age_days": 0, "sent_before": True}]) == 50
           and caps.email_per_day([{"age_days": 0}]) == 10
           and caps.whatsapp_per_day([{"age_days": 0, "sent_before": True}]) == 48
           and caps.whatsapp_per_day([{"age_days": 0}], limits={"skip_warmup": True}) == 48)
    expect("whatsapp: the device's own limit per 25 h (25 -> 24/day) or the owner's lower setting; shared phone split",
           caps.whatsapp_per_day([{"age_days": 99, "cap_25h": 25}]) == 24
           and caps.whatsapp_per_day([{"age_days": 99}], limits={"whatsapp_per_phone_day": 20}) == 20
           and caps.whatsapp_per_day([{"age_days": 99, "shared_by": 2}]) == 24)
    expect("per_day passes the owner's limits through facts['limits'] (WhatsApp; email is the tool's cap)",
           caps.per_day({"mailboxes": [{"age_days": 99}], "limits": {"email_per_mailbox_day": 7}})["email"] == 50
           and caps.per_day({"phones": [{"age_days": 99}], "limits": {"whatsapp_per_phone_day": 7}})["whatsapp"] == 7)
    old = facts.with_history([{"age_days": 0, "address": "quickicp@gmail.com"}, {"age_days": 5, "address": "new@x.co"},
                              {"age_days": 0, "address": "fresh@x.co"}], "address",
                             {"quickicp@gmail.com": "2026-10-01T10:00:00+00:00",
                              "new@x.co": "2026-12-06T10:00:00+00:00"}, now)
    expect("history: an address that sent (any project) before this mailbox existed = sent_before (no warm-up); a new "
           "mailbox's own first sends do not count",
           [m.get("sent_before") for m in old] == [True, None, None])
    mail_rows = facts.mailbox_facts([{**ok, "daily_cap": 40, "address": "A@X.co"}], now)
    expect("the view's daily_cap / address ride on the mailbox; phone daily_limit + digits on the phone; ceilings say "
           "tool only when every sender's was read",
           mail_rows[0]["cap"] == 40 and mail_rows[0]["address"] == "a@x.co"
           and facts.phone_facts([{"status": "connected", "created_at": "2026-01-01", "phone": "+91 89565 62954",
                                   "daily_limit": 0}], now)[0].get("cap_25h") is None
           and facts.ceilings({"mailboxes": mail_rows, "phones": [{"age_days": 9}]}) == {"email": "tool", "whatsapp": "default"})
    class Devices:                                 # whatsapp_devices + runs + projects for shared_phones
        def __init__(self, devices, runs, projects=()):
            self.data = {"whatsapp_devices": devices, "brain_customer_runs": runs, "revenueos_projects": list(projects)}

        def table(self, name):
            rows, filters, q = self.data[name], [], type("Q", (), {})()
            q.select = lambda columns: q
            q.eq = lambda col, value: (filters.append(lambda r, c=col, v=value: r.get(c) == v), q)[1]
            q.neq = lambda col, value: (filters.append(lambda r, c=col, v=value: r.get(c) != v), q)[1]
            q.in_ = lambda col, values: (filters.append(lambda r, c=col, v=values: r.get(c) in v), q)[1]
            q.execute = lambda: type("R", (), {"data": [r for r in rows if all(f(r) for f in filters)]})()
            return q
    phone = [{"age_days": 99, "paused": False, "phone": "918956562954"}]
    devices = [{"client_reference": "quickhowl-3e11e3", "phone": "+918956562954", "status": "connected"},
               {"client_reference": "quickicp-7d996e", "phone": "918956562954", "status": "connected"}]
    both = facts.shared_phones(Devices(devices, [{"customer": "quickhowl-3e11e3", "status": "running"}]),
                               "quickicp-7d996e", phone)
    idle = facts.shared_phones(Devices(devices, [{"customer": "quickhowl-3e11e3", "status": "done"}]),
                               "quickicp-7d996e", phone)
    gone = facts.shared_phones(Devices(devices, [{"customer": "quickhowl-3e11e3", "status": "running"}],
                                       [{"brain_customer_key": "quickhowl-3e11e3", "archived_at": "2026-12-01"}]),
                               "quickicp-7d996e", phone)
    expect("a phone shared by QuickICP and Quickhowl: split only while the other has an active run, not archived",
           both[0]["shared_by"] == 2 and idle[0]["shared_by"] == 1 and gone[0]["shared_by"] == 1)

    # spread: even, catch-up at most +30%, never above the daily cap
    expect("spread 52 over 5 days = 11,11,10,10,10", caps.spread(52, 50, days=5) == [11, 11, 10, 10, 10])
    expect("catch-up adds at most 30% a day", caps.spread(100, 50, days=5, behind=100) == [26, 26, 26, 26, 26])
    expect("catch-up never above the daily cap", caps.spread(200, 45, days=5, behind=50) == [45] * 5)
    expect("a week above the daily cap is cut to the cap", caps.spread(300, 50, days=5) == [50] * 5)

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
    channel_choice()
    campaign_weeks()
    print(f"\nweekly SELFTEST: {'OK' if not failures else 'FAILED'} ({len(failures)} failed)")
    return not failures


class FakeReads:
    """One project: the December weekly run (its own tool tasks: done, never started, launched, running; a human task
    after a replaced one) and an old November run that must stay untouched."""

    def __init__(self):
        wo = lambda tid, agent, out: {"task_id": tid, "agent": agent, "output_type": out, "target": "x"}
        self.run = {"id": 1, "run_key": "acme-2026-12", "customer": "acme", "status": "running", "test_mode": False,
                    "plan": {"targets": {"target_interested": 4, "lead_budget": 400, "source": "approved"}}}
        self.old = {"id": 3, "run_key": "acme-2026-11", "customer": "acme", "status": "running", "test_mode": False,
                    "plan": {"targets": {"target_interested": 4, "lead_budget": 400, "source": "approved"}}}
        rows = [("T1", "QuickICP", "accounts", "done", 50), ("T2", "QuickICP", "contacts", "done", 150),
                ("T3", "Email Agent", "emails", "done", None), ("T4", "Quickhowl", "calls", "waiting_human", None),
                ("T5", "WhatsApp Agent", "messages", "pending", None),
                ("T6", "Human Tele Calling", "calls", "pending", None),
                ("T7", "Email Agent", "emails", "waiting_human", None), ("T8", "Quickhowl", "calls", "running", None)]
        self.task_rows = [{"id": 10 + i, "task_id": t, "agent": a, "output_type": o, "status": s,
                           "depends_on": ["T4", "T2"] if t == "T6" else [], "work_order": wo(t, a, o),
                           "target_number": None, "achieved_number": n} for i, (t, a, o, s, n) in enumerate(rows)]
        self.old_rows = [{**t, "id": 50 + i} for i, t in enumerate(self.task_rows)]
        self.step_rows = {16: [{"step": "launch", "status": "done"}, {"step": "approve", "status": "done"}]}  # T7 sends
        self.decision_rows = [{"id": 90, "kind": "call_start", "status": "open", "task_row_id": 13},
                              {"id": 91, "kind": "call_start", "status": "answered", "task_row_id": 13}]
        self.mailboxes, self.unreadable, self.account = [{"age_days": 60}, {"age_days": 60}], False, "reused"
        self.channels, self.phones_paused = ["email", "whatsapp", "call"], False    # the checklist's choice
        self.test_run = {**self.run, "id": 2, "run_key": "acme-2026-12-r2", "test_mode": True}
        self.rate = 0.005

    def customers(self):
        return ["acme", "selftest-x"]

    def runs(self, customer):
        return [self.old, self.run, self.test_run] if customer == "acme" else []

    def tasks(self, run_id):
        return {1: self.task_rows, 3: self.old_rows}.get(run_id, [])

    def steps(self, task_row_id):
        return self.step_rows.get(task_row_id, [])

    def decisions(self, run_id):
        return self.decision_rows if run_id == 1 else []

    def facts(self, customer):
        account = {"status": self.account, "caller_line": False}
        from weekly import facts
        found = {"mailboxes": self.mailboxes, "phones": [{"age_days": 30, "paused": self.phones_paused}], "calls": {},
                 "calls_account": account, "channels": self.channels}
        found["off"] = facts.off_channels(found)
        if self.unreadable:
            return {**found, "mailboxes": None}, ["mailboxes: cannot read brain_email_mailboxes"]
        return found, []

    def rates(self, customer):
        return {c: {"rate": self.rate, "sent": 0, "interested": 0, "warm": 0} for c in rates.CHANNELS}

    def reached(self, customer):
        return {1, 2, 3}

    def dnc(self, customer):
        return [{"scope": "all"}, {"scope": "email"}]


def targets_and_planner(flat: dict) -> None:
    import os
    from datetime import date
    from weekly import planner, targets, weekly_mode

    # the suggestion comes from the LEAD BUDGET; capacity is only an upper limit
    cap = {"email": 250, "whatsapp": 50, "call": 900}
    got = rates.suggest(flat, cap, 400, 4)            # 100 people a week -> every channel up to its capacity
    expect("budget 400 / 4 weeks: email + calls get 100 a week, WhatsApp its capacity 50; target = what that yields",
           got["sends_per_week"] == {"call": 100, "email": 100, "whatsapp": 50}
           and got["suggested_target"] == int((100 + 100 + 50) * 0.005 * 4) and got["lead_budget"] == 400)
    expect("a budget beyond what can be sent is cut to it; no budget = 0",
           rates.suggest(flat, dict.fromkeys(cap, 10), 400, 4)["lead_budget"] == 40
           and rates.suggest(flat, cap, 0, 4)["suggested_target"] == 0)
    plan = {"tasks": [{"output_type": "contacts", "target": "300-350 contacts"}, {"output_type": "calls", "target": "900"}]}
    expect("the default lead budget is the plan's own contacts target", targets.contacts_budget(plan) == 350)

    # WEEKLY_MODE: the one emergency setting, on unless off
    old = os.environ.pop("WEEKLY_MODE", None)
    on = weekly_mode()
    os.environ["WEEKLY_MODE"] = "off"
    off = weekly_mode() is False and targets.month_plan_targets("acme", plan) == {}
    os.environ.pop("WEEKLY_MODE")
    if old is not None:
        os.environ["WEEKLY_MODE"] = old
    expect("WEEKLY_MODE default on; off -> no suggestion in the month plan", on and off)
    facts_ok = lambda c: ({"mailboxes": [{"age_days": 60}]}, [])
    expect("month plan suggestion: unreadable source or no contacts number -> {}; else budget = the plan's contacts",
           targets.month_plan_targets("acme", plan, read_facts=lambda c: ({"mailboxes": None}, ["mailboxes: x"])) == {}
           and targets.month_plan_targets("acme", {"tasks": []}, read_facts=facts_ok, read_rates=lambda c: flat) == {}
           and targets.month_plan_targets("acme", plan, read_facts=facts_ok, read_rates=lambda c: flat,
                                          today=date(2026, 12, 9))["lead_budget"] == 350)
    expect("weeks left in the month: Wed 9 Dec -> 14, 21, 28 = 3; Tue 29 Dec -> 1 (never 0)",
           targets.weeks_left(date(2026, 12, 9)) == 3 and targets.weeks_left(date(2026, 12, 29)) == 1)

    # load: approved numbers win; else the suggestion; a plan without a suggestion is unchanged
    month_plan = {"month": "Dec", "suggested_target": 9, "lead_budget": 800}
    row = {"target_interested": 12, "lead_budget": 1000, "approved_by": "Asha"}
    expect("load copies the approved numbers into the run's plan",
           targets.plan_with_targets(month_plan, "acme-2026-12", read=lambda k: row)["targets"]
           == {"target_interested": 12, "lead_budget": 1000, "source": "approved", "approved_by": "Asha"})

    def broken(key):
        raise OSError("no table")
    expect("no approved row, or unreadable -> the suggestion",
           targets.plan_with_targets(month_plan, "k", read=lambda k: None)["targets"]["target_interested"] == 9
           and targets.plan_with_targets(month_plan, "k", read=broken)["targets"]["source"] == "suggested")
    expect("a plan without a suggestion (WEEKLY_MODE off) is saved unchanged",
           targets.plan_with_targets({"month": "Dec"}, "k", read=broken) == {"month": "Dec"})

    # weeks
    expect("Wed 2026-12-09 -> Mon 2026-12-14; a Monday stays", planner.week_start(date(2026, 12, 9)) == date(2026, 12, 14)
           and planner.week_start(date(2026, 12, 14)) == date(2026, 12, 14))
    expect("December 2026 has 4 Mondays, November 2026 has 5",
           len(planner.mondays(date(2026, 12, 14))) == 4 and len(planner.mondays(date(2026, 11, 2))) == 5)

    reads = FakeReads()
    out = planner.plan_customer("acme", reads, date(2026, 12, 9))
    ids = [wo["task_id"] for wo in out["add"]]
    expect("only the December run approved in weekly mode gets W1: accounts -> contacts -> 3 channels x A + B",
           out["run"]["run_key"] == "acme-2026-12"
           and ids == ["W1-ACC", "W1-CON", "W1-EMAIL-A", "W1-EMAIL-B", "W1-CALL-A", "W1-CALL-B", "W1-WA-A", "W1-WA-B"])
    by = {wo["task_id"]: wo for wo in out["add"]}
    expect("budget: 400 - 150 found by T2 = 250 left over 3 Mondays -> 83 people this week, every channel <= that",
           out["used"] == 150 and out["leads_cap"] == 83 and all(c["size"] <= 83 for c in out["channels"].values()))
    expect("people a company from this project's real tasks (300 of 100 done accounts = 3), else the marked guess 2",
           by["W1-ACC"]["target"] == "28 accounts" and "real: 300 of 100" in " ".join(out["notes"])
           and planner.people_per_company([[]])[0] == planner.PEOPLE_PER_COMPANY)
    acc_rows = lambda a, c: [[{"agent": "QuickICP", "output_type": "accounts", "status": "done", "achieved_number": a},
                              {"agent": "QuickICP", "output_type": "contacts", "status": "done", "achieved_number": c}]]
    expect("fewer than 100 done accounts is too small a sample: the guess 2 (Anvixa's 5 of 13 is not used)",
           planner.people_per_company(acc_rows(13, 5))[0] == planner.PEOPLE_PER_COMPANY
           and planner.people_per_company(acc_rows(100, 300))[0] == 3)
    expect("accounts never more than people x 1.5 (Anvixa: 0.385 a company would ask 227 for 87 people -> 131)",
           planner.accounts_for(87, 5 / 13) == 131 and planner.accounts_for(83, 3) == 28 and planner.accounts_for(83, 2) == 42)
    os.environ.update(STAGING_COMPANIES="5", STAGING_PEOPLE="10")
    try:
        staged = planner.plan_customer("acme", reads, date(2026, 12, 14))
        os.environ["STAGING_COMPANIES"] = "2"
        two = planner.plan_customer("acme", reads, date(2026, 12, 14))["add"][0]["target"]
        expect("Staging: accounts never more than STAGING_COMPANIES (2)", two == "2 accounts")
        expect("Staging: the run's plan is marked (targets.staging)",
               targets.plan_with_targets(month_plan, "k", read=lambda k: None)["targets"]["staging"]
               == "STAGING: real prospects, max 2 companies / 10 people")
    finally:
        os.environ.pop("STAGING_COMPANIES"), os.environ.pop("STAGING_PEOPLE")
    sby = {wo["task_id"]: wo for wo in staged["add"]}
    expect("Staging: W contacts / sends capped to 10 people (accounts 4 <= 5 companies), and the plan says so",
           sby["W1-ACC"]["target"] == "4 accounts" and sby["W1-CON"]["target"] == "10 contacts"
           and sby["W1-EMAIL-A"]["target"] == "5 emails"
           and "STAGING: real prospects, max 5 companies / 10 people" in staged["notes"])
    expect("each version: its half of the batch (split [i,2], variant), after W1-CON",
           by["W1-EMAIL-B"]["split"] == [1, 2] and by["W1-EMAIL-B"]["variant"] == "B"
           and by["W1-CALL-A"]["depends_on"] == ["W1-CON"] and by["W1-ACC"]["week_start"] == "2026-12-14")
    r = out["replace"]
    expect("the run's own not-started tool tasks are replaced (T4 waiting, T5 pending) + T4's OPEN decision only",
           [t["task_id"] for t in r["tasks"]] == ["T4", "T5"] and [d["id"] for d in r["decisions"]] == [90])
    expect("launched (T7), running (T8) and done tasks are not replaced",
           not {"T7", "T8", "T1", "T2", "T3"} & {t["task_id"] for t in r["tasks"]})
    expect("a human task after a replaced one is re-pointed to the W1 calls, never left blocked",
           [(t["task_id"], new) for t, _, new in r["repoint"]] == [("T6", ["W1-CALL-A", "W1-CALL-B", "T2"])])
    expect("guards counted: cooldown 3, do-not-contact email 2 / call 1 / WhatsApp 1",
           out["guards"] == {"reached_90d": 3, "dnc": {"email": 2, "call": 1, "whatsapp": 1}})
    text = planner.dry_run(None, date(2026, 12, 9), reads)
    expect("dry run: the old November run, a test run beside the real one and selftest customers are not planned; nothing written",
           "1 active project" in text and "acme-2026-11 " not in text and "-r2" not in text and "nothing written" in text)

    reads.run = {**reads.run, "plan": {}}
    test = planner.plan_customer("acme", reads, date(2026, 12, 9))
    expect("the real December run not in weekly mode: the test-mode December run (weekly) is planned, same rules",
           test["run"]["run_key"] == "acme-2026-12-r2" and test["add"])
    saved_test, reads.test_run = reads.test_run, {**reads.test_run, "plan": {}}
    none = planner.plan_customer("acme", reads, date(2026, 12, 9))
    expect("no December run approved in weekly mode (no targets) -> nothing added, nothing replaced",
           not none["add"] and "nothing added" in none["notes"][0])
    reads.test_run = saved_test
    reads.run = {**reads.old, "id": 1, "run_key": "acme-2026-12"}
    nov = planner.plan_customer("acme", reads, date(2026, 11, 25))
    expect("in November the November run is the weekly one (current month only)", nov["run"]["run_key"] == "acme-2026-11")

    reads.account = None
    no_calls = planner.plan_customer("acme", reads, date(2026, 12, 9))
    expect("calling account not set up -> no call tasks, with the reason; the other channels still run",
           not any("CALL" in wo["task_id"] for wo in no_calls["add"]) and any("EMAIL" in wo["task_id"] for wo in no_calls["add"])
           and any("calling account not set up" in n for n in no_calls["notes"]))
    reads.account, reads.unreadable = "reused", True
    blind = planner.plan_customer("acme", reads, date(2026, 12, 9))
    expect("a sending source unreadable -> nothing planned, nothing replaced", not blind["add"] and "replace" not in blind)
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
                                "achieved_number": 0 if wo["task_id"].startswith("W1-CALL") else
                                int(wo["target"].split()[0])})
    again = planner.plan_customer("acme", reads, date(2026, 12, 14))
    expect("the batch for a Monday already planned is not planned again", not again["add"] and "already" in again["notes"][0])
    reads.rate = 0.05                                     # the forecast fits: no early warning here
    nxt = planner.plan_customer("acme", reads, date(2026, 12, 21))
    call = nxt["channels"]["call"]
    expect("W2: calls catch up W1's missed calls, at most +30%, within capacity and the budget",
           [wo["task_id"] for wo in nxt["add"]][0] == "W2-ACC" and call["behind"] > 0
           and 0 < call["catch_up"] <= int((call["size"] - call["catch_up"]) * 0.3)
           and nxt["used"] + max(c["size"] for c in nxt["channels"].values()) <= 400)
    manager_rules(reads, out)


def channel_choice() -> None:
    """The customer's channel choice (checklist CHANNELS): unticked channels send 0, their plan tasks are replaced."""
    from datetime import date
    from weekly import facts, manager, planner

    day = date(2026, 12, 9)
    base = planner.plan_customer("acme", FakeReads(), day)
    legacy = FakeReads()
    legacy.channels = None                                # facts without any choice = the shape before this change
    old = planner.plan_customer("acme", legacy, day)
    expect("no answer (email + whatsapp + call) -> the same W tasks, notes and replacements as before the choice",
           base["add"] == old["add"] and base["notes"] == old["notes"]
           and [t["task_id"] for t in base["replace"]["tasks"]] == [t["task_id"] for t in old["replace"]["tasks"]]
           and not any("channels" in wo for wo in base["add"]))

    reads = FakeReads()
    reads.channels = ["email"]
    only = planner.plan_customer("acme", reads, day)
    ids = [wo["task_id"] for wo in only["add"]]
    expect("email only -> W1 accounts, contacts, email A + B; no call or WhatsApp task",
           ids == ["W1-ACC", "W1-CON", "W1-EMAIL-A", "W1-EMAIL-B"])
    expect("email only -> call and WhatsApp capacity 0, each with 'not chosen on the checklist'",
           only["capacity"]["call"] == 0 and only["capacity"]["whatsapp"] == 0 and only["capacity"]["email"] > 0
           and sum("not chosen on the checklist" in n for n in only["notes"]) == 2)
    expect("email only -> the plan's never-started Quickhowl (T4) and WhatsApp (T5) tasks are replaced; the email "
           "work orders carry the choice for the list clean",
           [t["task_id"] for t in only["replace"]["tasks"]] == ["T4", "T5"]
           and all(wo.get("channels") == ["email"] for wo in only["add"] if "EMAIL" in wo["task_id"] or wo["task_id"] == "W1-CON")
           and "channels" not in only["add"][0])
    off = {"off": {"call": facts.NOT_CHOSEN, "whatsapp": facts.NOT_CHOSEN}, "mailboxes": [{"age_days": 60}] * 2,
           "phones": [{"age_days": 30}]}
    flat = {c: {"rate": 0.005} for c in rates.CHANNELS}
    got = rates.suggest(flat, caps.weekly_capacity(off), 400, 4)
    expect("month suggestion: the whole budget goes to the chosen channel only, within its caps (0 call / WhatsApp)",
           got["sends_per_week"]["call"] == 0 and got["sends_per_week"]["whatsapp"] == 0
           and got["sends_per_week"]["email"] == 100 and got["suggested_target"] == int(100 * 0.005 * 4))
    big = rates.realism(50, flat, {"email": 500, "whatsapp": 0, "call": 0})
    expect("realism: 'add capacity on' names only channels that can send (not the unticked ones)",
           any(o.startswith("add capacity on email ") for o in big["options"]))
    expect("facts: off = not chosen first, then the calling account; no choice read = nothing off by choice",
           facts.off_channels({"channels": ["call"], "calls_account": {"status": "error"}})
           == {"email": facts.NOT_CHOSEN, "whatsapp": facts.NOT_CHOSEN, "call": "calling account error"}
           and facts.off_channels({"channels": ["whatsapp"], "calls_account": None})["call"] == facts.NOT_CHOSEN
           and facts.off_channels({"channels": None}) == {})

    reads.mailboxes = [{"age_days": 60, "hold": True}]       # email (the only chosen channel) cannot send this week
    zero = planner.plan_customer("acme", reads, day)
    expect("a week where no chosen channel can send: nothing added, but the not-chosen channels' plan tasks are "
           "still replaced (T4 calls, T5 WhatsApp) and the human task after T4 re-pointed, never blocked",
           not zero["add"] and [t["task_id"] for t in zero["replace"]["tasks"]] == ["T4", "T5"]
           and [(t["task_id"], new) for t, _, new in zero["replace"]["repoint"]] == [("T6", ["T2"])])
    every = FakeReads()
    every.mailboxes, every.account = [{"age_days": 60, "hold": True}], None
    every.phones_paused = True
    none = planner.plan_customer("acme", every, day)
    expect("every channel chosen but none can send: nothing replaced (as before)", not none["add"] and "replace" not in none)

    res = lambda sent: {"result": {"results": {"sent": sent, "replied": 0, "answered": 0, "interested": 0}, "labels": {}}}

    def ladder(weeks, alone):
        last = {}
        for _ in range(weeks):
            m = manager.channel_week("email", last, [], alone=alone)
            wo = {"manager": {"state": m["state"]}, "challenge": m["challenge"]}
            last = {"A": {"id": 1, **res(80), "work_order": wo}, "B": {"id": 2, **res(80), "work_order": wo}}
        return manager.channel_week("email", last, [], alone=alone)
    alone = ladder(20, True)
    expect("one channel chosen: the shift-volume rung is skipped (the offer rung stays, full volume)",
           manager.LADDER[alone["state"]["step"]] == "offer" and alone["share"] == 1.0
           and any("shift volume skipped" in n for n in alone["notes"]))
    expect("more channels: the shift rung still applies", ladder(20, False)["share"] < 1)

def manager_rules(reads, w1: dict) -> None:
    """weekly/manager.py: winner pick, the change-approach ladder, the early warning, manager_change answers."""
    from datetime import date
    from weekly import manager, planner, review

    res = lambda sent, replied=0, answered=0, interested=0, warm=0: {"result": {
        "results": {"sent": sent, "replied": replied, "answered": answered, "interested": interested},
        "labels": {f"k{i}": {"label": "not_now"} for i in range(warm)}}}
    pick = lambda ch, a, b: manager.pick(ch, manager.numbers(a), manager.numbers(b))
    expect("winner: A + B >= 5 interested -> by interested (B 3 vs A 2)", pick("email", res(100, 9, 0, 2), res(100, 1, 0, 3))[0] == "B")
    expect("winner: fewer than 5 interested -> by replies (email): A 9 replies beats B's 2 interested",
           pick("email", res(100, 9, 0, 0), res(100, 1, 0, 2))[0] == "A")
    expect("winner: calls go by answered calls", pick("call", res(100, 0, 20), res(100, 0, 30))[0] == "B")
    expect("winner: a tie keeps the current winner (A)", pick("whatsapp", res(50, 4), res(50, 4))[0] == "A")
    expect("winner: no numbers for one version yet -> A kept", pick("email", res(0), res(50, 4))[0] == "A")

    def ladder(channel, weeks, signal=0):
        last, steps = {}, []
        for i in range(weeks):
            m = manager.channel_week(channel, last, [])
            steps.append(m["state"]["step"])
            wo = {"manager": {"state": m["state"]}, "challenge": m["challenge"]}
            last = {"A": {"id": 1, **res(80, interested=signal), "work_order": wo},
                    "B": {"id": 2, **res(80), "work_order": wo}}
        return manager.channel_week(channel, last, []), steps
    m, steps = ladder("email", 8)
    expect("ladder: 160 sends a week, 0 interested / warm -> a new rung every 2 weeks (message, timing, audience, offer)",
           steps == [-1, -1, 0, 0, 1, 1, 2, 2] and m["state"]["step"] == 3)
    m, _ = ladder("call", 5)
    expect("ladder: calls have no timing knob -> message, then audience (asked: manager_change)",
           m["state"]["step"] == 2 and m["ask"] is None and any("timing skipped" in n for n in ladder("call", 4)[0]["notes"]))
    asked = ladder("call", 4)[0]
    expect("ladder: the audience rung asks a person (never a stop option)",
           asked["ask"] == "audience" and "stop" not in manager.ladder_question("call", "audience", date(2026, 12, 21), "W3-CALL")["allowed_answers"])
    m, _ = ladder("email", 8, signal=1)
    expect("ladder: a signal every week keeps the current approach", m["state"]["step"] == -1)
    m, _ = ladder("email", 20)
    expect("ladder: the last rung (shift) keeps the channel at a minimum volume, never 0",
           m["state"]["step"] == 4 and m["share"] < 1 and manager.shifted(200, m["share"]) == 100
           and manager.shifted(50, m["share"]) == 40 and manager.shifted(30, m["share"]) == 30)
    expect("ladder: no rung or option ever stops a channel",
           not any("stop" in o for o in manager.OPTIONS + manager.LADDER))

    forecast = {"reason": "forecast", "lead_budget": 400}
    decisions = [{"id": 7, "kind": "manager_change", "status": "answered", "answer": "budget", "reason": "make it 9,999",
                  "question": {**forecast, "answer_number": 1200}},
                 {"id": 8, "kind": "manager_change", "status": "answered", "answer": "lower_target", "reason": None,
                  "question": {**forecast, "answer_number": 6}},
                 {"id": 9, "kind": "manager_change", "status": "answered", "answer": "offer", "reason": "free pilot",
                  "question": forecast},
                 {"id": 10, "kind": "manager_change", "status": "answered", "answer": "budget", "reason": "3000 please",
                  "question": forecast}]
    got, notes = manager.target_updates(decisions, {"lead_budget": 400, "target_interested": 4})
    expect("manager_change: budget / lower_target take the number from its own field (never the note), once; no "
           "number -> nothing changed", got["lead_budget"] == 1200 and got["target_interested"] == 6
           and got["applied"] == [7, 8, 9, 10] and any("#10: nothing changed" in n for n in notes)
           and manager.target_updates(decisions, got)[1] == [])
    expect("manager_change number: a whole number > 0; a budget above 5x the current one is refused (asked again)",
           manager.number_problem(forecast, "budget", 2000) is None and "5x" in manager.number_problem(forecast, "budget", 2001)
           and manager.number_problem(forecast, "lower_target", 0) and manager.number_problem(forecast, "budget", 1.5)
           and manager.number_problem(forecast, "budget", True) and manager.number_problem(forecast, "keep", None) is None)
    expect("manager_change: an offer answer goes to version B", manager.audience_offer(decisions) == {"offer": "free pilot (manager_change #9)"})

    # the planner: W1 B gets a challenger; W2 A copies W1's winner (content_from), B a new challenger; the ladder state
    by = {wo["task_id"]: wo for wo in w1["add"]}
    expect("W1: B is a challenger, A has no copy", "challenge" in by["W1-EMAIL-B"] and "content_from" not in by["W1-EMAIL-A"])
    rows = {t["task_id"]: t for t in reads.task_rows}
    rows["W1-EMAIL-A"]["result"] = res(40, replied=1)["result"]
    rows["W1-EMAIL-B"]["result"] = res(40, replied=3)["result"]
    reads.rate = 0.05
    w2 = planner.plan_customer("acme", reads, date(2026, 12, 21))
    by2 = {wo["task_id"]: wo for wo in w2["add"]}
    expect("W2: email B won on replies -> W2-EMAIL-A copies W1-EMAIL-B's content (its row), keeps B's angle",
           by2["W2-EMAIL-A"]["content_from"] == rows["W1-EMAIL-B"]["id"]
           and by2["W2-EMAIL-A"]["approach"] == by["W1-EMAIL-B"]["challenge"]
           and by2["W2-EMAIL-A"]["manager"]["winner"] == "B" and "challenge" in by2["W2-EMAIL-B"])
    expect("W2: calls with no numbers -> A kept (copies W1-CALL-A)",
           by2["W2-CALL-A"]["content_from"] == rows["W1-CALL-A"]["id"] and "A kept" in by2["W2-CALL-A"]["manager"]["why"])
    expect("W2: a copied work order never carries last week's manager keys into ACC / CON",
           not set(manager.MANAGER_KEYS) & set(by2["W2-ACC"]) and "split" not in by2["W2-CON"])

    reads.rate = 0.0005                                    # the forecast is far below 80% of the target
    warn = planner.plan_customer("acme", reads, date(2026, 12, 21))
    q = [a["question"] for a in warn["ask"] if a["question"]["reason"] == "forecast"]
    expect("early warning: forecast < 80% -> volume raised inside the caps first (catch-up past +30%, within capacity)",
           any("early warning" in n for n in warn["notes"])
           and warn["channels"]["call"]["catch_up"] > w2["channels"]["call"]["catch_up"]
           and all(c["size"] <= warn["capacity"][ch] for ch, c in warn["channels"].items()))
    expect("early warning: still below -> one manager_change with budget / audience / offer / capacity / extend / "
           "lower_target / keep, no stop", len(q) == 1 and q[0]["allowed_answers"] == list(manager.OPTIONS)
           and warn["ask"][0]["task_row_id"] is None)
    reads.decision_rows.append({"id": 95, "kind": "manager_change", "status": "open", "task_row_id": None,
                                "question": {"reason": "forecast", "channel": None}})
    expect("early warning: not asked again while one is open",
           not [a for a in planner.plan_customer("acme", reads, date(2026, 12, 21))["ask"] if a["question"]["reason"] == "forecast"])
    reads.decision_rows.pop()
    reads.rate = 0.005

    review.selftest(expect)


class CampaignReads(FakeReads):
    """A campaign plan (R3): C1 (email) and C2 (email + calls, starting week 2) in December, email + calls chosen,
    one mailbox (250 a week)."""

    def __init__(self):
        super().__init__()
        self.channels, self.mailboxes = ["email", "call"], [{"age_days": 60}]
        self.run = {**self.run, "plan": {"targets": {"target_interested": 2, "lead_budget": 1000, "source": "approved"},
                                         "week_starts": ["2026-12-07", "2026-12-14", "2026-12-21", "2026-12-28"]}}
        msgs = lambda k: {"A": {"angle": f"{k} saves time"}, "B": {"angle": f"{k} costs less"}}
        rows = [("C1-ACC", "QuickICP", "accounts", {}), ("C1-CON", "QuickICP", "contacts", {"weekly_contacts": [100] * 4}),
                ("C1-EMAIL", "Email Agent", "emails", {"weekly_sends": [200] * 4}),
                ("C2-ACC", "QuickICP", "accounts", {}),
                ("C2-CON", "QuickICP", "contacts", {"weekly_contacts": [0, 150, 150, 150]}),
                ("C2-EMAIL", "Email Agent", "emails", {"weekly_sends": [0, 200, 200, 200]}),
                ("C2-CALL", "Quickhowl", "calls", {"weekly_sends": [0, 100, 100, 100]})]
        self.task_rows = [{"id": 10 + i, "task_id": t, "agent": a, "output_type": o, "status": "pending",
                           "depends_on": [t[:2] + ("-ACC" if o == "contacts" else "-CON")] if o != "accounts" else [],
                           "target_number": None, "achieved_number": None,
                           "work_order": {"task_id": t, "agent": a, "output_type": o, "target": "x",
                                          "campaign": {"id": t[:2], "name": t[:2]}, "messages": msgs(t[:2]),
                                          "approach": msgs(t[:2])["A"]["angle"], **extra}}
                          for i, (t, a, o, extra) in enumerate(rows)]
        self.step_rows, self.decision_rows = {}, []

    def runs(self, customer):
        return [self.run]


def campaign_weeks() -> None:
    """R3: per-campaign weekly batches, one shared pool per channel, winner + ladder per campaign and channel, the
    review per campaign, and the old W{n}-EMAIL-A ids still read."""
    from datetime import date
    from weekly import manager, planner, review

    count = lambda target: int(target.split()[0])
    reads = CampaignReads()
    w1 = planner.plan_customer("acme", reads, date(2026, 12, 14))
    by = {wo["task_id"]: wo for wo in w1["add"]}
    expect("campaigns: W{n}-C{k}-ACC -> CON -> EMAIL / CALL A + B per campaign (no merged batch, no WhatsApp: not chosen)",
           list(by) == ["W1-C1-ACC", "W1-C1-CON", "W1-C1-EMAIL-A", "W1-C1-EMAIL-B", "W1-C2-ACC", "W1-C2-CON",
                        "W1-C2-EMAIL-A", "W1-C2-EMAIL-B", "W1-C2-CALL-A", "W1-C2-CALL-B"])
    emails = sum(count(by[t]["target"]) for t in by if "-EMAIL-" in t)
    expect("shared caps: the week's plan wants 200 + 200 emails, ONE mailbox sends 300 (Mon-Sat) -> 150 / 150 pro rata, "
           "never over-booked", emails == 300 and w1["channels"]["C1-EMAIL"]["size"] == 150
           and w1["channels"]["C2-EMAIL"]["size"] == 150 and by["W1-C1-EMAIL-A"]["target"] == "75 emails")
    two = CampaignReads()
    two.mailboxes = [{"age_days": 60}, {"age_days": 60}]
    both = planner.plan_customer("acme", two, date(2026, 12, 14))
    expect("every connected mailbox counts (caps.one_mailbox removed): 2 mailboxes = 600 a week; the 200 + 200 are "
           "then held only by the week's lead budget (333 people): 166 / 166",
           both["capacity"]["email"] == 600 and both["channels"]["C1-EMAIL"]["size"] == 166
           and both["channels"]["C2-EMAIL"]["size"] == 166)
    expect("sizes from the campaign's own weekly numbers (week 2 of the plan): C2 calls 100, C2 people 150, C1 people "
           "= its biggest send 150",
           by["W1-C2-CALL-A"]["target"] == "50 calls" and by["W1-C2-CON"]["target"] == "150 contacts"
           and by["W1-C1-CON"]["target"] == "150 contacts")
    sized = CampaignReads()                               # campaigns.fill sized C1's accounts at 0.7 a company
    sized.task_rows[0]["work_order"]["weekly_accounts"] = [143] * 4
    acc = {wo["task_id"]: wo for wo in planner.plan_customer("acme", sized, date(2026, 12, 14))["add"]}
    expect("a plan's weekly_accounts keeps its people per company (C1: 400 of 572 -> 150 people = 215 accounts, not "
           "the guess 2 = 75); C2 without it keeps the guess",
           by["W1-C1-ACC"]["target"] == "75 accounts" and acc["W1-C1-ACC"]["target"] == "215 accounts"
           and acc["W1-C2-ACC"]["target"] == by["W1-C2-ACC"]["target"])
    expect("each campaign's outreach waits for its own contacts; its versions are its messages A / B",
           by["W1-C2-CALL-B"]["depends_on"] == ["W1-C2-CON"] and by["W1-C1-CON"]["depends_on"] == ["W1-C1-ACC"]
           and by["W1-C1-EMAIL-A"]["approach"] == "C1 saves time" and "C1 costs less" in by["W1-C1-EMAIL-B"]["challenge"]
           and by["W1-C2-EMAIL-A"]["campaign"]["id"] == "C2")
    expect("the plan's C{k} tasks are replaced by the weekly batches",
           sorted(t["task_id"] for t in w1["replace"]["tasks"]) == sorted(t["task_id"] for t in reads.task_rows))

    tight = CampaignReads()
    tight.mailboxes = [{"age_days": 3}]                   # a new mailbox: 10 a day = 60 a week (Mon-Sat) for every campaign
    small = planner.plan_customer("acme", tight, date(2026, 12, 14))
    expect("shared caps: a warming mailbox (60 a week) is shared 30 / 30 by the two campaigns",
           [small["channels"][k]["size"] for k in ("C1-EMAIL", "C2-EMAIL")] == [30, 30])

    # W2: the winner and the ladder per campaign + channel
    for i, wo in enumerate(w1["add"]):
        reads.task_rows.append({"id": 100 + i, "task_id": wo["task_id"], "agent": wo["agent"],
                                "output_type": wo["output_type"], "status": "done", "depends_on": wo["depends_on"],
                                "work_order": wo, "target_number": count(wo["target"]),
                                "achieved_number": count(wo["target"])})
    rows = {t["task_id"]: t for t in reads.task_rows}
    res = lambda sent, replied: {"results": {"sent": sent, "replied": replied, "interested": 0}}
    for t, replied in (("W1-C1-EMAIL-A", 1), ("W1-C1-EMAIL-B", 3), ("W1-C2-EMAIL-A", 5), ("W1-C2-EMAIL-B", 1)):
        rows[t]["result"] = res(125, replied)
        if t.startswith("W1-C1"):                        # C1 already on the timing rung with 250 sends, no signal
            rows[t]["work_order"] = {**rows[t]["work_order"], "manager": {"state": {"step": 1, "sent": 250, "signal": 0}}}
    reads.decision_rows.append({"id": 70, "kind": "manager_change", "status": "open", "task_row_id": None,
                                "question": {"reason": "ladder", "channel": "email", "campaign": "C2"}})
    w2 = planner.plan_customer("acme", reads, date(2026, 12, 21))
    by2 = {wo["task_id"]: wo for wo in w2["add"]}
    expect("winner per campaign: C1 email B won (W2-C1-EMAIL-A copies W1-C1-EMAIL-B), C2 email A kept",
           by2["W2-C1-EMAIL-A"]["content_from"] == rows["W1-C1-EMAIL-B"]["id"]
           and by2["W2-C2-EMAIL-A"]["content_from"] == rows["W1-C2-EMAIL-A"]["id"]
           and by2["W2-C1-EMAIL-A"]["manager"]["winner"] == "B" and by2["W2-C2-EMAIL-A"]["manager"]["winner"] == "A")
    asks = [a["question"] for a in w2["ask"] if a["question"]["reason"] == "ladder"]
    expect("ladder per campaign: C1 email (500 sends, no signal) -> audience, asked for C1 only; C2's own state untouched",
           by2["W2-C1-EMAIL-A"]["manager"]["state"]["step"] == 2 and len(asks) == 1 and asks[0]["campaign"] == "C1"
           and asks[0]["task"] == "W1-C1-EMAIL" and asks[0]["text"].startswith("C1 email")
           and by2["W2-C2-EMAIL-A"]["manager"]["state"]["step"] == -1)
    expect("W2 keeps each campaign's order: C{k}-ACC -> C{k}-CON -> its outreach",
           by2["W2-C1-CON"]["depends_on"] == ["W2-C1-ACC"] and by2["W2-C2-CALL-A"]["depends_on"] == ["W2-C2-CON"])
    answered = [{"id": 71, "kind": "manager_change", "status": "answered", "answer": "audience", "reason": "CFOs",
                 "question": {"reason": "ladder", "channel": "email", "step": "audience", "campaign": "C1"}}]
    state = {"manager": {"state": {"step": 1, "sent": 300, "signal": 0}}}
    last = {"A": {"id": 1, "result": res(10, 0), "work_order": state}, "B": {"id": 2, "result": res(10, 0), "work_order": state}}
    c1 = manager.channel_week("email", last, answered, campaign="C1")
    c2 = manager.channel_week("email", last, answered, campaign="C2")
    expect("an answered audience change goes to that campaign's version B only",
           "CFOs" in c1["challenge"] and "CFOs" not in c2["challenge"])

    # the review per campaign; old ids (W1-EMAIL-A) still read the same
    data = review.numbers(reads.task_rows, 1, 2, 4)
    old = review.numbers([{"task_id": "W1-EMAIL-A", "agent": "Email Agent", "output_type": "emails",
                           "work_order": {"week_start": "2026-12-14"}, "result": {"results": res(40, 2)["results"]}}], 1, 2, 4)
    expect("review: per campaign, channel and version (C1 email B 3 replies; C2 email A 5); old W1-EMAIL-A ids still read",
           data["campaigns"]["C1"]["email"]["B"]["replied"] == 3 and data["campaigns"]["C2"]["email"]["A"]["replied"] == 5
           and data["channels"]["email"]["A"]["replied"] == 6 and old["channels"]["email"]["A"]["replied"] == 2
           and old["campaigns"] == {})
    seen = []

    def ask(schema, text, name):
        seen.append(text)
        return schema(cause="C1 email B got 3 replies.", next_step="Keep B.", campaigns=[
            {"campaign": "C1", "explanation": "B got 3 replies, A 1.", "change": "audience", "why": "0 interested."},
            {"campaign": "C2", "explanation": "A got 5 replies.", "change": "keep", "why": "A works."},
            {"campaign": "C9", "explanation": "x", "change": "keep", "why": "x"}])
    said = review.review(data, ask)
    expect("Monday review: the AI explains each campaign; audience / offer only proposed (a person decides), unknown "
           "campaigns dropped", [(c["campaign"], c["change"], c["needs_person"]) for c in said["campaigns"]]
           == [("C1", "audience", True), ("C2", "keep", False)] and "DATA.campaigns" in seen[0])
    bad = review.review(data, lambda schema, text, name: schema(cause="ok", next_step="ok", campaigns=[
        {"campaign": "C1", "explanation": "A 17% reply rate.", "change": "keep", "why": "ok"}]))
    expect("Monday review: an invented number in a campaign note rejects the text", bad["rejected"] == ["17"])
    summary = review.manager_summary(w2["add"], w2["notes"])
    expect("manager's note per campaign + channel ('C1 email'); the ladder note names the campaign",
           summary["channels"]["C1 email"]["winner"] == "B" and summary["channels"]["C2 email"]["winner"] == "A"
           and any(x.startswith("C1 email:") and "next approach" in x for x in summary["ladder"]))

