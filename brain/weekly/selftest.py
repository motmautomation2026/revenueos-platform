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

    print(f"\nweekly SELFTEST: {'OK' if not failures else 'FAILED'} ({len(failures)} failed)")
    return not failures
