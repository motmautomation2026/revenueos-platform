"""
weekly/planner.py  -  the weekly batch, as a PLAN (pure + FREE reads; nothing here writes, launches or buys).
orch/week.py applies it (live, behind WEEKLY_MODE): at month-run load (W1) and every week from the jobs cron.

Per project, only for its WEEKLY RUN: a running / waiting non-test run whose month = the Monday's month AND whose
month plan was approved in weekly mode (its plan has 'targets', copied at load by orch/load.py). Older runs get
nothing added and nothing closed here (a new month's load closes them: orch/load.py replace_older_runs).

    week      dry run: the Monday on or after --today; live: this week's Monday (the month is today's, so a month that
              starts mid-week gets its first week at load). W{n} = the run's n-th batch; a planned week is not
              planned again (its replacement is still finished: safe to repeat after a crash).
    budget    the run's approved lead budget; this week at most (budget - used) / weeks left. used = people of this
              run's contacts tasks (done: found; still to run: their target, reserved), the replaced ones excluded.
    sizes     every channel that can send gets the week's people, at most its weekly capacity (caps.weekly_capacity:
              limits, warm-up, holds, a calling account that is not set up); catch-up of earlier batches' shortfall
              at most +30%, within capacity and the budget left. Each channel: versions A + B on halves of one batch
              (split [0,2] / [1,2]).
    tasks     W{n}-ACC -> W{n}-CON -> W{n}-EMAIL|CALL|WA-A|B, copies of this project's own work orders of that kind.
    campaigns a campaign plan (R3): per campaign W{n}-C{k}-ACC -> W{n}-C{k}-CON -> W{n}-C{k}-EMAIL|CALL|WA-A|B, sized by
              that campaign's weekly_contacts / weekly_sends for this Monday (+ catch-up of its own shortfall, <= +30%);
              every channel's capacity is ONE pool shared by the campaigns pro rata (never over-books a mailbox /
              phone; email counts every connected mailbox), people pro rata within the week's lead budget.
    replace   the run's own tool tasks (accounts, contacts, outreach) that have not started (no done step; outreach:
              not launched) and their open decisions: "replaced by weekly batches"; tasks that depended on them are
              re-pointed to the matching W{n} tasks (never left blocked). Started ones keep running and count.
    guards    cooldown + do-not-contact counts; applied again when each campaign picks its people (runner_kit).
"""

import math
from datetime import date, timedelta
from types import SimpleNamespace

from weekly import caps, manager, rates
from weekly.facts import NOT_CHOSEN, WAITING

REPLACE_REASON = "replaced by weekly batches"
PEOPLE_PER_COMPANY = 2        # shortcut: a guess used until this project has >= RATIO_MIN_ACCOUNTS done accounts
RATIO_MIN_ACCOUNTS = 100      # fewer done accounts = too small a sample for a real ratio
MAX_ACCOUNTS_PER_PERSON = 1.5 # accounts never more than contacts x 1.5, whatever the ratio says
ACTIVE = ("running", "waiting_human")
OUTREACH = {("Email Agent", "emails"): "email", ("Quickhowl", "calls"): "call", ("WhatsApp Agent", "messages"): "whatsapp"}
QUICKICP = {("QuickICP", "accounts"): "acc", ("QuickICP", "contacts"): "con"}
CODE = {"email": "EMAIL", "call": "CALL", "whatsapp": "WA"}
UNIT = {"email": "emails", "call": "calls", "whatsapp": "messages"}
NOT_STARTED = ("pending", "waiting_human", "failed")
DNC_SCOPES = {"email": {"all", "email"}, "call": {"all", "phone"}, "whatsapp": {"all", "phone", "whatsapp"}}


# ---------------------------------------------------------------- weeks

def week_start(today: date) -> date:
    return today + timedelta(days=(7 - today.weekday()) % 7)


def mondays(day: date) -> list[date]:
    """Every Monday of day's month (4 or 5)."""
    first = day.replace(day=1)
    monday = first + timedelta(days=(7 - first.weekday()) % 7)
    out = []
    while monday.month == day.month:
        out.append(monday)
        monday += timedelta(days=7)
    return out


def run_month(run: dict) -> str:
    """'acme-2026-12-r2' -> '2026-12'."""
    return run["run_key"][len(run["customer"]) + 1:][:7]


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

def is_weekly(task: dict) -> bool:
    return bool((task.get("work_order") or {}).get("week_start"))


