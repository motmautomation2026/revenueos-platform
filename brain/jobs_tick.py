"""
jobs_tick.py  -  the host cron's entry (every 15 minutes, inside the worker container):

    python jobs_tick.py          every customer with a brain run OR a month plan marked realism_stale: 'jobs_tick.py
                                 one' in THAT customer's folder with its own settings (run_for.run_script, the
                                 worker's way; run_for.py is not changed)
    python jobs_tick.py one      one customer (CUSTOMER_KEY): brain_jobs tick, campaign_check jobs ONLY
                                 (a run_step job stays for run_for / a person), then weekly mode's week_tick
                                 (orch/week.py: this week's batch for this month's weekly run; no-op when planned),
                                 then campaigns.refresh_stale: realism + needs again after a credential was added /
                                 removed (code only, no LLM; unreadable facts keep the mark for the next tick)

Safe to overlap or to miss a run: jobs are claimed with a lease (brain_claim_jobs, FOR UPDATE SKIP LOCKED), a tick
stops starting jobs after 8 minutes, and a missed run is caught up by the next. Exit: 0 fine, 2 a job died,
1 a customer stopped. The last line starts with 'JOBS-CRON:'.
"""

import sys


def one() -> int:
    from brain_jobs.store import SupabaseJobs
    from brain_jobs.tick import tick
    from orch.week import week_tick
    from state_store import current_customer, lock_holder
    result = tick(current_customer(), SupabaseJobs(), only={"campaign_check"})
    print(result["summary"])
    code = 2 if result["counts"]["dead"] else 0
    try:                                       # weekly mode: this week's batch (no-op once planned / WEEKLY_MODE off)
        print(week_tick(current_customer(), lock_holder()))
    except Exception as error:                 # noqa: BLE001 -- the campaign checks above are kept; the next tick retries
        print(f"weekly: STOPPED: {error}")
        code = code or 1
    try:                                       # same-week call retries (no-op while CALL_RETRIES is off)
        from call_retry import retry_tick
        print(retry_tick(current_customer(), lock_holder()))
    except Exception as error:                 # noqa: BLE001 -- nothing was added; the next tick tries again
        print(f"call retries: STOPPED: {type(error).__name__}: {error}")
    try:
        from campaigns import refresh_stale
        print(refresh_stale(current_customer()))
    except Exception as error:                 # noqa: BLE001 -- the mark stays; the next tick tries again
        print(f"credentials: not recalculated yet ({type(error).__name__}: {error})")
    return code


def stale_customers(client) -> set[str]:
    """Customers with a month plan marked realism_stale (a credential changed), with or without a run yet."""
    try:
        rows = (client.table("revenueos_brain_requests").select("customer_key").eq("plan->>realism_stale", "true")
                .execute().data) or []
    except Exception:                          # noqa: BLE001 -- the marks wait for the next tick
        return set()
    return {row["customer_key"] for row in rows if row.get("customer_key")}


def every_customer(run=None, client=None) -> int:
    import run_for
    client = client or run_for.connect()
    keys = run_for.customers_with_runs(client) | stale_customers(client)
    projects = [p for p in run_for.read_projects(client) if p.get("brain_customer_key") in keys]
    run = run or run_for.run_script
    codes = [run("jobs_tick.py", ["one"], run_for.selection_of(p), client=client) for p in projects]
    print(f"JOBS-CRON: {len(projects)} customer(s) ticked, {sum(c == 2 for c in codes)} with a dead job, "
          f"{sum(c not in (0, 2) for c in codes)} stopped")
    return 1 if any(c not in (0, 2) for c in codes) else 2 if 2 in codes else 0


if __name__ == "__main__":
    sys.exit(one() if sys.argv[1:] == ["one"] else every_customer() if not sys.argv[1:] else (print(__doc__) or 1))
