"""
weekly/planner.py  -  the Monday weekly batch. Round 2: DRY RUN ONLY. Nothing here writes, launches or buys.

For each active project (its newest running / waiting non-test run; test and selftest runs are ignored):

    week      the Monday on or after --today; W{n} = that run's n-th weekly batch (a batch already planned for that
              Monday is not planned again). The month's target is shared equally by the Mondays of the Monday's
              month (4 or 5 weeks).
    numbers   run_targets: run plan 'targets' -> brain_targets -> the realism suggestion (an active run with no
              numbers plans with the suggestion).
    sizes     rates.realism over caps.weekly_capacity (every sending limit, warm-up, holds; the lead budget left this
              month / weeks left caps every channel), + catch-up of earlier batches' shortfall, at most +30% and never
              above capacity. One batch gets every channel: contacts = the largest channel. Each channel runs 2
              versions on halves of the batch (split [0,2] / [1,2], variant A / B).
    tasks     W{n}-ACC (QuickICP accounts, 2 people a company) -> W{n}-CON (contacts) -> W{n}-EMAIL|CALL|WA-A|B, each
              a copy of the run's own work order of that kind (no copy to make = that channel is not added).
    switch    from SWITCH_FROM: the old plan's outreach tasks that never launched (pending / waiting / failed; no done
              'start' or 'approve' step) and their open decisions would be closed: "replaced by weekly batches".
              Launched campaigns keep running and tracking; human tasks are untouched; a running task is left alone.
              Nothing is closed unless the batch can be planned.
    guards    cooldown (people reached on any channel in 90 days) and do-not-contact counts: they are applied again
              when each campaign picks its people (runner_kit), always.
"""

import math
from datetime import date, timedelta
from types import SimpleNamespace

from weekly import caps, rates
from weekly.targets import run_targets

SWITCH_FROM = date(2026, 12, 14)          # the first Monday of weekly mode for every project
CLOSE_REASON = "replaced by weekly batches"
PEOPLE_PER_COMPANY = 2                    # runner_quickicp_contacts: people per company
ACTIVE = ("running", "waiting_human")
OUTREACH = {("Email Agent", "emails"): "email", ("Quickhowl", "calls"): "call", ("WhatsApp Agent", "messages"): "whatsapp"}
CODE = {"email": "EMAIL", "call": "CALL", "whatsapp": "WA"}
UNIT = {"email": "emails", "call": "calls", "whatsapp": "messages"}
NOT_LAUNCHED = ("pending", "waiting_human", "failed")
DNC_SCOPES = {"email": {"all", "email"}, "call": {"all", "phone"}, "whatsapp": {"all", "phone", "whatsapp"}}


# ---------------------------------------------------------------- weeks

def week_start(today: date) -> date:
    return today + timedelta(days=(7 - today.weekday()) % 7)


def mondays(monday: date) -> list[date]:
    first = monday.replace(day=1)
    day = first + timedelta(days=(7 - first.weekday()) % 7)
    out = []
    while day.month == monday.month:
        out.append(day)
        day += timedelta(days=7)
    return out


# ---------------------------------------------------------------- reads (all FREE, SELECT only)

class Reads:
    """The live reads. Selftests and snapshots pass an object with the same methods."""

    def customers(self) -> list[str]:
        from supabase_store import db
        return sorted({r["customer"] for r in db.table("brain_customer_runs").select("customer").execute().data or []})

    def runs(self, customer):
        from state_store import get_runs
        return get_runs(customer)

    def tasks(self, run_id):
        from state_store import get_tasks
        return get_tasks(run_id)

    def steps(self, task_row_id):
        from state_store import get_steps
        return get_steps(task_row_id)

    def decisions(self, run_id):
        from state_store import get_decisions
        return get_decisions(run_id)

    def targets(self, run_key):
        from weekly.targets import approved
        return approved(run_key)

    def facts(self, customer):
        from weekly.facts import read_facts
        return read_facts(customer)

    def rates(self, customer):
        return rates.rates(rates.count(*rates.read(customer)), customer)

    def reached(self, customer) -> set:
        """Person ids reached on any channel in 90 days (runner_kit's cooldown read). Unreadable -> raises."""
        from runner_kit import recently_contacted
        return recently_contacted(SimpleNamespace(run={"id": 0, "run_key": "", "customer": customer},
                                                  task={"task_id": ""}))

    def dnc(self, customer) -> list[dict]:
        from supabase_store import crm_dnc
        return crm_dnc(customer)