def started(task: dict, steps: list[dict]) -> bool:
    """Outreach: launched (a done 'start', or 'approve' for email). QuickICP: any done (paid) step."""
    if (task["agent"], task["output_type"]) in OUTREACH:
        return any(s["status"] == "done" and s["step"] in ("start", "approve") for s in steps)
    return any(s["status"] == "done" for s in steps)


def replaceable(reads, tasks: list[dict]) -> list[dict]:
    """The run's own tool tasks that have not started (running ones are left alone)."""
    return [t for t in tasks if not is_weekly(t) and t["status"] in NOT_STARTED
            and ((t["agent"], t["output_type"]) in OUTREACH or (t["agent"], t["output_type"]) in QUICKICP)
            and not started(t, reads.steps(t["id"]))]


def people_per_company(runs_tasks: list[list[dict]], minimum: int = RATIO_MIN_ACCOUNTS) -> tuple[float, str]:
    """This project's real people per company (done accounts + contacts of its non-test runs, from `minimum` done
    accounts on), else the guess. The month plan (campaigns.fill) passes minimum=1: any measured yield beats it."""
    accounts = contacts = 0
    for tasks in runs_tasks:
        done = {"acc": 0, "con": 0}
        for t in tasks:
            kind = QUICKICP.get((t["agent"], t["output_type"]))
            if kind and t["status"] == "done":
                done[kind] += t.get("achieved_number") or 0
        if done["acc"] and done["con"]:
            accounts, contacts = accounts + done["acc"], contacts + done["con"]
    if accounts >= max(1, minimum):
        return contacts / accounts, f"{contacts / accounts:.1f} people a company (real: {contacts} of {accounts})"
    return PEOPLE_PER_COMPANY, (f"{PEOPLE_PER_COMPANY} people a company (a guess: {accounts} done accounts, real "
                                f"from {max(1, minimum)})")


def accounts_for(leads: int, ratio: float) -> int:
    """Accounts to buy for this many people: by the ratio, never more than people x 1.5."""
    return min(math.ceil(leads / ratio), math.ceil(leads * MAX_ACCOUNTS_PER_PERSON))


def staging() -> dict | None:
    """The platform's Staging limits for this customer (run_for.py sets them; runner_kit.target_for applies them)."""
    import os
    found = {}
    for key, setting in (("companies", "STAGING_COMPANIES"), ("people", "STAGING_PEOPLE")):
        value = (os.getenv(setting) or "").strip()
        if value.isdigit() and int(value) > 0:
            found[key] = int(value)
    return found or None


def staging_label(limits: dict | None) -> str:
    if not limits:
        return ""
    return (f"STAGING: real prospects, max {limits.get('companies', 'any')} companies / "
            f"{limits.get('people', 'any')} people")


def template(tasks_by_run: list[list[dict]], agent: str, output: str) -> dict | None:
    """The newest work order of this kind (the run being planned first, then older runs); task-list plans only."""
    for tasks in tasks_by_run:
        found = [t for t in tasks if t["agent"] == agent and t["output_type"] == output]
        if found:
            return found[-1]["work_order"]
    return None


def campaign_of(task: dict) -> str | None:
    return ((task.get("work_order") or {}).get("campaign") or {}).get("id")


def plan_campaigns(tasks: list[dict]) -> list[dict]:
    """A campaign plan's own C{k} tasks: [{'id': 'C1', 'acc': wo, 'con': wo, 'email': wo, ...}] (ACC + CON needed)."""
    found: dict = {}
    for t in tasks:
        if not is_weekly(t) and campaign_of(t) and kind_of(t):
            found.setdefault(campaign_of(t), {})[kind_of(t)] = t["work_order"]
    return [{"id": cid, **kinds} for cid, kinds in found.items() if "acc" in kinds and "con" in kinds]


def this_week(values: list | None, starts: list[str], monday: date) -> int:
    """A plan's weekly number for this Monday: the list covers the plan's last len(values) Mondays (week_starts)."""
    values = [v if isinstance(v, int) and v > 0 else 0 for v in values or []]
    i = sum(s < monday.isoformat() for s in (starts[-len(values):] if values else starts))
    return values[i] if i < len(values) else 0


def scale(values: list[int], limit: int) -> list[int]:
    """Pro rata down (floor) to at most limit in total; unchanged when they fit (campaigns.scale, kept here: weekly
    may not import campaigns)."""
    total = sum(values)
    return values if total <= limit else [math.floor(v * max(0, limit) / total) for v in values]


