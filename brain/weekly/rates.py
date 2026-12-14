"""
weekly/rates.py  -  interested rates per channel from real results (migration 027), and the realism check.
Used ONLY to plan volume; never to judge, stop or rank a channel.

    interested  a call with outcome 'interested', or a reply campaign_monitor labelled 'interested' (task result
                'labels'). NOT the view's 'interested' column (that one also means a credited deal).
    warm        a call 'callback_requested' or a reply labelled 'not_now' (and not interested). Counted, not a rate.
    rate        (interested + PRIOR x default) / (sent + PRIOR): no results = the default, fading slowly; never 0.

realism(target, rates, capacity) -> sends per channel per week (within capacity), verdict fits | stretch | wont_fit,
and options. Every channel with capacity keeps running: a weak channel gets a different approach, never a stop.
"""

import math

from sending_limits import CONFIG

DEFAULTS = dict(CONFIG["rates"]["defaults"])          # sending_limits.json (one config place)
PRIOR = CONFIG["rates"]["prior"]
CHANNELS = tuple(DEFAULTS)
FITS, STRETCH = CONFIG["rates"]["fits"], CONFIG["rates"]["stretch"]   # share of full capacity the target needs
MIN_WEEK = CONFIG["rates"]["min_week"]   # every channel with capacity: at least 2 versions x 20 a week


def rate(interested: int, sent: int, default: float) -> float:
    return (interested + PRIOR * default) / (sent + PRIOR)


def label_index(labels: dict) -> dict:
    """campaign_monitor labels {'<channel>:<ref>:<contact>:<replied_at>': {'label'}} -> {(channel, ref, contact): {labels}}."""
    index: dict = {}
    for key, value in (labels or {}).items():
        parts = str(key).split(":", 3)
        if len(parts) == 4 and isinstance(value, dict):
            index.setdefault(tuple(parts[:3]), set()).add(value.get("label"))
    return index


def count(leads: list[dict], labels: dict) -> dict:
    """
    leads: brain_results_lead rows {customer, channel, campaign_ref, contact_id, call_outcome};
    labels: every outreach task's labels merged. -> {customer: {channel: {sent, interested, warm}}}.
    """
    index = label_index(labels)
    out: dict = {}
    for lead in leads:
        got = index.get((lead["channel"], str(lead["campaign_ref"]), str(lead["contact_id"])), set())
        interested = lead.get("call_outcome") == "interested" or "interested" in got
        warm = not interested and (lead.get("call_outcome") == "callback_requested" or "not_now" in got)
        n = out.setdefault(lead["customer"], {}).setdefault(lead["channel"], {"sent": 0, "interested": 0, "warm": 0})
        n["sent"] += 1
        n["interested"] += interested
        n["warm"] += warm
    return out


def rates(counts: dict, customer: str | None = None) -> dict:
    """{channel: {sent, interested, warm, rate}} for one customer, or pooled over all (customer None)."""
    rows = [counts.get(customer, {})] if customer else list(counts.values())
    out = {}
    for channel in CHANNELS:
        n = {k: sum(r.get(channel, {}).get(k, 0) for r in rows) for k in ("sent", "interested", "warm")}
        out[channel] = {**n, "rate": rate(n["interested"], n["sent"], DEFAULTS[channel])}
    return out


def realism(target: int, channel_rates: dict, capacity: dict, weeks: int = 4) -> dict:
    """
    target interested people this month -> per channel sends a week. Every channel runs at the same share of its
    capacity (at least MIN_WEEK, never above capacity), so the strongest channels carry the most.
    """
    full = sum(capacity[c] * channel_rates[c]["rate"] * weeks for c in CHANNELS)
    need = target / full if full else math.inf
    sends = {c: min(capacity[c], max(min(MIN_WEEK, capacity[c]), math.ceil(min(need, 1) * capacity[c])))
             for c in CHANNELS}
    expected = sum(sends[c] * channel_rates[c]["rate"] * weeks for c in CHANNELS)
    verdict = "fits" if need <= FITS else "stretch" if need <= STRETCH else "wont_fit"
    options = []
    if verdict != "fits":
        full_channels = [c for c in CHANNELS if capacity[c] > 0 and sends[c] >= capacity[c]]   # 0 = off / not chosen
        if full_channels:
            options.append(f"add capacity on {', '.join(full_channels)} (more mailboxes / phones; a new one warms up "
                           "over 3 weeks) or raise the lead budget")
        options += ["change the approach on the weakest channel: message, then audience, then timing, then offer",
                    "shift volume to the channel with the best rate, within its limits",
                    f"set the target to what fits: {math.floor(full * FITS)} (at most {math.floor(full)} at full capacity)"]
    return {"target": target, "weeks": weeks, "verdict": verdict, "need_share": round(need, 2),
            "full_capacity_interested": round(full, 1), "expected_interested": round(expected, 1),
            "sends_per_week": sends, "leads_per_week": max(sends.values()), "options": options}


def suggest(channel_rates: dict, capacity: dict, lead_budget: int, weeks: int) -> dict:
    """
    The numbers the month-plan approval starts from, from the LEAD BUDGET (the plan's own contacts target): every
    person bought gets every channel that can send, at most each channel's weekly capacity (capacity is only an upper
    limit); target = the interested leads that yields at the real rates (rounded down). A budget beyond what can be
    sent is cut to it. A bigger budget is only ever set by a person, on the approval screen.
    """
    per_week = math.ceil(lead_budget / weeks) if lead_budget > 0 and weeks > 0 else 0
    sends = {c: min(capacity[c], per_week) for c in CHANNELS}
    target = math.floor(sum(sends[c] * channel_rates[c]["rate"] for c in CHANNELS) * weeks)
    return {"suggested_target": target, "lead_budget": min(lead_budget, max(sends.values()) * weeks),
            "sends_per_week": sends, "weeks": weeks}


def read(customer: str | None = None) -> tuple[list[dict], dict]:
    """
    FREE Supabase reads: 027 lead results (one customer, or all) + the labels of every non-test outreach task.
    shortcut: reads every row at once; page it when results pass ~50k leads.
    """
    from supabase_store import db
    query = db.table("brain_results_lead").select("customer, channel, campaign_ref, contact_id, call_outcome")
    leads = (query.eq("customer", customer) if customer else query).execute().data or []
    tasks = (db.table("brain_plan_tasks").select("labels:result->labels, brain_customer_runs!inner(customer, test_mode)")
               .in_("agent", ["Email Agent", "Quickhowl", "WhatsApp Agent"])
               .eq("brain_customer_runs.test_mode", False).execute().data) or []
    labels = {}
    for task in tasks:
        if isinstance(task.get("labels"), dict):
            labels.update(task["labels"])
    return leads, labels