# ---------------------------------------------------------------- the plan

def launched(steps: list[dict]) -> bool:
    """A campaign started: calls / WhatsApp have a done 'start' step, email a done 'approve' (sending began)."""
    return any(s["status"] == "done" and s["step"] in ("start", "approve") for s in steps)


def switch_over(reads, runs: list[dict]) -> dict:
    """The old outreach tasks (and their open decisions) that would be closed; what stays and why."""
    close, keep, decisions, blocked = [], [], [], []
    for run in runs:
        tasks = reads.tasks(run["id"])
        old = [t for t in tasks if (t["agent"], t["output_type"]) in OUTREACH
               and not (t.get("work_order") or {}).get("week_start") and t["status"] not in ("done", "stopped")]
        closing = []
        for task in old:
            if task["status"] in NOT_LAUNCHED and not launched(reads.steps(task["id"])):
                closing.append(task)
            else:
                keep.append((run, task, "running now" if task["status"] == "running" else "already launched"))
        ids = {t["id"] for t in closing}
        decisions += [(run, d) for d in reads.decisions(run["id"]) if d["status"] == "open" and d["task_row_id"] in ids]
        names = {t["task_id"] for t in closing}
        blocked += [(run, t) for t in tasks if t["status"] not in ("done", "stopped")
                    and t not in closing and names & set(t.get("depends_on") or [])]
        close += [(run, t) for t in closing]
    return {"close": close, "keep": keep, "decisions": decisions, "blocked": blocked}


def template(tasks_by_run: list[list[dict]], agent: str, output: str) -> dict | None:
    """The newest work order of this kind (the run being planned first, then older runs)."""
    for tasks in tasks_by_run:
        found = [t for t in tasks if t["agent"] == agent and t["output_type"] == output]
        if found:
            return found[-1]["work_order"]
    return None


def work_order(base: dict, task_id: str, target: str, depends: list[str], week: int, monday: date, **extra) -> dict:
    wo = {k: v for k, v in base.items() if k not in ("split", "variant", "week_start")}
    return {**wo, "task_id": task_id, "work_order_id": f"WO-{task_id}", "target": target, "depends_on": depends,
            "week": week, "week_start": monday.isoformat(), **extra}


def behind(tasks: list[dict], channel: str, monday: date) -> int:
    """Earlier weekly batches' shortfall on this channel (planned - reached; a closed or stopped one reached 0)."""
    return sum(max(0, (t.get("target_number") or 0) - (t.get("achieved_number") or 0)) for t in tasks
               if OUTREACH.get((t["agent"], t["output_type"])) == channel
               and (t.get("work_order") or {}).get("week_start", "9999") < monday.isoformat())