def campaign_channels(camps: list[dict], chosen: list[str], capacity: dict, full: dict, room: int, tasks: list[dict],
                      monday: date, starts: list[str]) -> dict:
    """
    Every campaign x chosen channel: its plan's sends this week + catch-up of its own shortfall (<= +30%), then ONE pool
    per channel shared pro rata: at most the channel's weekly capacity (+ the catch-up, within full capacity and the
    budget left). -> {'C1-EMAIL': {channel, campaign, code, size, catch_up, behind, work_order}}.
    """
    out = {}
    for c in camps:
        for channel in OUTREACH.values():
            wo = c.get(channel)
            if not wo or channel not in chosen:
                continue
            want = this_week(wo.get("weekly_sends"), starts, monday)
            late = behind(tasks, channel, monday, c["id"])
            extra = min(late, math.floor(want * caps.CATCH_UP))
            out[f"{c['id']}-{CODE[channel]}"] = {"channel": channel, "campaign": c["id"], "code": f"{c['id']}-{CODE[channel]}",
                                                 "size": want + extra, "catch_up": extra, "behind": late, "work_order": wo}
    for channel in OUTREACH.values():
        mine = [e for e in out.values() if e["channel"] == channel]
        extras = sum(e["catch_up"] for e in mine)
        limit = capacity[channel] + max(0, min(extras, full[channel] - capacity[channel], room))
        for e, size in zip(mine, scale([e["size"] for e in mine], limit)):
            e["size"], e["catch_up"] = size, min(e["catch_up"], size)
    return out


def work_order(base: dict, task_id: str, target: str, depends: list[str], week: int, monday: date, **extra) -> dict:
    wo = {k: v for k, v in base.items() if k not in ("split", "variant", "week_start", "channels", "waiting",
                                                     *manager.MANAGER_KEYS)}
    return {**wo, "task_id": task_id, "work_order_id": f"WO-{task_id}", "target": target, "depends_on": depends,
            "week": week, "week_start": monday.isoformat(), **extra}


def behind(tasks: list[dict], channel: str, monday: date, campaign: str | None = None) -> int:
    """Earlier weekly batches' shortfall on this channel (planned - reached; a stopped one reached 0); campaign: its own."""
    return sum(max(0, (t.get("target_number") or 0) - (t.get("achieved_number") or 0)) for t in tasks
               if OUTREACH.get((t["agent"], t["output_type"])) == channel and is_weekly(t)
               and t["work_order"]["week_start"] < monday.isoformat() and (not campaign or campaign_of(t) == campaign))


def used_people(tasks: list[dict], replaced: set) -> int:
    """People this run's contacts tasks bought (done) or will buy (still to run); stopped / replaced: what they got."""
    return sum((t.get("achieved_number") or 0) if t["status"] in ("done", "stopped") else (t.get("target_number") or 0)
               for t in tasks if t["output_type"] == "contacts" and t["id"] not in replaced)


def weekly_run(customer: str, runs: list[dict], month_day: date) -> tuple[dict | None, str]:
    month = month_day.strftime("%Y-%m")
    active = [r for r in runs if r["status"] in ACTIVE]
    mine = [r for r in active if run_month(r) == month and (r.get("plan") or {}).get("targets")]
    if mine:                                               # a real run wins over a test run of the same month
        return max(mine, key=lambda r: (not r.get("test_mode"), r["id"])), ""
    others = ", ".join(f"{r['run_key']} ({run_month(r)})" for r in active) or "none"
    return None, f"nothing added, nothing closed: no {month} run approved in weekly mode (active runs: {others})"


def ids_of(tasks: list[dict]) -> dict:
    """W tasks by kind: {'acc': [...], 'con': [...], 'email': [...], ...}."""
    ids: dict = {}
    for t in tasks:
        kind = OUTREACH.get((t["agent"], t["output_type"])) or QUICKICP.get((t["agent"], t["output_type"]))
        if kind:
            ids.setdefault(kind, []).append(t["task_id"])
    return ids


def kind_of(task: dict) -> str | None:
    return OUTREACH.get((task["agent"], task["output_type"])) or QUICKICP.get((task["agent"], task["output_type"]))


def resolver(replaced: list[dict], ids: dict):
    """deps -> deps with every replaced task swapped for its W tasks (a kind with none this week: its own prerequisites)."""
    by_id = {t["task_id"]: t for t in replaced}
    # a campaign's task -> that campaign's W tasks only ((campaign, kind)); a task-list plan's -> the kind's
    key = lambda t: (campaign_of(t), kind_of(t)) if campaign_of(t) else kind_of(t)

    def resolve(deps: list[str], seen: frozenset = frozenset()) -> list[str]:
        out = []
        for d in deps:
            if d not in by_id:
                out.append(d)
            elif ids.get(key(by_id[d])):
                out += ids[key(by_id[d])]
            elif d not in seen:
                out += resolve(by_id[d].get("depends_on") or [], seen | {d})
        return list(dict.fromkeys(out))
    return resolve


