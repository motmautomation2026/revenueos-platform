"""
weekly/targets.py  -  the month's two numbers: the lead budget and the target (interested leads).

    month_plan_targets(customer, plan) master_agent: {suggested_target, lead_budget, objectives} added to the month plan the person
                                    approves. lead budget = the plan's own contacts target; target = what that
                                    budget yields at the real rates, within capacity (rates.suggest). {} when
                                    WEEKLY_MODE is off, the plan has no contacts number, or a sending source cannot be
                                    read (never suggested blind; the plan is never held up by it)
    campaign_targets(plan)          master_agent (R2): a campaign plan's goal = the target, its contacts = the lead budget
    approved(run_key)               the brain_targets row the platform saved on "yes" (sql/005), or None
    plan_with_targets(plan, run_key) orch/load.py: the plan saved in the run, with 'targets' copied in (the approved
                                    numbers, else the suggestion); a plan without a suggestion is returned unchanged.
                                    A run whose plan has 'targets' is a weekly-mode run (weekly/planner.py).
"""

import re
from datetime import date

from state_store import target_number
from weekly import caps, rates, weekly_mode
from weekly.planner import mondays, staging, staging_label, week_start

SELFTEST_PREFIX = "selftest-"
OBJECTIVE_MARK = "Weekly mode:"
NUMBER = r"\d[\d,]*(?:\s*(?:-|–|—|to)\s*\d[\d,]*)?"
BETWEEN = r"(?=\s+(?:[\w&/-]+\s+){0,3}?"
LEAD_NOUN = r"(?:leads?|enquir(?:y|ies)|inquir(?:y|ies)|prospects?)"
LEADS = re.compile(r"\b" + NUMBER + r"(\s+(?:[\w&-]+\s+){0,3}?)(" + LEAD_NOUN + r"(?:/" + LEAD_NOUN + r")*)\b", re.I)
CONTACTS = re.compile(r"\b" + NUMBER + BETWEEN + r"(?:contacts?|people|decision[- ]makers?)\b)", re.I)
SINGULAR = {"leads": "lead", "enquiries": "enquiry", "inquiries": "inquiry", "prospects": "prospect"}


def lead_count(match: re.Match, target: int) -> str:
    """'10-12 qualified leads/enquiries' -> '1 qualified lead/enquiry' (singular for 1)."""
    nouns = match.group(2).split("/")
    if target == 1:
        nouns = [SINGULAR.get(n.lower(), n) for n in nouns]
    return f"{target}{match.group(1)}{'/'.join(nouns)}"


def objectives_with(objectives: list, target: int, budget: int) -> list[str]:
    """
    The plan's objectives with the weekly numbers: every lead count -> the target, every contacts count -> the lead
    budget, and one line from code first (replaced, never added twice). Code, not the LLM, so the numbers always match.
    """
    kept = [str(o) for o in objectives or [] if not str(o).startswith(OBJECTIVE_MARK)]
    fixed = [CONTACTS.sub(str(budget), LEADS.sub(lambda m: lead_count(m, target), o)) for o in kept]
    return [f"{OBJECTIVE_MARK} {target} interested lead{'' if target == 1 else 's'} this month from a lead budget of {budget} people, "
            f"sent in weekly batches"] + fixed


def contacts_budget(plan: dict) -> int:
    """The plan's own contacts target (all contacts tasks; the largest number in each target)."""
    return sum(target_number(str(t.get("target") or "")) or 0 for t in plan.get("tasks") or []
               if isinstance(t, dict) and t.get("output_type") == "contacts")


def weeks_left(today: date) -> int:
    """
    The Mondays still ahead in this month (at least 1).
    shortcut: master_agent does not know the plan's month, so it assumes the current one; the planner itself shares
    the month by the real Mondays of the run's month. Upgrade when the request's month reaches master_agent.
    """
    monday = week_start(today)
    return max(1, len([m for m in mondays(today) if m >= monday]))


def month_plan_targets(customer: str, plan: dict, read_facts=None, read_rates=None, today: date | None = None) -> dict:
    """FREE Supabase reads. {} = nothing to add (the month plan stays exactly as before)."""
    from orch.brain_log import write
    budget = contacts_budget(plan)
    if not weekly_mode() or not customer or customer.startswith(SELFTEST_PREFIX) or budget <= 0:
        return {}
    if read_facts is None:
        from weekly.facts import read_facts
    if read_rates is None:
        def read_rates(key):
            return rates.rates(rates.count(*rates.read(key)), key)
    try:
        facts, problems = read_facts(customer)
        missing = [p for p in problems if facts.get(p.split(":")[0]) is None]
        if missing:
            write("WARNING", f"weekly targets: no suggestion for {customer}, not suggested blind: {'; '.join(missing)}")
            return {}
        found = rates.suggest(read_rates(customer), caps.weekly_capacity(facts), budget,
                              weeks_left(today or date.today()))
    except Exception as error:                                   # noqa: BLE001 -- a suggestion never stops a plan
        write("WARNING", f"weekly targets: no suggestion for {customer}", error=error)
        return {}
    return {"suggested_target": found["suggested_target"], "lead_budget": found["lead_budget"],
            "objectives": objectives_with(plan.get("objectives"), found["suggested_target"], found["lead_budget"]),
            **({"staging": staging_label(staging())} if staging() else {})}


def campaign_targets(plan: dict) -> dict:
    """
    A campaign plan's numbers (master_agent): target = its goal, lead budget = its campaigns' contacts (code checked
    both against the caps). {} when WEEKLY_MODE is off: the plan is shown without editable numbers.
    """
    if not weekly_mode():
        return {}
    target, budget = int(plan["goal"]["target"]), contacts_budget(plan)
    return {"suggested_target": target, "lead_budget": budget,
            "objectives": objectives_with(plan.get("objectives"), target, budget),
            **({"staging": staging_label(staging())} if staging() else {})}


def approved(run_key: str, db=None) -> dict | None:
    """The numbers approved for this run (brain_targets), or None. A read error RAISES (the caller decides)."""
    if db is None:
        from supabase_store import db
    rows = (db.table("brain_targets").select("target_interested, lead_budget, approved_by, approved_at")
              .eq("run_key", run_key).execute().data) or []
    return rows[0] if rows else None


def plan_with_targets(plan: dict, run_key: str, read=None) -> dict:
    """The run's plan with 'targets'. Approved numbers unreadable -> the suggestion (logged)."""
    from orch.brain_log import write
    if "suggested_target" not in plan or not weekly_mode():
        return plan
    if read is None and run_key.startswith(SELFTEST_PREFIX):
        read = lambda key: None                                   # noqa: E731 -- selftest runs have no platform row
    try:
        row = (read or approved)(run_key)
    except Exception as error:                                   # noqa: BLE001 -- the numbers only size volume
        write("WARNING", f"weekly targets: brain_targets unreadable for {run_key}; the suggestion is used", error=error)
        row = None
    if row:
        targets = {"target_interested": int(row["target_interested"]), "lead_budget": int(row["lead_budget"]),
                   "source": "approved", "approved_by": row.get("approved_by")}
    else:
        targets = {"target_interested": int(plan["suggested_target"]), "lead_budget": int(plan.get("lead_budget") or 0),
                   "source": "suggested"}
    objectives = objectives_with(plan.get("objectives"), targets["target_interested"], targets["lead_budget"])
    if staging():
        targets["staging"] = staging_label(staging())             # the run says it: real prospects, small
    return {**plan, "targets": targets, "objectives": objectives}
