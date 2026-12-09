"""
tools/backfill_results.py
=========================

DRY RUN ONLY: what the first campaign_monitor check after Phase A would put on old outreach tasks.
Reads the ledger and the CRM's 027 views (brain_results_campaign / brain_results_lead), prints per campaign
the real numbers and the guards that would open a campaign_health decision. Writes NOTHING, calls no LLM
(reply labels are left to the monitor) and no paid tool. Needs migration 027 applied.

    python tools/backfill_results.py [YYYY-MM]          # CUSTOMER_KEY from .env, all runs or one month

The real backfill is the monitor itself: a campaign its last check finished before results existed is
checked once more (find.campaigns), which saves the numbers and opens at most one campaign_health per task.
"""

import datetime
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def plan(found: list[dict], crm_results, now) -> list[str]:
    """One line per campaign: what would be saved / opened. crm_results(campaign) -> (counts, leads)."""
    from campaign_monitor import results
    lines = []
    for c in found:
        head = f"{c['run']['run_key']} {c['task']['task_id']} {c['kind']} {c['reference']}"
        if not c["tracked"]:
            lines.append(f"{head}: already has results and is finished -> unchanged")
        elif c["run"].get("test_mode") or not c.get("crm_ref"):
            lines.append(f"{head}: {'test run' if c['run'].get('test_mode') else 'no CRM reference'} -> no results")
        else:
            try:
                counts, leads = crm_results(c)
            except Exception as error:                                # noqa: BLE001 -- dry run: report, go on
                lines.append(f"{head}: CRM not readable ({type(error).__name__}) -> the monitor would wait")
                continue
            n = results.numbers(counts, leads, c, {})
            found_guards = results.guards(c, n, None, now)            # tool status guards need a live read: skipped
            lines.append(f"{head}: would save " + ", ".join(f"{k} {v}" for k, v in n.items() if v)
                         + (f"; would open campaign_health ({'; '.join(why for _, why in found_guards)})"
                            if found_guards else "; no guard"))
    return lines


def selftest() -> bool:
    now = datetime.datetime(2026, 12, 9, tzinfo=datetime.timezone.utc)
    base = {"run": {"run_key": "k-2026-11", "test_mode": False}, "task": {"task_id": "T5"}, "tracked": True,
            "launched_at": "2026-11-20T10:00:00+00:00"}
    found = [{**base, "kind": "email", "reference": "E1", "crm_channel": "email", "crm_ref": "e1"},
             {**base, "kind": "calls", "reference": "C1", "crm_channel": "call", "crm_ref": None},
             {**base, "kind": "email", "reference": "E2", "crm_channel": "email", "crm_ref": "e2", "tracked": False}]
    lines = plan(found, lambda c: ({"sent": 225, "bounced": 77, "replied": 0}, []), now)
    ok = ("would save sent 225, bounced 77" in lines[0] and "would open campaign_health (77 of 225 emails bounced"
          in lines[0] and "no CRM reference" in lines[1] and "unchanged" in lines[2])
    print("BACKFILL SELFTEST OK" if ok else f"BACKFILL SELFTEST FAILED: {lines}")
    return ok


def main(argv: list[str]) -> int:
    if argv[:1] == ["selftest"]:
        return 0 if selftest() else 1
    from campaign_monitor.find import campaigns
    from campaign_monitor.tools import RealTools
    from state_store import current_customer
    lines = plan(campaigns(current_customer(), argv[0] if argv else None), RealTools().crm_results,
                 datetime.datetime.now(datetime.timezone.utc))
    print("\n".join(lines) or "no outreach campaigns found")
    print(f"BACKFILL DRY RUN: {len(lines)} campaign(s), nothing written")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