LIST_AGENTS = ("CAM", "Human")


def list_gates(tasks: list[dict]) -> list[dict]:
    """
    The plan's own list approval: a CAM / human step that an accounts or contacts task feeds into and that outreach
    waits for (e.g. CAM: the client approves the target data). Plans differ in order (contacts before accounts too).
    """
    lists = {t["task_id"] for t in tasks if kind_of(t) in ("acc", "con")}
    deps = {t["task_id"]: t.get("depends_on") or [] for t in tasks}
    reach, todo = set(), [t["task_id"] for t in tasks if kind_of(t) in CODE]
    while todo:
        for d in deps.get(todo.pop(), []):
            if d not in reach:
                reach.add(d)
                todo.append(d)
    return [t for t in tasks if not is_weekly(t) and not kind_of(t) and t["agent"].startswith(LIST_AGENTS)
            and t["task_id"] in reach and set(t.get("depends_on") or []) & lists]


def inherit_gates(add: list[dict], tasks: list[dict], replaced: list[dict], ids: dict, n: int, week: int,
                  monday: date) -> list[dict]:
    """
    W1: W1-ACC / W1-CON wait for every prerequisite of the replaced accounts + contacts tasks, W1 outreach for every
    prerequisite of the replaced outreach tasks (content, training, readiness, approvals) AND directly for the plan's
    list approval; never for a replaced or W task (the W order is accounts -> contacts -> outreach, whatever the plan's
    order). W2+: last week's prerequisites (approved content / training are not asked again) and never the plan's
    list approval (decision 2026-12-10: no weekly human list check; the automatic list clean, list_clean.py, runs
    before every launch instead). Returns the tasks to add besides the batch: none.
    """
    resolve, prev = resolver(replaced, ids), f"W{n - 1}-"
    own_ids = {w for ws in ids.values() for w in ws}
    last = {t["task_id"]: t.get("depends_on") or [] for t in tasks if t["task_id"].startswith(prev) and is_weekly(t)}
    gates = list_gates(tasks)
    for wo in add:
        kind = kind_of(wo)
        if n > 1:
            old = last.get(prev + wo["task_id"].split("-", 1)[1])
            if old is None:                       # new this week: outreach waits for what last week's outreach did
                old = [d for t, deps in last.items() if set(t.split("-")) & set(CODE.values())
                       for d in deps if not d.startswith(prev)] if kind in CODE else []
            deps = [f"W{n}-" + d[len(prev):] if d.startswith(prev) else d for d in old]
        else:
            group = ("acc", "con") if kind in ("acc", "con") else tuple(CODE)
            mine = [t for t in replaced if kind_of(t) in group]
            deps = [d for d in resolve([d for t in mine for d in t.get("depends_on") or []]) if d not in own_ids]
            if kind in CODE:
                deps += [g["task_id"] for g in gates]
        wo["depends_on"] = list(dict.fromkeys(d for d in wo["depends_on"] + deps if d not in ids.get(kind, [])))
    return []


