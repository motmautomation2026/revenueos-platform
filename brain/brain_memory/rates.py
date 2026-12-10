"""
brain_memory/rates.py  -  what really happened to the outreach, from the numbers campaign_monitor keeps on each task's
result (results, labels, notable leads). Code only, read-only, no LLM.

    summarize(tasks, industry_of)  one run (or many runs' tasks together):
        channels    per channel: sent, replied, answered, interested, warm (a 'not_now' label or a callback), rate
        versions    per channel and version (work order 'variant' A / B): the same numbers
        winners     per channel, the version that worked (the weekly winner rule): by interested only if A + B have
                    >= 5 interested together, else by replies (email / WhatsApp) or answered calls; a tie = none
        industries  per prospect company industry (QuickICP) and channel: sent + interested, matched by person id
    customer_rates(key, reads)          every REAL run of one customer (test runs left out: their sends reach our
                                        own inboxes / phones, so their numbers say nothing)
    industry_rates(keys, reads)         the same industries summed over many customers (what worked per industry)
"""

OUTREACH = {("Email Agent", "emails"): "email", ("Quickhowl", "calls"): "call", ("WhatsApp Agent", "messages"): "whatsapp"}
COUNTS = ("sent", "replied", "answered", "interested", "warm")
MIN_INTERESTED = 5            # the weekly winner rule: fewer interested in A + B together = judged by replies / answers
WARM_LABELS = {"not_now"}


def channel_of(task: dict) -> str | None:
    return OUTREACH.get((task.get("agent"), task.get("output_type")))


def task_counts(task: dict) -> dict:
    """One outreach task's numbers: the CRM's counts (results) + warm from its reply / call labels."""
    result = task.get("result") or {}
    n = result.get("results") or {}
    labels = [v.get("label") for v in (result.get("labels") or {}).values() if isinstance(v, dict)]
    return {"sent": n.get("sent", 0) or 0, "replied": n.get("replied", 0) or 0, "answered": n.get("answered", 0) or 0,
            "interested": n.get("interested", 0) or 0, "warm": sum(1 for x in labels if x in WARM_LABELS)}


def add(into: dict, counts: dict) -> dict:
    for k in COUNTS:
        into[k] = into.get(k, 0) + counts.get(k, 0)
    return into


def with_rate(counts: dict) -> dict:
    return {**counts, "rate": round(counts["interested"] / counts["sent"], 4) if counts.get("sent") else None}


def winner(channel: str, versions: dict) -> tuple[str | None, str]:
    """(the version that worked, why) by the weekly winner rule; None on a tie or with fewer than 2 versions."""
    if len(versions) < 2:
        return None, "one version only"
    interested = sum(v["interested"] for v in versions.values())
    by = "interested" if interested >= MIN_INTERESTED else ("answered" if channel == "call" else "replied")
    ranked = sorted(versions.items(), key=lambda kv: kv[1][by], reverse=True)
    if ranked[0][1][by] == ranked[1][1][by]:
        return None, f"tie on {by}"
    return ranked[0][0], f"by {by}"


def summarize(tasks: list[dict], industry_of=None) -> dict:
    """industry_of(person_ids) -> {person_id: industry}; None = no industry split."""
    channels, versions, industries = {}, {}, {}
    outreach = [t for t in tasks if channel_of(t) and (t.get("result") or {}).get("results")]
    people = sorted({pid for t in outreach for pid in (t.get("result") or {}).get("people_ids") or []})
    industry = industry_of(people) if industry_of and people else {}
    for t in outreach:
        channel, counts = channel_of(t), task_counts(t)
        add(channels.setdefault(channel, {}), counts)
        variant = (t.get("work_order") or {}).get("variant")
        if variant:
            add(versions.setdefault(channel, {}).setdefault(variant, {}), counts)
        if industry:
            result = t.get("result") or {}
            keen = {x.get("person_id") for x in result.get("leads") or [] if x.get("interested")}
            for pid in result.get("people_ids") or []:
                row = industries.setdefault(industry.get(pid) or "unknown", {}).setdefault(channel, {"sent": 0, "interested": 0})
                row["sent"] += 1
                row["interested"] += pid in keen
    return {"channels": {ch: with_rate(c) for ch, c in channels.items()},
            "versions": {ch: {v: with_rate(c) for v, c in sorted(vs.items())} for ch, vs in versions.items()},
            "winners": {ch: dict(zip(("version", "why"), winner(ch, vs))) for ch, vs in versions.items()},
            "industries": {ind: {ch: {**c, "rate": round(c["interested"] / c["sent"], 4) if c["sent"] else None}
                                 for ch, c in chs.items()} for ind, chs in sorted(industries.items())}}


def real_tasks(key: str, reads) -> list[dict]:
    return [t for run in reads.get_runs(key) if not run.get("test_mode") for t in reads.get_tasks(run["id"])]


def customer_rates(key: str, reads=None, industry_of=None) -> dict:
    reads = reads or default_reads()
    return summarize(real_tasks(key, reads), industry_of if industry_of is not None else default_industry_of)


def industry_rates(keys: list[str], reads=None, industry_of=None) -> dict:
    """Per prospect industry and channel, summed over these customers' real runs."""
    reads = reads or default_reads()
    tasks = [t for key in keys for t in real_tasks(key, reads)]
    return summarize(tasks, industry_of if industry_of is not None else default_industry_of)["industries"]


def default_reads():
    from types import SimpleNamespace
    from state_store import get_runs, get_tasks                    # reads only
    return SimpleNamespace(get_runs=get_runs, get_tasks=get_tasks)


def default_industry_of(person_ids: list[int]) -> dict:
    """QuickICP people -> their company's industry (Supabase, read-only). Unreadable -> {} (no industry split)."""
    try:
        from supabase_store import people_industries
        return people_industries(person_ids)
    except Exception:                                            # noqa: BLE001 -- memory never stops for a read
        return {}


def lines(summary: dict) -> list[str]:
    """Plain lines for the CLI and the facts."""
    out = []
    for ch, c in summary["channels"].items():
        out.append(f"{ch}: sent {c['sent']}, replied {c['replied']}, answered {c['answered']}, interested "
                   f"{c['interested']}, warm {c['warm']}" + (f", rate {c['rate']:.2%}" if c["rate"] is not None else ""))
    for ch, vs in summary["versions"].items():
        w = summary["winners"][ch]
        out.append(f"{ch} versions: " + "; ".join(f"{v} sent {c['sent']}, replied {c['replied']}, answered "
                                                  f"{c['answered']}, interested {c['interested']}" for v, c in vs.items())
                   + (f" -> version {w['version']} worked ({w['why']})" if w["version"] else f" -> no winner ({w['why']})"))
    for ind, chs in summary["industries"].items():
        out.append(f"industry {ind}: " + "; ".join(f"{ch} sent {c['sent']}, interested {c['interested']}"
                                                   for ch, c in chs.items()))
    return out
