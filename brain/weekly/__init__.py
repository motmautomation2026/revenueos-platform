"""weekly/: Phase B planning (rates from real results, every sending limit, the realism check, month targets, the
weekly planner). Only master_agent.py, campaigns.py, orch/load.py, orch/answer.py and orch/week.py import it (tools/baseline.py)."""

import os


def weekly_mode() -> bool:
    """The one emergency setting: brain env WEEKLY_MODE, on unless set to off / 0 / false / no (= today's behaviour)."""
    return (os.getenv("WEEKLY_MODE") or "on").strip().lower() not in {"off", "0", "false", "no"}