def plan_customer(customer: str, reads, today: date, live: bool = False, run: dict | None = None) -> dict | None:
    """
    What this week's batch does for one project, or None if it has no active run. live: this week's Monday and today's
    month; run: the weekly run to plan (at load, while it is still 'planning'). A test-mode run is planned the same
    way (its sends go to test recipients only, as test mode already does); only non-test runs give templates / ratios.
    """
    runs = sorted(reads.runs(customer), key=lambda r: r["id"])
    if not run and not any(r["status"] in ACTIVE for r in runs):
        return None
    monday = today - timedelta(days=today.weekday()) if live else week_start(today)
    month_day = today if live else monday
    if run:
        ok = run_month(run) == month_day.strftime("%Y-%m") and (run.get("plan") or {}).get("targets")
        why = "" if ok else f"{run['run_key']} is not this month's run approved in weekly mode"
        run = run if ok else None
    else:
        run, why = weekly_run(customer, runs, month_day)
    out = {"customer": customer, "run": run or [r for r in runs if r["status"] in ACTIVE][-1], "monday": monday,
           "add": [], "notes": [why] if why else []}
    if not run:
        return out
    tasks = reads.tasks(run["id"])
    starts = sorted({t["work_order"]["week_start"] for t in tasks if is_weekly(t)})
    if monday.isoformat() in starts:
        out["notes"].append(f"the batch for {monday} is already planned: nothing to add")
        mine = [t for t in tasks if is_weekly(t) and t["work_order"]["week_start"] == monday.isoformat()]
        out["replace"] = replacement(reads, run, tasks, replaceable(reads, tasks), ids_of(mine))
        return out
    later = [m for m in mondays(month_day) if m > monday]
    n, weeks_left, week = len(starts) + 1, 1 + len(later), 1 + len([m for m in mondays(month_day) if m < monday])

    facts, problems = reads.facts(customer)
    missing = [p for p in problems if facts.get(p.split(":")[0]) is None]
    if missing:
        out["notes"].append("NOT PLANNED (never blind), nothing closed: " + "; ".join(missing))
        return out
    replaced = replaceable(reads, tasks)
    decisions = reads.decisions(run["id"])
    targets, changed = manager.target_updates(decisions, run["plan"]["targets"])   # answered budget / lower_target
    out["notes"] += changed
    if changed:
        out["targets_update"] = targets
    camps = plan_campaigns(tasks)
    full = caps.weekly_capacity(facts)
    used = used_people(tasks, {t["id"] for t in replaced})
    left = max(0, targets["lead_budget"] - used)
    leads_cap = left // weeks_left
    capacity = caps.weekly_capacity({**facts, "leads_per_week": leads_cap})
    older = [reads.tasks(r["id"]) for r in reversed(runs) if r["id"] != run["id"] and not r.get("test_mode")]
    out.update(targets=targets, used=used, leads_cap=leads_cap, weeks=weeks_left, n=n, capacity=full,
               per_day=caps.per_day(facts), rates=reads.rates(customer))
    if facts.get("calls_account") and not facts["calls_account"].get("caller_line") and "call" not in (facts.get("off") or {}):
        out["notes"].append("calls: no own caller line set up; the tool dials from its default line")

    unchosen = {c for c, why in (facts.get("off") or {}).items() if why == NOT_CHOSEN}
    chosen = [c for c in OUTREACH.values() if c not in unchosen]
    channels, room = {}, left - leads_cap
    if camps:
        starts = (run.get("plan") or {}).get("week_starts") or [m.isoformat() for m in mondays(month_day)]
        channels = campaign_channels(camps, chosen, capacity, full, room, tasks, monday, starts)
        for key, c in list(channels.items()):
            if not c["size"]:
                del channels[key]
                out["notes"].append(f"{key}: 0 this week ("
                                    + (why_zero(facts, c["channel"], leads_cap) if not capacity[c["channel"]]
                                       else "the plan sends none this week") + "); not added")
        acc = con = True
    else:
        for (agent, output), channel in OUTREACH.items():
            base = capacity[channel]
            late = behind(tasks, channel, monday)
            extra = max(0, min(late, math.floor(base * caps.CATCH_UP), full[channel] - base, room)) if base else 0
            source = template([tasks] + older, agent, output)
            if not base:
                out["notes"].append(f"{channel}: capacity 0 this week ({why_zero(facts, channel, leads_cap)}); not added")
            elif not source:
                out["notes"].append(f"{channel}: no {agent} work order in this project's plans to copy; not added")
            else:
                channels[channel] = {"size": base + extra, "catch_up": extra, "behind": late, "work_order": source}
        acc, con = template([tasks] + older, "QuickICP", "accounts"), template([tasks] + older, "QuickICP", "contacts")
    if not channels or not (acc and con):
        # The plan's never-started tasks of a channel the customer did not choose are replaced anyway (they pass on
        # their own prerequisites), so they never run and never block the run.
        dropped = [t for t in replaced if kind_of(t) in unchosen]
        out["notes"].append("no channel can send this week, or no QuickICP work order to copy: nothing added, "
                            + (f"only the not-chosen channels' tasks replaced" if dropped else "nothing replaced"))
        if dropped:
            out["replace"] = replacement(reads, run, tasks, dropped, {})
        return out
    out["ask"] = manage(out, channels, tasks, decisions, n, monday, capacity, full, room, alone=len(chosen) == 1)

    ratio, ratio_note = people_per_company([tasks] + older)
    limits = staging()
    audience = manager.audience_offer(decisions).get("audience")      # the manager's answered audience change
    who = {"audience": audience} if audience else {}
    narrowed = {"channels": chosen} if unchosen else {}   # the choice, for paid lookups + the list clean; only if narrowed
    if camps:
        ids = campaign_batches(out, camps, channels, starts, monday, n, week, leads_cap, room, ratio, limits, who, narrowed)
    else:
        if limits and limits.get("people"):              # Staging: the tools never fetch more; the plan says so too
            for c in channels.values():
                c["size"] = min(c["size"], limits["people"])
        leads = max(c["size"] for c in channels.values())
        accounts = accounts_for(leads, ratio)
        if limits:
            accounts = min(accounts, limits.get("companies", accounts))
        ids = {"acc": [f"W{n}-ACC"], "con": [f"W{n}-CON"]}
        out["add"] = [work_order(acc, ids["acc"][0], f"{accounts} accounts", [], week, monday, **who),
                      work_order(con, ids["con"][0], f"{leads} contacts", ids["acc"], week, monday, **who, **narrowed)]
        for channel, c in channels.items():
            outreach(out["add"], ids, c, CODE[channel], channel, ids["con"], n, week, monday, narrowed)
    if limits:
        out["notes"].append(staging_label(limits))
    out["add"] += inherit_gates(out["add"], tasks, replaced, ids, n, week, monday)
    out["notes"].append(ratio_note)
    out["channels"] = channels
    out["replace"] = replacement(reads, run, tasks, replaced, ids)
    out["guards"] = guard_counts(reads, customer)
    return out