def plan_customer(customer: str, reads, today: date) -> dict | None:
    """What the Monday batch would do for one project, or None if it has no active non-test run."""
    runs = sorted([r for r in reads.runs(customer) if not r.get("test_mode")], key=lambda r: r["id"])
    active = [r for r in runs if r["status"] in ACTIVE]
    if not active:
        return None
    run, monday = active[-1], week_start(today)
    weeks = mondays(monday)
    out = {"customer": customer, "run": run, "monday": monday, "weeks": len(weeks), "add": [], "notes": []}
    if monday < SWITCH_FROM:
        out["notes"].append(f"weekly mode starts {SWITCH_FROM}: nothing planned or closed before then")
        return out
    tasks = reads.tasks(run["id"])
    starts = sorted({(t.get("work_order") or {}).get("week_start") for t in tasks} - {None})
    if monday.isoformat() in starts:
        out["notes"].append(f"the batch for {monday} is already planned: nothing to add")
        return out
    n = len(starts) + 1

    facts, problems = reads.facts(customer)
    missing = [p for p in problems if facts.get(p.split(":")[0]) is None]
    if missing:
        out["notes"].append("NOT PLANNED (never blind), nothing closed: " + "; ".join(missing))
        return out
    my_rates = reads.rates(customer)
    full = caps.weekly_capacity(facts)
    targets = run_targets(run, rates.suggest(my_rates, full, len(weeks)), reads.targets)
    month = monday.strftime("%Y-%m")
    used = sum(t.get("achieved_number") or 0 for t in tasks if t["output_type"] == "contacts"
               and (t.get("work_order") or {}).get("week_start", "").startswith(month))
    weeks_left = len([m for m in weeks if m >= monday])
    leads_cap = max(0, targets["lead_budget"] - used) // weeks_left
    capacity = caps.weekly_capacity({**facts, "leads_per_week": leads_cap})
    sizes = rates.realism(targets["target_interested"], my_rates, capacity, len(weeks))["sends_per_week"]

    older = [reads.tasks(r["id"]) for r in reversed(runs) if r["id"] != run["id"]]
    channels = {}
    for (agent, output), channel in OUTREACH.items():
        base = sizes[channel]
        late = behind(tasks, channel, monday)
        extra = min(late, math.floor(base * caps.CATCH_UP), capacity[channel] - base) if base else 0
        size = base + max(extra, 0)
        source = template([tasks] + older, agent, output)
        if not size:
            out["notes"].append(f"{channel}: capacity 0 this week ({why_zero(facts, channel, leads_cap)}); not added")
        elif not source:
            out["notes"].append(f"{channel}: no {agent} work order in this project's plans to copy; not added")
        else:
            channels[channel] = {"size": size, "catch_up": max(extra, 0), "behind": late, "work_order": source,
                                 "agent": agent}
    out.update(targets=targets, used=used, leads_cap=leads_cap, rates=my_rates, per_day=caps.per_day(facts),
               capacity=full, n=n, facts=facts)
    if not channels:
        out["notes"].append("no channel can send this week: nothing added, nothing closed")
        return out

    week = weeks.index(monday) + 1
    leads = max(c["size"] for c in channels.values())
    acc, con = template([tasks] + older, "QuickICP", "accounts"), template([tasks] + older, "QuickICP", "contacts")
    if not (acc and con):
        out["notes"].append("no QuickICP accounts / contacts work order to copy: nothing added, nothing closed")
        return out
    ids = {"acc": f"W{n}-ACC", "con": f"W{n}-CON"}
    out["add"] = [work_order(acc, ids["acc"], f"{math.ceil(leads / PEOPLE_PER_COMPANY)} accounts", [], week, monday),
                  work_order(con, ids["con"], f"{leads} contacts", [ids["acc"]], week, monday)]
    for channel, c in channels.items():
        halves = {"A": math.ceil(c["size"] / 2), "B": c["size"] // 2}
        for index, (variant, count) in enumerate(halves.items()):
            if count:
                out["add"].append(work_order(c["work_order"], f"W{n}-{CODE[channel]}-{variant}",
                                             f"{count} {UNIT[channel]}", [ids["con"]], week, monday,
                                             split=[index, 2], variant=variant))
    out["channels"] = channels
    out["switch"] = switch_over(reads, active)
    out["guards"] = guard_counts(reads, customer)
    return out


def why_zero(facts: dict, channel: str, leads_cap: int) -> str:
    if leads_cap <= 0:
        return "lead budget used up"
    if channel == "email":
        return f"{len(facts.get('mailboxes') or [])} mailbox(es), none can send"
    if channel == "whatsapp":
        return f"{len(facts.get('phones') or [])} phone(s), none connected"
    return "calls off"


def guard_counts(reads, customer: str) -> dict:
    """Cooldown + do-not-contact sizes now. Unreadable = the campaigns would wait (CrmWait), never send blind."""
    out = {}
    try:
        out["reached_90d"] = len(reads.reached(customer))
    except Exception as error:                                   # noqa: BLE001
        out["reached_90d"] = f"unreadable ({type(error).__name__}): campaigns would wait"
    try:
        rows = reads.dnc(customer)
        out["dnc"] = {ch: sum(r.get("scope") in scopes for r in rows) for ch, scopes in DNC_SCOPES.items()}
    except Exception as error:                                   # noqa: BLE001
        out["dnc"] = f"unreadable ({type(error).__name__}): campaigns would wait"
    return out


# ---------------------------------------------------------------- report

def report(plan: dict) -> str:
    run, lines = plan["run"], []
    lines.append(f"== {plan['customer']}  run {run['run_key']} ({run['status']})  week of Mon {plan['monday']}"
                 + (f" = W{plan['n']}" if plan.get("n") else ""))
    if plan.get("targets"):
        t = plan["targets"]
        lines.append(f"   month {plan['monday']:%Y-%m}: target {t['target_interested']} interested, lead budget "
                     f"{t['lead_budget']} ({t['source']}); {plan['weeks']} weeks; used {plan['used']}; "
                     f"this week at most {plan['leads_cap']} people")
        per_day = plan["per_day"]
        lines.append("   caps: " + ", ".join(f"{ch} {per_day[ch]}/day = {plan['capacity'][ch]}/week"
                                             for ch in ("email", "call", "whatsapp"))
                     + "   rates: " + ", ".join(f"{ch} {plan['rates'][ch]['rate']:.2%} ({plan['rates'][ch]['sent']} sent)"
                                               for ch in ("email", "call", "whatsapp")))
    if plan["add"]:
        lines.append(f"   would ADD {len(plan['add'])} task(s):")
        for wo in plan["add"]:
            extra = f"  split {wo['split'][0]}/2" if "split" in wo else ""
            lines.append(f"     {wo['task_id']:<12} {wo['agent']:<15} {wo['target']:<14} after {','.join(wo['depends_on']) or '-'}{extra}")
        for channel, c in plan["channels"].items():
            used = c["size"] / plan["capacity"][channel] if plan["capacity"][channel] else 0
            lines.append(f"     {channel}: {c['size']} this week = {used:.0%} of capacity"
                         + (f" (catch-up +{c['catch_up']} of {c['behind']} behind)" if c["behind"] else ""))
        g = plan["guards"]
        dnc = g["dnc"] if isinstance(g["dnc"], str) else ", ".join(f"{k} {v}" for k, v in g["dnc"].items())
        lines.append(f"   guards: cooldown {g['reached_90d']} people reached in 90 days (left out when picked); "
                     f"do-not-contact {dnc}")
        s = plan["switch"]
        lines.append(f"   would CLOSE ({CLOSE_REASON}): "
                     + ("nothing" if not s["close"] else f"{len(s['close'])} task(s), {len(s['decisions'])} open decision(s)"))
        for r, t in s["close"]:
            lines.append(f"     {r['run_key']} {t['task_id']} {t['agent']}/{t['output_type']} ({t['status']})")
        for r, d in s["decisions"]:
            lines.append(f"     {r['run_key']} decision #{d['id']} {d['kind']}")
        for r, t, why in s["keep"]:
            lines.append(f"     kept: {r['run_key']} {t['task_id']} {t['agent']} ({why})")
        for r, t in s["blocked"]:
            lines.append(f"     blocked afterwards (untouched): {r['run_key']} {t['task_id']} {t['agent']}/{t['output_type']}")
    lines += [f"   note: {note}" for note in plan["notes"]]
    return "\n".join(lines)


def dry_run(customers: list[str] | None, today: date, reads=None) -> str:
    reads = reads or Reads()
    keys = customers or [c for c in reads.customers() if not c.startswith("selftest-")]
    plans = [p for p in (plan_customer(c, reads, today) for c in keys) if p]
    head = (f"WEEKLY PLAN (DRY RUN, nothing written) for the week of Mon {week_start(today)}: "
            f"{len(plans)} active project(s)")
    return "\n".join([head] + [report(p) for p in plans])
