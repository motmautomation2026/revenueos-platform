"""
weekly/cli.py  -  the commands (FREE Supabase reads only; no LLM, no tool, nothing written):

    python -m weekly rates [<customer>]                                  rates per channel (one customer + pooled)
    python -m weekly realism <customer> --target N [--leads-month N] [--weeks 4]
                             [--mailboxes D[,D]] [--phones D[,D]] [--call-seconds A,G]
                                                                         facts are read automatically (weekly/facts.py);
                                                                         a flag replaces that source (tests): D = age in
                                                                         days, 'hold' / 'paused' = sends 0;
                                                                         A,G = attempt and gap seconds
    python -m weekly selftest                                            fakes only: no network
"""

import json
import sys

USAGE = __doc__.split("\n\n", 1)[1].rstrip()


def _ages(text: str, off: str) -> list[dict]:
    """'14,hold' -> [{'age_days': 14}, {'age_days': 0, off: True}]; '' -> []."""
    return [{"age_days": 0, off: True} if part == off else {"age_days": int(part)}
            for part in (text or "").split(",") if part]


def realism_command(customer: str, args: list[str]) -> dict:
    from quickicp import ToolError
    from weekly import caps, rates
    from weekly.facts import read_facts
    flags = dict(zip(args[::2], args[1::2]))
    facts, problems = read_facts(customer)
    if "--mailboxes" in flags:
        facts["mailboxes"] = _ages(flags["--mailboxes"], "hold")
    if "--phones" in flags:
        facts["phones"] = _ages(flags["--phones"], "paused")
    if "--call-seconds" in flags:
        attempt, gap = (int(x) for x in flags["--call-seconds"].split(","))
        facts["calls"] = {"call_attempt_seconds": attempt, "call_gap_seconds": gap}
    missing = [p for p in problems if facts.get(p.split(":")[0]) is None]
    if missing:
        raise ToolError("STOPPED: sending facts unreadable, not planned blind: " + "; ".join(missing)
                        + ". Pass that source as a flag to override.")
    weeks = int(flags.get("--weeks", 4))
    if "--leads-month" in flags:
        facts["leads_per_week"] = int(flags["--leads-month"]) // weeks
    counts = rates.count(*rates.read(customer))
    mine = rates.rates(counts, customer)
    capacity = caps.weekly_capacity(facts)
    plan = rates.realism(int(flags["--target"]), mine, capacity, weeks)
    return {"customer": customer, "facts": facts, "rates": mine, "per_day": caps.per_day(facts),
            "capacity_per_week": capacity, **plan}


def main() -> None:
    args = sys.argv[1:]
    command = args[0] if args else ""
    if command == "selftest" and len(args) == 1:
        from weekly.selftest import selftest
        sys.exit(0 if selftest() else 1)
    elif command == "rates" and len(args) <= 2:
        from weekly import rates
        counts = rates.count(*rates.read(args[1] if len(args) == 2 else None))
        out = {"pooled": rates.rates(counts)}
        if len(args) == 2:
            out[args[1]] = rates.rates(counts, args[1])
        print(json.dumps(out, indent=2))
    elif command == "realism" and len(args) >= 4 and "--target" in args:
        from quickicp import ToolError
        try:
            print(json.dumps(realism_command(args[1], args[2:]), indent=2, default=str))
        except ToolError as error:
            print(error)
            sys.exit(1)
    else:
        print("Usage:\n" + USAGE)
        sys.exit(1)