def outreach(add: list[dict], ids: dict, c: dict, code: str, channel: str, after: list[str], n: int, week: int,
             monday: date, narrowed: dict) -> None:
    """Versions A + B on halves of one batch (split [0,2] / [1,2]), after the contacts task."""
    for index, (variant, count) in enumerate({"A": math.ceil(c["size"] / 2), "B": c["size"] // 2}.items()):
        if count:
            task_id = f"W{n}-{code}-{variant}"
            ids.setdefault(channel, []).append(task_id)
            if c.get("campaign"):
                ids.setdefault((c["campaign"], channel), []).append(task_id)
            add.append(work_order(c["work_order"], task_id, f"{count} {UNIT[channel]}", after, week, monday,
                                  split=[index, 2], variant=variant, **c["versions"][variant], **narrowed))


def campaign_batches(out: dict, camps: list[dict], channels: dict, starts: list[str], monday: date, n: int, week: int,
                     leads_cap: int, room: int, ratio: float, limits: dict | None, who: dict, narrowed: dict) -> dict:
    """
    Per campaign: people = its plan's weekly_contacts this Monday, at least its biggest send; every campaign's people
    share the week's lead budget pro rata (+ the catch-up, within the budget left; Staging: its people / companies);
    sends never above the campaign's people. W{n}-C{k}-ACC -> W{n}-C{k}-CON -> its versions. Returns the W ids.
    """
    mine = lambda cid: [c for c in channels.values() if c["campaign"] == cid]
    want = [max([this_week(c["con"].get("weekly_contacts"), starts, monday)] + [e["size"] for e in mine(c["id"])])
            for c in camps]
    limit = leads_cap + max(0, min(room, sum(e["catch_up"] for e in channels.values())))
    people = scale(want, min(limit, (limits or {}).get("people") or limit))
    # A month plan that sized its accounts (weekly_accounts, campaigns.fill) keeps its people per company.
    planned = [sum(c["con"].get("weekly_contacts") or []) / sum(c["acc"]["weekly_accounts"])
               if sum(c["acc"].get("weekly_accounts") or []) else ratio for c in camps]
    companies = scale([accounts_for(p, r) for p, r in zip(people, planned)], (limits or {}).get("companies") or 10 ** 9)
    ids: dict = {}
    for c, leads, accounts in zip(camps, people, companies):
        cid = c["id"]
        if not leads:
            for e in mine(cid):
                e["size"] = 0
            continue
        acc, con = f"W{n}-{cid}-ACC", f"W{n}-{cid}-CON"
        for kind, task_id in (("acc", acc), ("con", con)):
            ids.setdefault(kind, []).append(task_id)
            ids[(cid, kind)] = [task_id]
        out["add"] += [work_order(c["acc"], acc, f"{max(1, accounts)} accounts", [], week, monday, **who),
                       work_order(c["con"], con, f"{leads} contacts", [acc], week, monday, **who, **narrowed)]
        for e in mine(cid):
            e["size"] = min(e["size"], leads)
            outreach(out["add"], ids, e, e["code"], e["channel"], [con], n, week, monday, narrowed)
    return ids


def manage(out: dict, channels: dict, tasks: list[dict], decisions: list[dict], n: int, monday: date,
           capacity: dict, full: dict, room: int, alone: bool = False) -> list[dict]:
    """
    The manager's rules (weekly/manager.py) on this week's channels: last week's winner -> A (its content copied),
    a challenger B, the change-approach ladder, then the early warning. Sets channels[ch]['versions'] and sizes;
    returns the manager_change decisions to open (a person decides; never a stop-channel option).
    """
    by_id = {t["task_id"]: t for t in tasks if is_weekly(t)}
    is_open = lambda reason, ch=None, cid=None: any(
        d["kind"] == "manager_change" and d["status"] == "open" and (d.get("question") or {}).get("reason") == reason
        and (d.get("question") or {}).get("channel") == ch and (d.get("question") or {}).get("campaign") == cid
        for d in decisions)
    offer, ask = manager.audience_offer(decisions).get("offer"), []
    for key, c in channels.items():
        channel, code, cid = c.get("channel", key), c.get("code", CODE.get(key)), c.get("campaign")
        label = f"{cid} {channel}" if cid else channel
        last = {v: by_id.get(f"W{n - 1}-{code}-{v}") for v in ("A", "B")}
        last = {v: t for v, t in last.items() if t}
        a, b = {}, {"challenge": manager.CHALLENGE[None]}
        messages = c["work_order"].get("messages") or {}
        if not last and messages.get("A") and messages.get("B"):      # a campaign's first week: its messages A / B
            a, b = ({"approach": messages["A"].get("angle")},
                    {"challenge": f"Version B uses the campaign's message B: {messages['B'].get('angle')}"})
        if last:
            m = manager.channel_week(channel, last, decisions, alone=alone, campaign=cid)
            state = {"state": m["state"], "winner": m["winner"], "why": m["why"]}
            a = {"manager": state, **({"content_from": m["content_from"]} if m["content_from"] else {}),
                 **({"approach": m["approach"]} if m["approach"] else {})}
            b = {"manager": state, "challenge": m["challenge"], **({"timing": m["timing"]} if m["timing"] else {})}
            out["notes"] += [f"{label}: W{n - 1} {m['why']} -> W{n}-{code}-A copies it"] + [
                f"{cid} {x}" if cid else x for x in m["notes"]]
            c["size"] = manager.shifted(c["size"], m["share"])
            if m["share"] < 1:
                out["notes"].append(f"{label}: volume shifted to the other channels, {c['size']} this week "
                                    f"(at least {rates.MIN_WEEK})")
            if m["ask"] and not is_open("ladder", channel, cid):
                row = (last.get("A") or last.get("B"))["id"]
                ask.append({"task_row_id": row, "question": manager.ladder_question(channel, m["ask"], monday,
                                                                                     f"W{n - 1}-{code}", cid)})
        if offer:
            b["challenge"] = f"Version B tests this OFFER chosen by the manager: {offer}"
        c["versions"] = {"A": a, "B": b}

    target, r = (out["targets"].get("target_interested") or 0), out["rates"]
    if not target:
        return ask
    so_far = manager.interested_so_far(tasks, OUTREACH)
    used = lambda: {ch: sum(c["size"] for k, c in channels.items() if c.get("channel", k) == ch)
                    for ch in {c.get("channel", k) for k, c in channels.items()}}
    base = {ch: capacity[ch] for ch in used()}
    before = manager.forecast(so_far, used(), base, out["weeks"], r)
    if before >= manager.WARNING * target:
        return ask
    for key, c in channels.items():                  # 1. raise volume inside the caps: catch-up without the +30% limit
        ch = c.get("channel", key)
        lift = max(0, min(c["behind"] - c["catch_up"], full[ch] - used()[ch], room))
        c["size"] += lift
        c["catch_up"] += lift
    after = manager.forecast(so_far, used(), base, out["weeks"], r)
    out["notes"].append(f"early warning: forecast {before:.1f} of {target} interested (< {manager.WARNING:.0%}); "
                        f"volume raised inside the caps -> {after:.1f}")
    if after < manager.WARNING * target and not is_open("forecast"):
        ask.append({"task_row_id": None, "question": manager.forecast_question(target, so_far, before, after, monday,
                                                                                    out["targets"].get("lead_budget") or 0)})
    return ask


def replacement(reads, run: dict, tasks: list[dict], replaced: list[dict], ids: dict) -> dict:
    """The replaced tasks, their open decisions, and every task re-pointed from them to the W{n} tasks."""
    kind, resolve = {t["task_id"]: kind_of(t) for t in replaced}, resolver(replaced, ids)
    rows = {t["id"] for t in replaced}
    decisions = [d for d in reads.decisions(run["id"]) if d["status"] == "open" and d["task_row_id"] in rows]
    gates, repoint = {g["task_id"] for g in list_gates(tasks)}, []
    for t in tasks:
        deps = t.get("depends_on") or []
        if t["status"] in ("done", "stopped") or t["task_id"] in kind or not set(deps) & kind.keys():
            continue
        if t["task_id"] in gates and ids.get("con"):          # the list approval approves the finished list
            deps = [ids["con"][0] if kind.get(d) in ("acc", "con") else d for d in deps]
        repoint.append((t, t.get("depends_on") or [], resolve(deps)))
    return {"tasks": replaced, "decisions": decisions, "repoint": repoint}


def why_zero(facts: dict, channel: str, leads_cap: int) -> str:
    if (facts.get("off") or {}).get(channel) == NOT_CHOSEN:
        return NOT_CHOSEN
    if leads_cap <= 0:
        return "lead budget used up"
    if channel == "email":
        boxes = len(facts.get("mailboxes") or [])
        return f"{boxes} mailbox(es), none can send" if boxes else WAITING["email"]
    if channel == "whatsapp":
        phones = len(facts.get("phones") or [])
        return f"{phones} phone(s), none connected" if phones else WAITING["whatsapp"]
    return f"{WAITING['call']}: {(facts.get('off') or {}).get(channel) or 'calls off'}"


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
        t, per_day = plan["targets"], plan["per_day"]
        lines.append(f"   month {plan['monday']:%Y-%m}: lead budget {t['lead_budget']}, target {t['target_interested']} "
                     f"interested ({t['source']}); {plan['weeks']} week(s) left; used {plan['used']}; "
                     f"this week at most {plan['leads_cap']} people")
        lines.append("   caps: " + ", ".join(f"{ch} {per_day[ch]}/day = {plan['capacity'][ch]}/week"
                                             for ch in ("email", "call", "whatsapp"))
                     + "   rates: " + ", ".join(f"{ch} {plan['rates'][ch]['rate']:.2%} ({plan['rates'][ch]['sent']} sent)"
                                               for ch in ("email", "call", "whatsapp")))
    if plan["add"]:
        lines.append(f"   would ADD {len(plan['add'])} task(s):")
        for wo in plan["add"]:
            extra = f"  split {wo['split'][0]}/2" if "split" in wo else ""
            lines.append(f"     {wo['task_id']:<15} {wo['agent']:<15} {wo['target']:<14} "
                         f"after {','.join(wo['depends_on']) or '-'}{extra}")
        for key, c in plan["channels"].items():
            cap = plan["capacity"][c.get("channel", key)]
            share = c["size"] / cap if cap else 0
            lines.append(f"     {key}: {c['size']} this week = {share:.0%} of {c.get('channel', key)} capacity"
                         + (f" (catch-up +{c['catch_up']} of {c['behind']} behind)" if c["behind"] else ""))
        g = plan["guards"]
        dnc = g["dnc"] if isinstance(g["dnc"], str) else ", ".join(f"{k} {v}" for k, v in g["dnc"].items())
        lines.append(f"   guards: cooldown {g['reached_90d']} people reached in 90 days (left out when picked); "
                     f"do-not-contact {dnc}")
        r = plan["replace"]
        lines.append(f"   would REPLACE ({REPLACE_REASON}): "
                     + (f"{len(r['tasks'])} task(s), {len(r['decisions'])} open decision(s)" if r["tasks"] else "nothing"))
        lines += [f"     {t['task_id']} {t['agent']}/{t['output_type']} ({t['status']})" for t in r["tasks"]]
        lines += [f"     decision #{d['id']} {d['kind']}" for d in r["decisions"]]
        lines += [f"     re-point {t['task_id']} {t['agent']}: after {','.join(old)} -> after {','.join(new) or '-'}"
                  for t, old, new in r["repoint"]]
    lines += [f"   note: {note}" for note in plan["notes"]]
    return "\n".join(lines)


def dry_run(customers: list[str] | None, today: date, reads=None) -> str:
    reads = reads or Reads()
    keys = customers or [c for c in reads.customers() if not c.startswith("selftest-")]
    plans = [p for p in (plan_customer(c, reads, today) for c in keys) if p]
    head = (f"WEEKLY PLAN (DRY RUN, nothing written) for the week of Mon {week_start(today)}: "
            f"{len(plans)} active project(s)")
    return "\n".join([head] + [report(p) for p in plans])
