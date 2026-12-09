"""
weekly/targets.py  -  the month's two numbers: the target (interested leads) and the lead budget.

    month_plan_targets(customer)    master_agent: {suggested_target, lead_budget} from the realism check, added to the
                                    month plan the person approves; {} when WEEKLY_MODE is off or a sending source
                                    cannot be read (never suggested blind; the plan is never held up by it)
    approved(run_key)               the brain_targets row the platform saved on "yes" (sql/005), or None
    plan_with_targets(plan, run_key) orch/load.py: the plan saved in the run, with 'targets' copied in (the approved
                                    numbers, else the suggestion); a plan without a suggestion is returned unchanged
    run_targets(run, suggestion)    weekly/planner.py: run plan 'targets' -> brain_targets -> the suggestion (an active
                                    run that has no numbers plans with the suggestion)
"""

from weekly import caps, rates, weekly_mode

SELFTEST_PREFIX = "selftest-"
WEEKS = 4                # shortcut: the suggestion assumes 4 weeks; the planner shares the month by its real Mondays


def month_plan_targets(customer: str, read_facts=None, read_rates=None) -> dict:
    """FREE Supabase reads. {} = nothing to add (the month plan stays exactly as before)."""
    from orch.brain_log import write
    if not weekly_mode() or not customer or customer.startswith(SELFTEST_PREFIX):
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
        found = rates.suggest(read_rates(customer), caps.weekly_capacity(facts), WEEKS)
    except Exception as error:                                   # noqa: BLE001 -- a suggestion never stops a plan
        write("WARNING", f"weekly targets: no suggestion for {customer}", error=error)
        return {}
    return {"suggested_target": found["suggested_target"], "lead_budget": found["lead_budget"]}


def approved(run_key: str, db=None) -> dict | None:
    """The numbers approved for this run (brain_targets), or None. A read error RAISES (the caller decides)."""
    if db is None:
        from supabase_store import db
    rows = (db.table("brain_targets").select("target_interested, lead_budget, approved_by, approved_at")
              .eq("run_key", run_key).execute().data) or []
    return rows[0] if rows else None


def _approved(row: dict) -> dict:
    return {"target_interested": int(row["target_interested"]), "lead_budget": int(row["lead_budget"]),
            "source": "approved", "approved_by": row.get("approved_by")}


def plan_with_targets(plan: dict, run_key: str, read=None) -> dict:
    """The run's plan with 'targets'. Approved numbers unreadable -> the suggestion (logged); editable later."""
    from orch.brain_log import write
    if "suggested_target" not in plan:
        return plan
    try:
        row = (read or approved)(run_key)
    except Exception as error:                                   # noqa: BLE001 -- the numbers only size volume
        write("WARNING", f"weekly targets: brain_targets unreadable for {run_key}; the suggestion is used", error=error)
        row = None
    targets = _approved(row) if row else {"target_interested": int(plan["suggested_target"]),
                                          "lead_budget": int(plan.get("lead_budget") or 0), "source": "suggested"}
    return {**plan, "targets": targets}


def run_targets(run: dict, suggestion: dict, read=None) -> dict:
    """The numbers a run plans with. brain_targets unreadable -> the suggestion, and the source says so."""
    targets = (run.get("plan") or {}).get("targets")
    if targets:
        return targets
    try:
        row = (read or approved)(run["run_key"])
        note = "suggested: no numbers on the run"
    except Exception as error:                                   # noqa: BLE001
        row, note = None, f"suggested: brain_targets unreadable ({type(error).__name__})"
    if row:
        return _approved(row)
    return {"target_interested": suggestion["suggested_target"], "lead_budget": suggestion["lead_budget"],
            "source": note}
