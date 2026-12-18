"""
campaigns.py  -  the month plan as CAMPAIGNS (R2). The LLM writes the campaigns; code does everything else.

    CampaignPlan            the schema the LLM fills (segments, people, channels per week, messages A/B, goals)
    read_facts(customer, project, channels)   FREE reads -> the FACTS block (counts only, never a secret)
    build_facts(raw)        pure: the facts the plan must respect (capacity per week incl. warm-up, budget, rates...)
    facts_text(facts)       the FACTS block of the prompt
    check_campaigns(plan, facts) -> [problem]   pure; empty = the plan may be shown
    shrink(plan, facts)     after the last AI round: numbers scaled down to the caps and the budget
    fill(plan, facts)       then, while the plan misses its target: unused capacity filled (scaled UP, within caps)
    realism(plan, facts)    fits | stretch | wont_fit + calculated options (code, never the LLM)
    derive_needs(plan, facts)  what the plan needs beyond what is connected ("2 more mailboxes"): advice, never a block
    refresh_stale(customer) a plan marked realism_stale (a credential was added / removed) gets realism, needs and
                            channel_capacity again from fresh facts: code only, no LLM (jobs_tick.py)
    human_steps(type)       fixed templates: own_product | client
    campaigns_to_tasks(plan, facts)   C{k}-ACC -> C{k}-CON -> one outreach task per ticked channel; code writes the
                            counts and depends_on, so the old number / dependency rules cannot break. A ticked channel
                            with 0 capacity still gets its tasks, marked `waiting` ("waiting for a mailbox"): sized by
                            the campaign's people, they start the Monday after the sender is connected

Weekly link (R3): the weekly planner makes W{n}-C{k} batches per campaign (weekly/planner.py), sized by these weekly
numbers within shared caps (was one merged W{n} batch until R3).
"""

import math
import re
from datetime import date, timedelta
from typing import Literal

from pydantic import BaseModel, Field

from weekly import caps, rates as rate_math
from weekly.facts import NOT_CHOSEN, WAITING
from weekly.planner import PEOPLE_PER_COMPANY, Reads, accounts_for, mondays, people_per_company, week_start

OUTREACH_CHANNELS = ("email", "whatsapp", "call")
TASK_OF = {"email": ("Email Agent", "emails", "EMAIL"), "call": ("Quickhowl", "calls", "CALL"),
           "whatsapp": ("WhatsApp Agent", "messages", "WA")}
CHANNEL_WORDS = {"email": "email", "whatsapp": "WhatsApp", "call": "AI calls (Quickhowl)"}
# How a text names a tool channel (an unticked one must never appear in the plan).
MENTIONS = {
    "email": re.compile(r"\be-?mails?\b", re.IGNORECASE),
    "whatsapp": re.compile(r"whats\s*app", re.IGNORECASE),
    "call": re.compile(r"quickhowl|\bai[- ]?call|calling flow|voice agent|cold[- ]call", re.IGNORECASE),
}
PROJECT_TYPES = ("client", "own_product")
MAX_CAMPAIGNS = 6
ACCOUNTS_PER_PERSON = 1.5                 # accounts never more than contacts x 1.5 (planner.MAX_ACCOUNTS_PER_PERSON)
CTA = Literal["signup_link", "book_call", "reply"]
# Buyer personas (checklist: who raises the need / decides): the ONLY roles a campaign may contact. The roles our
# customer's buyers buy through (purchase, sourcing, plant ...) are never contacts unless a persona names them.
BUYING_SIDE = ("purchas", "procure", "sourcing", "plant")
UNDER_USE = 0.5                           # a channel sending under half its month capacity while the target is missed


def send_days(channel: str) -> int:
    """Days a week a channel sends (weekly_sends <= max_per_day x this)."""
    return caps.CALL_DAYS if channel == "call" else caps.WORKING_DAYS


# ================= SCHEMA (the LLM writes this) =================

class Segment(BaseModel):
    industries: list[str]
    size: str = Field(description="Company size in employees, e.g. '50-500'")
    cities: list[str] = Field(description="Cities or regions; empty = anywhere in the target country")
    titles: list[str] = Field(description="Job titles of the people to reach")
    people_per_company: int


class Leads(BaseModel):
    accounts: int = Field(description="Companies to find")
    contacts: int = Field(description="People to find; equals the sum of weekly_contacts")
    weekly_contacts: list[int] = Field(description="People added per week, one number per week of the month")


class ChannelPlan(BaseModel):
    channel: Literal["email", "whatsapp", "call"]
    weekly_sends: list[int] = Field(description="Sends per WEEK (all working days together), one number per week; "
                                                "one send per person at most")
    max_per_day: int = Field(description="Sends per DAY at most (weekly_sends <= max_per_day x working days)")


class Message(BaseModel):
    angle: str = Field(description="The value angle, one sentence")
    cta: CTA


class Messages(BaseModel):
    A: Message
    B: Message


class Campaign(BaseModel):
    id: str = Field(description="C1, C2, ...")
    name: str
    segment: Segment
    leads: Leads
    channels: list[ChannelPlan]
    messages: Messages
    goal: int = Field(description="Goal units this campaign should bring this month")
    expected_rate: float = Field(description="Goal units per send you expect, e.g. 0.004")
    change_rule: str = Field(description="When to change the approach, e.g. '300 sends with 0 interested -> new angle for B'")


class Goal(BaseModel):
    unit: str = Field(description="'signups' for an own product, else 'interested leads'")
    target: int
    counted_as: str = Field(description="How the goal is counted today, e.g. 'interested replies'")


class CampaignPlan(BaseModel):
    month: str
    goal: Goal
    campaigns: list[Campaign]
    reasoning: str = Field(description="Why these segments, these numbers and this order")


# ================= PERSONAS (code) =================

def persona_ok(title: str, personas: list[str] | None) -> bool:
    """
    Code blocks ONLY the excluded families: a purchase / procurement / sourcing / plant title, unless a persona names
    that word. Every other title is the judge's (role family, with the personas in its context). No personas = all.
    """
    words = lambda text: re.findall(r"[a-z]+", (text or "").lower())
    side = lambda found: {b for b in BUYING_SIDE for w in found if w.startswith(b)}
    return not personas or not side(words(title)) - side(w for p in personas for w in words(p))


# ================= FACTS (code; counts only, never a secret) =================

def build_facts(raw: dict) -> dict:
    """
    raw: channels, project_type, signup_url, sending (weekly.facts.read_facts), rates (weekly.rates.rates),
    reached_90d (int | None), results (lines), today (date). Pure.
    """
    today = raw["today"]
    starts = [m for m in mondays(today) if m >= week_start(today)] or [week_start(today)]
    channels = [c for c in OUTREACH_CHANNELS if c in (raw.get("channels") or OUTREACH_CHANNELS)]
    sending = raw.get("sending") or {}
    off = {**(sending.get("off") or {}), **{c: NOT_CHOSEN for c in OUTREACH_CHANNELS if c not in channels}}
    capacity = {c: {"per_day": [], "per_week": []} for c in channels}
    for monday in starts:
        grow = max(0, (monday - today).days)          # warm-up: a mailbox / phone is older by that Monday
        aged = {**sending, "off": off,
                "mailboxes": [{**m, "age_days": m["age_days"] + grow} for m in sending.get("mailboxes") or []],
                "phones": [{**p, "age_days": p["age_days"] + grow} for p in sending.get("phones") or []]}
        day, week = caps.per_day(aged), caps.weekly_capacity(aged)
        for c in channels:
            capacity[c]["per_day"].append(day[c])
            capacity[c]["per_week"].append(week[c])
    month_cap = max((sum(capacity[c]["per_week"]) for c in channels), default=0)
    # shortcut: nothing can send yet -> a small list (2 versions x 20 a week) so the plan is ready once a sender is
    # connected; realism then says wont_fit with the option to connect one.
    budget = month_cap or rate_math.MIN_WEEK * len(starts)
    account = sending.get("calls_account") or {}
    mailboxes, phones = sending.get("mailboxes") or [], sending.get("phones") or []
    project_type = raw.get("project_type") if raw.get("project_type") in PROJECT_TYPES else "client"
    return {
        "channels": channels, "project_type": project_type, "signup_url": raw.get("signup_url") or "",
        "personas": [p for p in raw.get("personas") or [] if str(p).strip()],
        "weeks": len(starts), "week_starts": [m.isoformat() for m in starts],
        "capacity": capacity, "off": {c: off[c] for c in OUTREACH_CHANNELS if c in off},
        "senders": {"mailboxes": len([m for m in mailboxes if not m.get("new")]),
                    "mailboxes_new": len([m for m in mailboxes if m.get("new")]),
                    "mailboxes_sending": len([m for m in mailboxes if not m.get("hold") and not m.get("new")]),
                    "mailboxes_counted": len([m for m in mailboxes if not m.get("hold")]),
                    "phones": len([p for p in phones if not p.get("new")]),
                    "phones_new": len([p for p in phones if p.get("new")]),
                    "phones_connected": len([p for p in phones if not p.get("paused") and not p.get("new")]),
                    "call_account": account.get("status") or ("configured, not set up yet (counted as new)"
                                                              if account.get("configured") else "not set up"),
                    "caller_line": bool(account.get("caller_line"))},
        "rates": {c: {"sent": got.get("sent", 0), "interested": got.get("interested", 0),
                      "rate": got.get("rate", rate_math.DEFAULTS[c])}
                  for c in channels for got in [(raw.get("rates") or {}).get(c) or {}]},
        "lead_budget": budget,
        "people_per_company": raw.get("people_per_company") or PEOPLE_PER_COMPANY,
        "people_per_company_note": raw.get("people_per_company_note") or f"{PEOPLE_PER_COMPANY} (a guess: no done "
                                                                           "accounts + contacts yet)",
        "limits": caps.owner_limits(sending.get("limits")), "ceilings": sending.get("ceilings") or {},
        "reached_90d": raw.get("reached_90d"),
        "results": list(raw.get("results") or []),
    }


def read_facts(customer: str, project: dict, channels: list[str] | None, today: date | None = None) -> dict:
    """FREE Supabase reads (SELECT only). A source that cannot be read stops planning: never planned blind."""
    from quickicp import ToolError
    from weekly.facts import read_facts as sending_facts
    sending, problems = sending_facts(customer)
    missing = [p for p in problems if sending.get(p.split(":")[0]) is None and p.split(":")[0] != "channels"]
    if missing:
        raise ToolError("STOPPED: the sending facts cannot be read, so the month is not planned blind: " + "; ".join(missing))
    reads = Reads()
    try:
        reached = len(reads.reached(customer))
    except Exception:                                            # noqa: BLE001 -- a count for the prompt only
        reached = None
    try:                                                         # the yield of this customer's done QuickICP tasks
        per_company, per_company_note = people_per_company(
            [reads.tasks(r["id"]) for r in reads.runs(customer) if not r.get("test_mode")], minimum=1)
    except Exception:                                            # noqa: BLE001 -- unreadable = the guess
        per_company, per_company_note = None, None
    try:
        from brain_memory.rates import customer_rates, lines
        results = lines(customer_rates(customer))
    except Exception:                                            # noqa: BLE001 -- no memory = no lines
        results = []
    return build_facts({"channels": channels, "project_type": project.get("project_type"),
                        "signup_url": project.get("signup_url"), "personas": project.get("personas"),
                        "sending": sending, "rates": reads.rates(customer),
                        "reached_90d": reached, "results": results, "today": today or date.today(),
                        "people_per_company": per_company, "people_per_company_note": per_company_note})


def facts_text(facts: dict) -> str:
    """The FACTS block: measured by code; the plan must respect every number in it."""
    s, weeks = facts["senders"], facts["weeks"]
    lines = [f"- Outreach channels ticked by the customer: {', '.join(CHANNEL_WORDS[c] for c in facts['channels'])}. "
             "No other outreach channel exists for this plan.",
             f"- Project type: {facts['project_type']}"
             + (f" (our own product; sign-up link: {facts['signup_url'] or 'not set yet'})" if facts["project_type"] == "own_product" else
                " (a client of MOTM)"),
             *([f"- Buyer personas (the ONLY roles a campaign may contact): {'; '.join(facts['personas'])}"]
               if facts.get("personas") else []),
             f"- Weeks left this month: {weeks} (Mondays {', '.join(facts['week_starts'])}). Every weekly list has "
             f"exactly {weeks} numbers."]
    for c in facts["channels"]:
        cap = facts["capacity"][c]
        lines.append(f"- {CHANNEL_WORDS[c]} capacity, all campaigns together (warm-up included): per day "
                     f"{cap['per_day']}, per week {cap['per_week']}"
                     + (f" -- 0 because: {facts['off'][c]}" if c in facts["off"] else ""))
    if "email" in facts["channels"]:
        lines.append(f"- Mailboxes: {s['mailboxes']} in the email tool, {s['mailboxes_sending']} may send; "
                     f"{s['mailboxes_new']} configured but not set up yet (counted as NEW, warming up from week 1); "
                     f"{s['mailboxes_counted']} counted (a campaign sends from every mailbox that may send, each "
                     "warming up on its own; a mailbox shared with another project counts its share). "
                     "One email per person: no follow-up sequences.")
    if "whatsapp" in facts["channels"]:
        lines.append(f"- WhatsApp phones: {s['phones']} linked, {s['phones_connected']} connected; {s['phones_new']} "
                     "configured but not connected yet (counted as NEW, warming up from week 1).")
    if "call" in facts["channels"]:
        lines.append(f"- Calling account: {s['call_account']}; own caller line: {'yes' if s['caller_line'] else 'no'}.")
    lines.append("- Measured rates (goal units per send; prior of "
                 f"{rate_math.PRIOR} sends at the default): " + "; ".join(
                     f"{c} {r['rate']:.2%} ({r['sent']} sent, {r['interested']} interested)" for c, r in facts["rates"].items()))
    lim = facts.get("limits") or {}
    if lim:
        lines.append("- Sending limits: email = each mailbox's own daily cap in the email tool; "
                     f"WhatsApp {lim['whatsapp_per_phone_day']} a day per phone (owner, Credentials tab; never above "
                     f"the tool's own ceiling); warm-up {'skipped' if lim['skip_warmup'] else 'on for new senders'}.")
    lines.append(f"- Lead budget: at most {facts['lead_budget']} people this month (all campaigns' contacts together). "
                 "It counts people only: accounts (companies) are not counted in it, but a campaign's accounts are at "
                 f"most contacts x {ACCOUNTS_PER_PERSON}.")
    lines.append(f"- People found per company: {facts['people_per_company_note']}. Accounts = contacts / this "
                 f"(at most contacts x {ACCOUNTS_PER_PERSON}).")
    if facts.get("reached_90d") is not None:
        lines.append(f"- {facts['reached_90d']} people were reached in the last 90 days; they are left out automatically.")
    if facts["results"]:
        lines.append("- Last results per channel, version (angle) and industry:\n  " + "\n  ".join(facts["results"]))
    return "\n".join(lines)


# ================= CHECK (pure) =================

def normalize(plan: dict) -> dict:
    """Campaign ids from code: C1, C2, ... in order (the AI's ids are never trusted)."""
    return {**plan, "campaigns": [{**c, "id": f"C{k}"} for k, c in enumerate(plan.get("campaigns") or [], start=1)]}


def texts(plan: dict) -> list[str]:
    out = [plan.get("reasoning") or ""]
    for c in plan.get("campaigns") or []:
        seg = c.get("segment") or {}
        out += [c.get("name") or "", c.get("change_rule") or "", *(seg.get("industries") or []), *(seg.get("titles") or [])]
        out += [(c.get("messages") or {}).get(v, {}).get("angle") or "" for v in ("A", "B")]
    return out


def whole(value, minimum: int = 1) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= minimum


def check_campaigns(plan: dict, facts: dict) -> list[str]:
    """Every problem of a campaign plan, as one sentence each that the AI can act on. Empty = fine."""
    weeks, cap, problems = facts["weeks"], facts["capacity"], []
    plan = normalize(plan)
    campaigns = plan["campaigns"]
    target = ((plan.get("goal") or {}).get("target"))
    if not campaigns:
        return ["The plan has no campaigns: plan 1 to 4."]
    if len(campaigns) > MAX_CAMPAIGNS:
        problems.append(f"{len(campaigns)} campaigns is too many: at most {MAX_CAMPAIGNS}.")
    if not whole(target):
        problems.append("goal.target must be a whole number greater than 0.")
    for c in campaigns:
        cid, leads = c["id"], c.get("leads") or {}
        weekly = leads.get("weekly_contacts") or []
        for name in ("accounts", "contacts"):
            if not whole(leads.get(name)):
                problems.append(f"{cid} leads.{name} must be a whole number greater than 0.")
        if not whole(c.get("goal")):
            problems.append(f"{cid} goal must be a whole number greater than 0.")
        if len(weekly) != weeks or not all(whole(n, 0) for n in weekly):
            problems.append(f"{cid} weekly_contacts must be exactly {weeks} whole numbers (one per week).")
        elif whole(leads.get("contacts")) and sum(weekly) != leads["contacts"]:
            problems.append(f"{cid} weekly_contacts add up to {sum(weekly)}, but contacts is {leads['contacts']}.")
        if whole(leads.get("accounts")) and whole(leads.get("contacts")) \
                and leads["accounts"] > math.ceil(leads["contacts"] * ACCOUNTS_PER_PERSON):
            problems.append(f"{cid} has {leads['accounts']} accounts for {leads['contacts']} contacts: accounts must be "
                            f"at most contacts x {ACCOUNTS_PER_PERSON}.")
        seen = [ch.get("channel") for ch in c.get("channels") or []]
        if not seen:
            problems.append(f"{cid} has no channel: give it at least one of {', '.join(facts['channels'])}.")
        for name in sorted({x for x in seen if seen.count(x) > 1}):
            problems.append(f"{cid} lists {name} twice: one entry per channel.")
        for ch in c.get("channels") or []:
            name, sends = ch.get("channel"), ch.get("weekly_sends") or []
            if name not in facts["channels"]:
                problems.append(f"{cid} uses {name}, which the customer did not tick. Use only: {', '.join(facts['channels'])}.")
                continue
            if len(sends) != weeks or not all(whole(n, 0) for n in sends):
                problems.append(f"{cid} {name} weekly_sends must be exactly {weeks} whole numbers (one per week).")
            elif whole(leads.get("contacts")) and sum(sends) > leads["contacts"]:
                problems.append(f"{cid} {name} sends {sum(sends)} but has {leads['contacts']} contacts: one send per "
                                "person at most.")
            if not whole(ch.get("max_per_day"), 1 if max(cap[name]["per_day"], default=0) else 0):
                problems.append(f"{cid} {name} max_per_day must be a whole number greater than 0.")
            elif len(sends) == weeks and all(whole(n, 0) for n in sends) \
                    and max(sends, default=0) > ch["max_per_day"] * send_days(name):
                problems.append(f"{cid} {name} weekly_sends {sends} (per WEEK) is above max_per_day {ch['max_per_day']} "
                                f"(per DAY) x {send_days(name)} days = {ch['max_per_day'] * send_days(name)}: impossible. "
                                "Raise max_per_day or lower weekly_sends.")
        live = [ch for ch in c.get("channels") or [] if ch.get("channel") in facts["channels"]
                and sum(cap[ch["channel"]]["per_week"])]
        if whole(leads.get("contacts")) and live and all(
                all(whole(n, 0) for n in ch.get("weekly_sends") or []) and not sum(ch.get("weekly_sends") or [])
                for ch in live):
            problems.append(f"{cid} buys {leads['contacts']} contacts but sends 0 on "
                            f"{', '.join(ch['channel'] for ch in live)}: give it weekly_sends or drop the campaign.")
        angles = [((c.get("messages") or {}).get(v) or {}) for v in ("A", "B")]
        if not all((m.get("angle") or "").strip() for m in angles):
            problems.append(f"{cid} needs messages A and B, each with an angle.")
        elif angles[0]["angle"].strip().lower() == angles[1]["angle"].strip().lower():
            problems.append(f"{cid} messages A and B have the same angle: make B clearly different.")
        personas = facts.get("personas") or []
        outside = [t for t in (c.get("segment") or {}).get("titles") or [] if not persona_ok(t, personas)]
        if outside:
            problems.append(f"{cid} titles {', '.join(repr(t) for t in outside)} are purchase / procurement / sourcing / "
                            f"plant roles, not buyer personas: contact only these roles: {'; '.join(personas)}.")
        if personas and not (c.get("segment") or {}).get("titles"):
            problems.append(f"{cid} has no titles: use the buyer personas ({'; '.join(personas)}).")
        if facts["project_type"] == "own_product" and any(m.get("cta") != "signup_link" for m in angles):
            problems.append(f"{cid}: an own product's messages A and B both use cta 'signup_link'.")
    if whole(target) and all(whole(c.get("goal")) for c in campaigns) and sum(c["goal"] for c in campaigns) < target:
        problems.append(f"The campaign goals add up to {sum(c['goal'] for c in campaigns)}, below the target {target}.")
    contacts = [c["leads"]["contacts"] for c in campaigns if whole((c.get("leads") or {}).get("contacts"))]
    if sum(contacts) > facts["lead_budget"]:
        problems.append(f"The campaigns need {sum(contacts)} contacts, above the lead budget of {facts['lead_budget']}.")
    for name in facts["channels"]:
        rows = [ch for c in campaigns for ch in c.get("channels") or [] if ch.get("channel") == name
                and len(ch.get("weekly_sends") or []) == weeks and all(whole(n, 0) for n in ch["weekly_sends"])]
        for w in range(weeks):
            total = sum(ch["weekly_sends"][w] for ch in rows)
            if total > cap[name]["per_week"][w]:
                problems.append(f"Week {w + 1}: {name} sends {total} in all campaigns, above that week's capacity "
                                f"{cap[name]['per_week'][w]}.")
        day = sum(ch["max_per_day"] for ch in rows if whole(ch.get("max_per_day"), 0))
        if day > max(cap[name]["per_day"], default=0):
            problems.append(f"{name} max_per_day adds up to {day} in all campaigns, above the daily cap "
                            f"{max(cap[name]['per_day'], default=0)}.")
        if facts["project_type"] == "own_product" and rows and cap[name]["per_week"][0] > 0 \
                and sum(ch["weekly_sends"][0] for ch in rows) == 0:
            problems.append(f"An own product sends from week 1: {name} has 0 sends in week 1.")
    valid = [ch for c in campaigns for ch in c.get("channels") or [] if ch.get("channel") in facts["channels"]
             and len(ch.get("weekly_sends") or []) == weeks and all(whole(n, 0) for n in ch["weekly_sends"])]
    expected = sum(sum(ch["weekly_sends"]) * facts["rates"][ch["channel"]]["rate"] for ch in valid)
    for name in facts["channels"] if whole(target) and expected < target else []:
        sent = sum(sum(ch["weekly_sends"]) for ch in valid if ch["channel"] == name)
        room = min(sum(cap[name]["per_week"]), facts["lead_budget"])
        if sent < UNDER_USE * room:
            problems.append(f"{name} sends {sent} this month in all campaigns, far below its capacity {room} (per week "
                            f"{cap[name]['per_week']}), while the plan reaches only about {expected:.1f} of the target "
                            f"{target}. weekly_sends counts sends per WEEK (max_per_day x {send_days(name)} days), not "
                            "per day: raise weekly_sends (and contacts with them) toward each week's capacity.")
    off = [c for c in OUTREACH_CHANNELS if c not in facts["channels"]]
    for name in off:
        if any(MENTIONS[name].search(t) for t in texts(plan)):
            problems.append(f"The plan mentions {CHANNEL_WORDS[name]}, which the customer did not tick. Remove it "
                            "from every name, angle, rule and the reasoning.")
    return problems


# ================= SHRINK + REALISM (code, after the last AI round) =================

def scale(values: list[int], limit: int) -> list[int]:
    """values scaled down pro rata (floor) so they add up to at most limit; unchanged when they already fit."""
    total = sum(values)
    return values if total <= limit else [math.floor(v * limit / total) for v in values]


def fit_length(values, weeks: int) -> list[int]:
    out = [v if whole(v, 0) else 0 for v in (values or [])][:weeks]
    return out + [0] * (weeks - len(out))


def shrink(plan: dict, facts: dict) -> dict:
    """The numbers scaled down to the caps and the budget (never up), goals raised to the target. Text untouched."""
    weeks, plan = facts["weeks"], normalize(plan)
    campaigns = [{**c, "leads": dict(c.get("leads") or {}),
                  "channels": [dict(ch) for ch in c.get("channels") or [] if ch.get("channel") in facts["channels"]]}
                 for c in plan["campaigns"]]
    for c in campaigns:
        c["leads"]["weekly_contacts"] = fit_length(c["leads"].get("weekly_contacts"), weeks)
        for ch in c["channels"]:
            ch["weekly_sends"] = fit_length(ch.get("weekly_sends"), weeks)
    flat = [n for c in campaigns for n in c["leads"]["weekly_contacts"]]
    flat = scale(flat, facts["lead_budget"])
    for k, c in enumerate(campaigns):
        c["leads"]["weekly_contacts"] = flat[k * weeks:(k + 1) * weeks]
        c["leads"]["contacts"] = sum(c["leads"]["weekly_contacts"])
        c["leads"]["accounts"] = max(1, min(c["leads"].get("accounts") if whole(c["leads"].get("accounts")) else 1,
                                            math.ceil(c["leads"]["contacts"] * ACCOUNTS_PER_PERSON)))
    for name in facts["channels"]:
        rows = [ch for c in campaigns for ch in c["channels"] if ch["channel"] == name]
        for w in range(weeks):
            for ch, n in zip(rows, scale([ch["weekly_sends"][w] for ch in rows], facts["capacity"][name]["per_week"][w])):
                ch["weekly_sends"][w] = n
        days = scale([ch["max_per_day"] if whole(ch.get("max_per_day")) else 1 for ch in rows],
                     max(facts["capacity"][name]["per_day"], default=0))
        for ch, n in zip(rows, days):
            ch["max_per_day"] = max(1, n) if max(facts["capacity"][name]["per_day"], default=0) else 0   # cap 0 -> 0
    for c in campaigns:
        for ch in c["channels"]:
            weekly = [min(n, ch["max_per_day"] * send_days(ch["channel"])) for n in ch["weekly_sends"]]
            ch["weekly_sends"] = scale(weekly, c["leads"]["contacts"])
    target = (plan.get("goal") or {}).get("target")
    goals = [c.get("goal") if whole(c.get("goal")) else 1 for c in campaigns]
    if whole(target) and sum(goals) < target:
        short = target - sum(goals)
        goals = [g + math.ceil(short / len(goals)) for g in goals]
    for c, g in zip(campaigns, goals):
        c["goal"] = g
    return {**plan, "campaigns": campaigns}


def fill(plan: dict, facts: dict) -> dict:
    """
    The other way of shrink, for a plan whose sends miss the target: each channel's unused weekly capacity is shared
    across its campaigns, one send at a time. Never above a week's capacity, the daily cap (max_per_day shared, each
    row keeping what it already needs), max_per_day x days, the lead budget, or the people found by that week (new
    contacts are bought for the week, within the budget). A plan that reaches its target is returned unchanged.
    """
    plan = normalize(plan)
    target, weeks = (plan.get("goal") or {}).get("target"), facts["weeks"]
    rate = {c: facts["rates"][c]["rate"] for c in facts["channels"]}
    if not whole(target) or sum(sum(ch["weekly_sends"]) * rate[ch["channel"]]
                                for c in plan["campaigns"] for ch in c["channels"]) >= target:
        return plan
    campaigns = [{**c, "leads": {**c["leads"], "weekly_contacts": list(c["leads"]["weekly_contacts"])},
                  "channels": [{**ch, "weekly_sends": list(ch["weekly_sends"])} for ch in c["channels"]]}
                 for c in plan["campaigns"]]
    budget = facts["lead_budget"] - sum(sum(c["leads"]["weekly_contacts"]) for c in campaigns)
    for name in facts["channels"]:
        cap, days = facts["capacity"][name], send_days(name)
        rows = [(c, ch) for c in campaigns for ch in c["channels"] if ch["channel"] == name]
        need = [math.ceil(max(ch["weekly_sends"], default=0) / days) for _, ch in rows]
        spare = max(cap["per_day"], default=0) - sum(need)
        if not rows or spare < 0:
            continue
        for k, (_, ch) in enumerate(rows):          # the daily cap's spare shared evenly
            ch["max_per_day"] = need[k] + spare // len(rows) + (k < spare % len(rows))
        for w in range(weeks):
            room = cap["per_week"][w] - sum(ch["weekly_sends"][w] for _, ch in rows)
            open_rows = list(range(len(rows)))
            while room > 0 and open_rows:
                for k in list(open_rows):
                    c, ch = rows[k]
                    found = sum(c["leads"]["weekly_contacts"][:w + 1]) - sum(ch["weekly_sends"][:w + 1])
                    if room <= 0 or ch["weekly_sends"][w] >= ch["max_per_day"] * days or (found <= 0 and budget <= 0):
                        open_rows.remove(k)
                        continue
                    if found <= 0:
                        c["leads"]["weekly_contacts"][w] += 1
                        budget -= 1
                    ch["weekly_sends"][w] += 1
                    room -= 1
    ratio = facts.get("people_per_company") or PEOPLE_PER_COMPANY
    for c, before in zip(campaigns, plan["campaigns"]):
        weekly = c["leads"]["weekly_contacts"]
        c["leads"]["contacts"] = sum(weekly)
        if weekly != before["leads"]["weekly_contacts"]:
            # Raised contacts -> accounts by the measured yield, split per week like the contacts (cumulative, so
            # the total is accounts_for(contacts): never above contacts x ACCOUNTS_PER_PERSON).
            upto = [accounts_for(sum(weekly[:w + 1]), ratio) if sum(weekly[:w + 1]) else 0 for w in range(weeks)]
            c["leads"]["weekly_accounts"] = [n - (upto[w - 1] if w else 0) for w, n in enumerate(upto)]
            c["leads"]["accounts"] = upto[-1]
    return {**plan, "campaigns": campaigns}


def new_mailbox_month(weeks: int, limits: dict | None = None) -> int:
    """Emails one new mailbox adds over the weeks left (it warms up from 0 days, unless the owner skips warm-up),
    at the owner's Sending limit."""
    return sum(caps.email_per_day([{"age_days": 7 * w}], limits=limits) * caps.WORKING_DAYS for w in range(weeks))


def channel_capacity(facts: dict) -> dict:
    """Sends this month per ticked channel at full capacity (0 = nothing can send on it yet)."""
    return {c: sum(facts["capacity"][c]["per_week"]) for c in facts["channels"]}


def full_capacity(facts: dict) -> float:
    """Goal units every ticked channel's capacity (within the lead budget) yields at the measured rates."""
    month = channel_capacity(facts)
    return sum(min(month[c], facts["lead_budget"]) * facts["rates"][c]["rate"] for c in facts["channels"])


def mailboxes_short(target: int, facts: dict) -> int:
    """New mailboxes the target needs for a comfortable fit (at least 1 while email cannot send at all)."""
    rate = facts["rates"]["email"]["rate"] if "email" in facts["channels"] else 0
    per_box = new_mailbox_month(facts["weeks"], facts.get("limits"))
    if not rate or not per_box:
        return 0
    boxes = max(0, math.ceil((target / rate_math.FITS - full_capacity(facts)) / rate / per_box))
    return max(boxes, 0 if channel_capacity(facts)["email"] else 1)


def realism(plan: dict, facts: dict) -> dict:
    """
    Code, never the LLM. full = what every ticked channel's capacity (within the lead budget) yields at the measured
    rates; verdict by the share of it the target needs (rates.FITS / STRETCH, as the weekly realism check).
    """
    target = plan["goal"]["target"]
    rate = {c: facts["rates"][c]["rate"] for c in facts["channels"]}
    month = channel_capacity(facts)
    full = full_capacity(facts)
    expected = sum(sum(ch["weekly_sends"]) * rate[ch["channel"]] for c in plan["campaigns"] for ch in c["channels"])
    need = target / full if full else math.inf
    verdict = "fits" if need <= rate_math.FITS else "stretch" if need <= rate_math.STRETCH else "wont_fit"
    options = []
    if verdict != "fits":
        if "email" in rate and rate["email"] > 0:
            per_box = new_mailbox_month(facts["weeks"], facts.get("limits"))
            boxes = mailboxes_short(target, facts)
            more = "more " if facts["senders"]["mailboxes_counted"] else ""
            options.append(f"connect {boxes} {more}mailbox{'es' if boxes != 1 else ''} (each adds about "
                           f"{per_box * rate['email']:.1f} {plan['goal']['unit']} this month: it sends about {per_box} "
                           "emails while it warms up)")
        if "whatsapp" in rate and rate["whatsapp"] > 0:
            options.append(("link more WhatsApp phones" if month["whatsapp"] else "link a WhatsApp phone")
                           + " (each warms up over 3 weeks)")
        if "call" in rate and not month["call"]:
            options.append(f"set up the calling account ({facts['off'].get('call') or 'calls capacity 0'})")
        if any(month[c] > facts["lead_budget"] for c in rate):
            options.append(f"raise the lead budget above {facts['lead_budget']} people")
        options.append(f"set the target to {math.floor(full * rate_math.FITS)} "
                       f"(at most {math.floor(full)} at full capacity)")
    why = (f"Target {target} {plan['goal']['unit']}; this plan's sends are expected to bring {expected:.1f}; every "
           f"ticked channel at full capacity would bring {full:.1f} at the measured rates.")
    return {"verdict": verdict, "why": why, "expected": round(expected, 1), "full_capacity": round(full, 1),
            "need_share": round(need, 2) if full else None, "options": options}


def derive_needs(plan: dict, facts: dict) -> dict:
    """
    Code only. What the plan needs beyond what is connected, per ticked channel, + `lines` = only the differences
    ("2 more mailboxes"; empty = nothing missing). Advice for the Credentials tab: it never blocks anything.
    """
    month, out, lines = channel_capacity(facts), {}, []
    if "email" in facts["channels"]:
        have = facts["senders"]["mailboxes_counted"]
        need = have + mailboxes_short(plan["goal"]["target"], facts)
        out.update(mailboxes_needed=need, mailboxes_connected=have)
        if need > have:
            lines.append(f"{need - have} {'more ' if have else ''}mailbox{'es' if need - have != 1 else ''}")
    if "whatsapp" in facts["channels"]:
        out["phone_linked"] = bool(month["whatsapp"])
        if not month["whatsapp"]:
            lines.append("a linked WhatsApp phone")
    if "call" in facts["channels"]:
        out["call_account"] = bool(month["call"])
        if not month["call"]:
            lines.append("a working call account")
    return {**out, "lines": lines}


STALE = "realism_stale"                    # set on the request's plan by the platform after a credential add / remove
REQUESTS = "revenueos_brain_requests"


def recalc(plan: dict, facts: dict) -> dict:
    """The plan with realism, needs and channel_capacity from these facts; the campaigns and tasks stay as approved."""
    out = {**plan, "realism": realism(plan, facts), "needs": derive_needs(plan, facts),
           "channel_capacity": channel_capacity(facts),
           # the lead budget the new capacity allows (Sending limits / credentials changed); advice, the approved
           # budget is only ever changed by a person
           "lead_budget_suggestion": facts["lead_budget"]}
    out.pop(STALE, None)
    return out


def refresh_stale(customer: str, db=None, today: date | None = None, facts_of=None) -> str:
    """
    jobs_tick: every request plan of this customer marked realism_stale -> recalc from fresh facts (FREE reads, code
    only, no LLM). Facts that cannot be read leave the mark (the next tick tries again). Older task-list plans: the
    mark is only cleared.
    """
    if db is None:
        from supabase_store import db
    rows = (db.table(REQUESTS).select("id, plan").eq("customer_key", customer).eq(f"plan->>{STALE}", "true")
            .execute().data) or []
    for row in rows:
        plan = row.get("plan") or {}
        if plan.get("format") == "campaigns" and plan.get("campaigns"):
            project = {"project_type": plan.get("project_type"), "signup_url": plan.get("signup_url")}
            plan = recalc(plan, (facts_of or read_facts)(customer, project, plan.get("channels"), today))
        db.table(REQUESTS).update({"plan": {k: v for k, v in plan.items() if k != STALE}}).eq("id", row["id"]).execute()
    return f"credentials: {len(rows)} plan(s) recalculated"


# ================= HUMAN STEPS + TASKS (code, fixed templates) =================

HUMAN_STEPS = {
    "own_product": [
        {"who": "You", "step": "Approve messages A and B of each campaign before the first send", "when": "week 1"},
        {"who": "You", "step": "Give the exclude list: current users, partners, competitors", "when": "before week 1"},
        {"who": "You", "step": "Hot leads: send the sign-up link and help with their first search, the same day",
         "when": "every week"},
    ],
    "client": [
        {"who": "Client", "step": "Approve the list of companies and people of each campaign", "when": "week 1"},
        {"who": "Client", "step": "Approve messages A and B of each campaign before the first send", "when": "week 1"},
        {"who": "Client", "step": "Give the exclude list: current customers, partners, competitors", "when": "before week 1"},
        {"who": "MOTM", "step": "Hot leads: hand over to the client's sales team the same day, with the conversation",
         "when": "every week"},
    ],
}


def human_steps(project_type: str) -> list[dict]:
    return [dict(s) for s in HUMAN_STEPS.get(project_type, HUMAN_STEPS["client"])]


def first_week(values: list[int]) -> int:
    return next((w for w, n in enumerate(values, start=1) if n), 1)


def campaigns_to_tasks(plan: dict, facts: dict) -> list[dict]:
    """
    Per campaign: C{k}-ACC -> C{k}-CON -> one outreach task per ticked channel it uses. Code writes every count and
    depends_on; each task carries campaign, audience (the segment), approach (message A's angle) and messages.
    """
    tasks, month = [], channel_capacity(facts)
    for c in plan["campaigns"]:
        cid, seg, leads = c["id"], c["segment"], c["leads"]
        where = ", ".join(seg.get("cities") or []) or "All"
        common = {"tier": "P1", "geography": where, "campaign": {"id": cid, "name": c["name"]}, "audience": seg,
                  "approach": c["messages"]["A"]["angle"], "messages": c["messages"],
                  **({"signup_url": facts["signup_url"]} if facts["project_type"] == "own_product" else {}),
                  "revenue_link": f"Campaign {cid} ({c['name']}): goal {c['goal']} {plan['goal']['unit']}",
                  "reason": c.get("change_rule") or ""}
        week = first_week(leads["weekly_contacts"])
        tasks.append({**common, "task_id": f"{cid}-ACC", "depends_on": [], "week": week, "agent": "QuickICP",
                      "task_types": ["data_build"], "output_type": "accounts", "target": f"{leads['accounts']} accounts",
                      **({"weekly_accounts": leads["weekly_accounts"]} if leads.get("weekly_accounts") else {}),
                      "task": f"Find companies for campaign {cid}: {', '.join(seg.get('industries') or [])}, "
                              f"size {seg.get('size')}, in {where}"})
        tasks.append({**common, "task_id": f"{cid}-CON", "depends_on": [f"{cid}-ACC"], "week": week, "agent": "QuickICP",
                      "task_types": ["data_build"], "output_type": "contacts", "target": f"{leads['contacts']} contacts",
                      "weekly_contacts": leads["weekly_contacts"],
                  **({"personas": facts["personas"]} if facts.get("personas") else {}),
                      "task": f"Find people for campaign {cid}: {', '.join(seg.get('titles') or [])}, about "
                              f"{seg.get('people_per_company')} per company"})
        # A ticked channel with 0 capacity waits (never blocks): its task is sized by the campaign's people, so the
        # weekly planner sends from the Monday after it is connected (within the capacity then).
        waiting = [{"channel": name, "weekly_sends": leads["weekly_contacts"], "max_per_day": 0, "waiting": WAITING[name]}
                   for name in facts["channels"] if not month[name]]
        for ch in [ch for ch in c["channels"] if month.get(ch["channel"])] + waiting:
            if ch["channel"] not in facts["channels"] or not sum(ch["weekly_sends"]):
                continue
            agent, output, code = TASK_OF[ch["channel"]]
            tasks.append({**common, "task_id": f"{cid}-{code}", "depends_on": [f"{cid}-CON"],
                          "week": max(week, first_week(ch["weekly_sends"])), "agent": agent,
                          "task_types": ["outreach"], "output_type": output,
                          "target": f"{sum(ch['weekly_sends'])} {output}",
                          "weekly_sends": ch["weekly_sends"], "max_per_day": ch["max_per_day"],
                          **({"waiting": ch["waiting"]} if ch.get("waiting") else {}),
                          "task": f"Campaign {cid} on {CHANNEL_WORDS[ch['channel']]}: messages A and B, one send per "
                                  "person" + (f", call to action: the sign-up link {facts['signup_url']}"
                                              if facts["project_type"] == "own_product" else "")})
    return tasks


def objectives(plan: dict) -> list[str]:
    """Plain objectives from code (no lead / people counts: weekly.targets.objectives_with rewrites those)."""
    goal = plan["goal"]
    return [f"Reach {goal['target']} {goal['unit']} this month (counted as {goal['counted_as']})"] + [
        f"{c['id']} {c['name']}: goal {c['goal']} {goal['unit']}" for c in plan["campaigns"]]


def publish(plan: dict, facts: dict) -> dict:
    """The plan as saved and shown: the AI's campaigns + everything code adds."""
    return {**plan, "format": "campaigns", "project_type": facts["project_type"],
            **({"signup_url": facts["signup_url"]} if facts["project_type"] == "own_product" else {}),
            "weeks": facts["weeks"], "week_starts": facts["week_starts"],
            "lead_budget": sum(c["leads"]["contacts"] for c in plan["campaigns"]),
            "realism": realism(plan, facts), "needs": derive_needs(plan, facts),
            "channel_capacity": channel_capacity(facts), "human_steps": human_steps(facts["project_type"]),
            "tasks": campaigns_to_tasks(plan, facts), "objectives": objectives(plan)}


# ================= SELFTEST (no LLM, no network) =================

def selftest() -> bool:
    """python campaigns.py selftest"""
    import json
    import os
    from types import SimpleNamespace
    from unittest import mock
    failed = []

    def expect(label: str, condition: bool) -> None:
        print(("PASS " if condition else "FAIL ") + label)
        if not condition:
            failed.append(label)

    monday = date(2027, 1, 4)                    # January 2027: Mondays 4, 11, 18, 25 -> 4 weeks
    secret = "hunter2-SECRET"
    quickicp_raw = {"channels": ["email"], "project_type": "own_product", "signup_url": "https://quickicp.example/signup",
                    "sending": {"mailboxes": [{"age_days": 2, "hold": False, "why": None, "smtp_password": secret}],
                                "phones": [], "calls": {}, "calls_account": None, "off": {}},
                    "rates": {}, "reached_90d": 12, "results": [], "today": monday}
    facts = build_facts(quickicp_raw)
    expect("QuickICP facts: email only, own product, 4 weeks; 1 new mailbox warms up 10/20/35/50 a day",
           facts["channels"] == ["email"] and facts["project_type"] == "own_product" and facts["weeks"] == 4
           and facts["capacity"]["email"]["per_day"] == [10, 20, 35, 50]
           and facts["capacity"]["email"]["per_week"] == [60, 120, 210, 300] and facts["lead_budget"] == 690)
    two = build_facts({**quickicp_raw, "sending": {**quickicp_raw["sending"], "mailboxes": [
        {"age_days": 2, "hold": False}, {"age_days": 90, "hold": False}, {"age_days": 400, "hold": True}]}})
    expect("several mailboxes: every one that may send is counted, each with its own warm-up (2 days old: 10/day "
           "rising; 90 days: 50); a held one sends 0",
           two["senders"]["mailboxes"] == 3 and two["senders"]["mailboxes_counted"] == 2
           and two["capacity"]["email"]["per_day"] == [60, 70, 85, 100])

    def campaign(cid="C1", channels=None, contacts=400, weekly=(100, 100, 100, 100), goal=10, cta="signup_link",
                 a="time saved on list building", b="cost per lead vs agencies", accounts=200, **extra):
        return {"id": cid, "name": f"IT services Pune {cid}",
                "segment": {"industries": ["IT services"], "size": "50-500", "cities": ["Pune"],
                            "titles": ["Head of Sales", "Founder"], "people_per_company": 2},
                "leads": {"accounts": accounts, "contacts": contacts, "weekly_contacts": list(weekly)},
                "channels": channels if channels is not None else
                [{"channel": "email", "weekly_sends": [100, 130, 130, 40], "max_per_day": 30}],
                "messages": {"A": {"angle": a, "cta": cta}, "B": {"angle": b, "cta": cta}},
                "goal": goal, "expected_rate": 0.025, "change_rule": "300 sends with 0 interested -> new angle for B",
                **extra}

    def plan_of(*items, target=10):
        return {"month": "2027-01", "goal": {"unit": "signups", "target": target, "counted_as": "interested replies"},
                "campaigns": list(items), "reasoning": "IT services first: they buy lists."}

    replay = plan_of(campaign())
    problems = check_campaigns(replay, facts)
    expect("QuickICP replay (AI asks 100/130/130/40 a week): weeks 1 and 2 above the warm-up capacity -> sent back "
           "to the AI; week 3, the daily cap and the budget are fine",
           any(p.startswith("Week 1: email sends 100") for p in problems) and any("Week 2" in p for p in problems)
           and not any("Week 3" in p or "max_per_day" in p or "lead budget" in p for p in problems))
    small = shrink(replay, facts)
    weeks_sends = small["campaigns"][0]["channels"][0]["weekly_sends"]
    real = realism(small, facts)
    expect("shrink: sends scaled down to 60/120/130/40 (never up); the check then passes",
           weeks_sends == [60, 120, 130, 40] and check_campaigns(small, facts) == [])
    expect("QuickICP replay realism: target 10 sign-ups vs 2.1 at full capacity -> wont_fit, with calculated options "
           "(more mailboxes, a target that fits)",
           real["verdict"] == "wont_fit" and real["full_capacity"] == 2.1
           and any(o.startswith("connect ") and "mailboxes" in o for o in real["options"])
           and any(o.startswith("set the target to 1 ") for o in real["options"]))
    # Live 11 Dec: QuickICP had no mailbox row yet (sender only in the SENDER-* answers) -> capacity 0 -> plan failed.
    import master_agent
    new_box = build_facts({**quickicp_raw, "sending": {**quickicp_raw["sending"], "mailboxes": [
        {"age_days": 0, "hold": False, "why": None, "new": True}]}})
    made = master_agent.validate_plan({"facts": new_box, "month_plan": replay,
                                       "plan_attempts": master_agent.MAX_PLAN_ROUNDS - 1})["month_plan"]
    expect("QuickICP replay, 0 connected + 1 configured mailbox: counted as NEW (warms up from week 1), plan made, "
           "~2.1 sign-ups at full capacity, wont_fit + options; the FACTS say which mailbox is which",
           new_box["capacity"]["email"]["per_week"][0] > 0 and new_box["senders"]["mailboxes_new"] == 1
           and made.get("format") == "campaigns" and made["realism"]["full_capacity"] == 2.1
           and made["realism"]["verdict"] in ("wont_fit", "stretch") and made["realism"]["options"]
           and "0 in the email tool" in facts_text(new_box) and "1 configured but not set up yet" in facts_text(new_box))
    zero = build_facts({**quickicp_raw, "sending": {**quickicp_raw["sending"], "mailboxes": []}})
    nothing = master_agent.validate_plan({"facts": zero, "month_plan": replay,
                                          "plan_attempts": master_agent.MAX_PLAN_ROUNDS - 1})["month_plan"]
    expect("QuickICP replay, nothing configured: never fails; plan made with email at 0 sends, wont_fit, option "
           "'connect N mailboxes (each adds ~X sign-ups)'; shrink passes its own check",
           zero["capacity"]["email"]["per_week"] == [0, 0, 0, 0] and check_campaigns(shrink(replay, zero), zero) == []
           and nothing["realism"]["verdict"] == "wont_fit"
           and all(sum(ch["weekly_sends"]) == 0 for c in nothing["campaigns"] for ch in c["channels"])
           and any(o.startswith("connect ") and "mailbox" in o and "signups this month" in o
                   for o in nothing["realism"]["options"]))
    fits = build_facts({**quickicp_raw, "rates": {"email": {"rate": 0.02, "sent": 500, "interested": 10}}})
    expect("a stronger measured rate: 690 x 2% = 13.8 -> target 12 is a stretch (> 80%)",
           realism(shrink(plan_of(campaign(goal=12), target=12), fits), fits)["verdict"] == "stretch")

    expect("rules: an unticked channel, a mention of WhatsApp, an own product's cta, same A/B angle, sums, accounts",
           all(any(want in p for p in check_campaigns(bad, facts)) for bad, want in [
               (plan_of(campaign(channels=[{"channel": "call", "weekly_sends": [10, 10, 10, 10], "max_per_day": 5}])),
                "uses call, which the customer did not tick"),
               (plan_of(campaign(a="a WhatsApp nudge after the email")), "mentions WhatsApp"),
               (plan_of(campaign(cta="book_call")), "both use cta 'signup_link'"),
               (plan_of(campaign(b="Time saved on list building")), "same angle"),
               (plan_of(campaign(weekly=(100, 100, 100, 50))), "add up to 350, but contacts is 400"),
               (plan_of(campaign(accounts=700)), "accounts must be at most contacts x 1.5"),
               (plan_of(campaign(goal=4)), "below the target 10"),
               (plan_of(campaign(contacts=800, weekly=(200, 200, 200, 200))), "above the lead budget of 690"),
               (plan_of(campaign(channels=[{"channel": "email", "weekly_sends": [0, 50, 100, 100], "max_per_day": 20}])),
                "sends from week 1"),
               (plan_of(campaign(weekly=(200, 200)), ), "exactly 4 whole numbers"),
               (plan_of(), "no campaigns"),
           ]))
    client = build_facts({**quickicp_raw, "channels": ["email", "call"], "project_type": "client",
                          "sending": {**quickicp_raw["sending"], "calls_account": {"status": "created", "caller_line": False}}})
    call = {"channel": "call", "weekly_sends": [100, 100, 100, 100], "max_per_day": 40}
    two_plan = shrink(plan_of(campaign(cid="X", cta="reply", channels=[
        {"channel": "email", "weekly_sends": [50, 50, 50, 50], "max_per_day": 10}, call]),
        campaign(cid="Y", cta="book_call", channels=[call]), target=8), client)
    tasks = campaigns_to_tasks(two_plan, client)
    by = {t["task_id"]: t for t in tasks}
    expect("campaigns_to_tasks: ids from code (C1, C2), ACC -> CON -> one outreach task per channel, counts from the plan",
           list(by) == ["C1-ACC", "C1-CON", "C1-EMAIL", "C1-CALL", "C2-ACC", "C2-CON", "C2-CALL"]
           and by["C1-CON"]["depends_on"] == ["C1-ACC"] and by["C1-EMAIL"]["depends_on"] == ["C1-CON"]
           and by["C2-CALL"]["depends_on"] == ["C2-CON"] and by["C1-ACC"]["target"] == "200 accounts"
           and by["C1-CON"]["target"] == "400 contacts" and by["C1-EMAIL"]["target"] == "200 emails"
           and by["C2-CALL"]["target"] == f"{sum(two_plan['campaigns'][1]['channels'][0]['weekly_sends'])} calls")
    expect("each task carries its campaign, audience, approach (message A) and messages; client: no sign-up link",
           by["C2-CALL"]["campaign"]["id"] == "C2" and by["C2-CALL"]["audience"]["cities"] == ["Pune"]
           and by["C1-EMAIL"]["approach"] == "time saved on list building" and "B" in by["C1-EMAIL"]["messages"]
           and "signup_url" not in by["C1-EMAIL"])
    import platform_approval
    from state_store import target_number
    expect("the built tasks pass the compulsory check (email + calls ticked) and every target has a count",
           platform_approval.compulsory_problems({"tasks": tasks, "channels": ["email", "call"],
                                                  "channels_source": "checklist"}, []) == []
           and all(target_number(t["target"]) for t in tasks))
    shared_calls = sum(ch["weekly_sends"][0] for c in two_plan["campaigns"] for ch in c["channels"] if ch["channel"] == "call")
    expect("shrink shares one channel's weekly capacity across campaigns (calls week 1 <= cap)",
           shared_calls <= client["capacity"]["call"]["per_week"][0]
           and check_campaigns(fill(two_plan, client), client) == [])
    # Live 15 Dec (QuickICP 2026-12-r2): limits email 50/day, WhatsApp 35/day, skip_warmup; the AI wrote daily
    # numbers as weekly (35/15/0 a week for max 34/14/1 a day) -> ~50 emails a week of ~300; C3 bought 60, sent 0.
    live = build_facts({**quickicp_raw, "channels": ["email", "whatsapp"], "today": date(2026, 12, 15),
                        "sending": {**quickicp_raw["sending"], "phones": [{"age_days": 2, "paused": False}],
                                    "limits": {"email_per_mailbox_day": 50, "whatsapp_per_phone_day": 35,
                                               "skip_warmup": True}},
                        "people_per_company": 46 / 64, "people_per_company_note": "0.7 (real: 46 of 64)"})
    mail_day, wa_day = live["capacity"]["email"]["per_day"][0], live["capacity"]["whatsapp"]["per_day"][0]

    n = live["weeks"]

    def daily_as_weekly(cid, contacts, mail, wa, mail_max, wa_max):
        weekly = [contacts // n] * n
        weekly[0] += contacts - sum(weekly)
        return campaign(cid=cid, contacts=contacts, accounts=contacts, weekly=weekly, goal=4, a=f"angle A {cid}",
                        b=f"angle B {cid}", channels=[
                            {"channel": "email", "weekly_sends": [mail] * n, "max_per_day": mail_max},
                            {"channel": "whatsapp", "weekly_sends": [wa] * n, "max_per_day": wa_max}])
    short = plan_of(daily_as_weekly("C1", 120, 35, 15, 34, 15), daily_as_weekly("C2", 60, 15, 15, 14, 15),
                    daily_as_weekly("C3", 60, 0, 0, 1, 1), target=12)
    said = check_campaigns(short, live)
    expect("live replay 15 Dec: 2 weeks (from Monday 21), email 50/day = 300/week, WhatsApp 35/day = 210/week (no warm-up); the check "
           "flags email + WhatsApp under-use (per WEEK, not per day) and C3 buying 60 contacts with 0 sends",
           n == 2 and (mail_day, wa_day) == (50, 35) and live["capacity"]["email"]["per_week"] == [300] * n
           and any(p.startswith("email sends 100 this month") and "per WEEK" in p for p in said)
           and any(p.startswith("whatsapp sends 60 this month") for p in said)
           and any(p.startswith("C3 buys 60 contacts but sends 0") for p in said))
    expect("impossible numbers: 100 a week at 10 a day (x 6 days = 60) is flagged",
           any("is above max_per_day 10 (per DAY) x 6 days = 60: impossible" in p for p in check_campaigns(
               plan_of(campaign(channels=[{"channel": "email", "weekly_sends": [50, 100, 100, 100],
                                           "max_per_day": 10}])), facts)))
    full = fill(shrink(short, live), live)
    rows = lambda name: [ch for c in full["campaigns"] for ch in c["channels"] if ch["channel"] == name]
    expect("fill: weekly sends of all campaigns = caps x 6 (300 email, 210 WhatsApp each week), shared by C1-C3, "
           "no 0-send campaign, within the lead budget and the people found by each week; the check passes",
           [sum(ch["weekly_sends"][w] for ch in rows("email")) for w in range(n)] == [6 * mail_day] * n
           and [sum(ch["weekly_sends"][w] for ch in rows("whatsapp")) for w in range(n)] == [6 * wa_day] * n
           and all(min(ch["weekly_sends"]) > 0 for c in full["campaigns"] for ch in c["channels"])
           and sum(c["leads"]["contacts"] for c in full["campaigns"]) <= live["lead_budget"]
           and all(sum(ch["weekly_sends"][:w + 1]) <= sum(c["leads"]["weekly_contacts"][:w + 1])
                   for c in full["campaigns"] for ch in c["channels"] for w in range(n))
           and check_campaigns(full, live) == []
           and realism(full, live)["expected"] > 2 * realism(short, live)["expected"])
    tasks_full = {t["task_id"]: t for t in campaigns_to_tasks(full, live)}
    expect("fill raises accounts with contacts by the measured yield (46 of 64 = 0.72 a company): accounts = "
           "ceil(contacts / 0.72) (<= contacts x 1.5), split per week like the contacts; the ACC task carries it; "
           "the FACTS say the yield and that accounts are not in the people budget",
           all(c["leads"]["accounts"] == math.ceil(c["leads"]["contacts"] * 64 / 46) == sum(c["leads"]["weekly_accounts"])
               and c["leads"]["accounts"] <= c["leads"]["contacts"] * ACCOUNTS_PER_PERSON
               and all(abs(a - k * 64 / 46) <= 1 for a, k in zip(c["leads"]["weekly_accounts"],
                                                                  c["leads"]["weekly_contacts"]))
               for c in full["campaigns"])
           and tasks_full["C1-ACC"]["weekly_accounts"] == full["campaigns"][0]["leads"]["weekly_accounts"]
           and tasks_full["C1-ACC"]["target"] == f"{full['campaigns'][0]['leads']['accounts']} accounts"
           and "0.7 (real: 46 of 64)" in facts_text(live) and "accounts (companies) are not counted" in facts_text(live))
    expect("no done accounts yet: the guess of 2 a company (contacts / 2)",
           build_facts(quickicp_raw)["people_per_company"] == PEOPLE_PER_COMPANY == 2
           and people_per_company([[{"agent": "QuickICP", "output_type": "accounts", "status": "done", "achieved_number": 64},
                                    {"agent": "QuickICP", "output_type": "contacts", "status": "done",
                                     "achieved_number": 46}]], minimum=1)[0] == 46 / 64)
    expect("fill never touches a plan that reaches its target, nor one with no room (capacity 0)",
           realism(short, live)["expected"] == 0.6 and realism(full, live)["expected"] >= 3
           and fill({**short, "goal": {**short["goal"], "target": 1}}, {**live, "rates": {
               "email": {"rate": 0.01}, "whatsapp": {"rate": 0.01}}}) == normalize({**short, "goal": {**short["goal"], "target": 1}})
           and fill(shrink(replay, zero), zero)["campaigns"][0]["channels"][0]["weekly_sends"] == [0, 0, 0, 0])
    own, cli = human_steps("own_product"), human_steps("client")
    expect("human steps: own product = approve messages, exclude list, sign-up help; client adds list approval by the "
           "client and the handover to their sales team",
           len(own) == 3 and any("sign-up link" in s["step"] for s in own) and not any(s["who"] == "Client" for s in own)
           and any("Approve the list" in s["step"] and s["who"] == "Client" for s in cli)
           and any("hand over to the client's sales team" in s["step"] for s in cli))
    published = publish(small, facts)
    expect("publish: format campaigns, lead budget = contacts, realism + human steps + tasks by code, objectives "
           "without people counts",
           published["format"] == "campaigns" and published["lead_budget"] == 400
           and published["realism"]["verdict"] == "wont_fit" and published["signup_url"].startswith("https://")
           and [t["task_id"] for t in published["tasks"]] == ["C1-ACC", "C1-CON", "C1-EMAIL"]
           and published["tasks"][2]["signup_url"] == "https://quickicp.example/signup"
           and published["objectives"][0].startswith("Reach 10 signups"))

    # No secret ever reaches the plan's inputs: facts carry counts only; the prompt is built from them.
    import master_agent
    seen = []
    state = {"facts": facts, "document_path": "x", "plan_errors": [],
             "understanding": SimpleNamespace(customer_name="QuickICP", model_dump_json=lambda indent=2: "{}"),
             "revenue_analysis": SimpleNamespace(model_dump_json=lambda indent=2: "{}")}
    with mock.patch.dict(os.environ, {"SMTP_PASSWORD": secret, "QUICKHOWL_USER_PASSWORD": secret, "CUSTOMER_KEY": ""}), \
            mock.patch.object(master_agent, "ask_llm", lambda schema, prompt, name, timeout=None: seen.append(prompt)
                              or CampaignPlan(**replay)):
        master_agent.plan_month(state)
    expect("no secret in the plan inputs: not in the facts, the FACTS block or the prompt (secret in a mailbox row "
           "and in the environment)",
           secret not in json.dumps(facts) and secret not in facts_text(facts) and seen and secret not in seen[0]
           and "FACTS -- measured by code" in seen[0] and "[60, 120, 210, 300]" in seen[0]
           and "cta is 'signup_link'" in seen[0] and "Revenue analysis" not in seen[0])

    expect("the contacts task carries its campaign's weekly_contacts (the weekly planner sizes W{n}-C{k}-CON by it)",
           by["C2-CON"]["weekly_contacts"] == two_plan["campaigns"][1]["leads"]["weekly_contacts"])

    # Build 2 (never-block): a ticked channel with 0 capacity waits; only "nothing can send at all" blocks approval
    no_mail = build_facts({**quickicp_raw, "channels": ["email", "call"], "project_type": "client",
                           "sending": {**quickicp_raw["sending"], "mailboxes": [],
                                       "calls_account": {"status": "created", "caller_line": False}}})
    calls_only = shrink(plan_of(campaign(cid="X", cta="reply", channels=[
        {"channel": "email", "weekly_sends": [0, 0, 0, 0], "max_per_day": 0}, call]),
        campaign(cid="Y", cta="book_call", channels=[call]), target=8), no_mail)
    waiting = publish(calls_only, no_mail)
    wby = {t["task_id"]: t for t in waiting["tasks"]}
    expect("zero-capacity email waits while calls run: every campaign gets its email task 'waiting for a mailbox', "
           "sized by its people (so it starts the Monday after a mailbox is connected); calls are planned as usual",
           list(wby) == ["C1-ACC", "C1-CON", "C1-CALL", "C1-EMAIL", "C2-ACC", "C2-CON", "C2-CALL", "C2-EMAIL"]
           and wby["C1-EMAIL"]["waiting"] == "waiting for a mailbox" and "waiting" not in wby["C1-CALL"]
           and wby["C2-EMAIL"]["weekly_sends"] == calls_only["campaigns"][1]["leads"]["weekly_contacts"]
           and sum(wby["C1-CALL"]["weekly_sends"]) > 0 and waiting["channel_capacity"]["email"] == 0
           and waiting["channel_capacity"]["call"] > 0)
    expect("...and it may be approved (the compulsory email step is there, waiting; calls can send)",
           platform_approval.compulsory_problems({**waiting, "channels": ["email", "call"],
                                                  "channels_source": "checklist"}, []) == [])
    expect("derive_needs: only the differences, code only (no mailbox -> 'N mailboxes'; calls fine -> nothing)",
           waiting["needs"]["mailboxes_connected"] == 0 and waiting["needs"]["mailboxes_needed"] >= 1
           and waiting["needs"]["call_account"] is True
           and waiting["needs"]["lines"] == [f"{waiting['needs']['mailboxes_needed']} mailbox"
                                             + ("es" if waiting["needs"]["mailboxes_needed"] != 1 else "")])
    alone = publish(nothing, zero)
    expect("every ticked channel at 0 (email only, no mailbox): blocked with the exact 'connect' message",
           platform_approval.compulsory_problems({**alone, "channels": ["email"], "channels_source": "checklist"}, [])
           == ["Nothing can send yet: connect a mailbox (Credentials > Email)."]
           and alone["tasks"][2]["waiting"] == "waiting for a mailbox")
    expect("derive_needs with enough mailboxes: no line; WhatsApp ticked with no phone: 'a linked WhatsApp phone'",
           derive_needs({"goal": {"target": 1}}, fits)["lines"] == []
           and "a linked WhatsApp phone" in derive_needs(
               replay, build_facts({**quickicp_raw, "channels": ["email", "whatsapp"]}))["lines"])

    class Requests:                                # fake revenueos_brain_requests: the select filter + the update
        def __init__(self, rows):
            self.rows, self.updates, self.filters = rows, [], []

        def table(self, name):
            q, me = SimpleNamespace(), self
            q.select = lambda cols: q
            q.eq = lambda col, value: (me.filters.append((col, value)), q)[1]
            q.update = lambda fields: (me.updates.append(fields), q)[1]
            q.execute = lambda: SimpleNamespace(data=[r for r in me.rows if (r["plan"] or {}).get(STALE)])
            return q
    stale_db = Requests([{"id": "r1", "plan": {**alone, "channels": ["email"], STALE: True}},
                         {"id": "r2", "plan": {"tasks": [], STALE: True}}])
    said = refresh_stale("quickicp", db=stale_db, facts_of=lambda customer, project, channels, today: new_box)
    fresh = stale_db.updates[0]["plan"]
    expect("realism_stale -> refresh_stale recalculates realism + needs + channel_capacity from fresh facts (a mailbox "
           "was connected), code only; the mark is cleared, the campaigns and tasks stay; an old plan only loses the mark",
           said == "credentials: 2 plan(s) recalculated" and ("plan->>realism_stale", "true") in stale_db.filters
           and fresh["channel_capacity"]["email"] > 0 and STALE not in fresh
           and fresh["realism"]["full_capacity"] == 2.1 and fresh["tasks"] == alone["tasks"]
           and stale_db.updates[1] == {"plan": {"tasks": []}}
           and platform_approval.compulsory_problems({**fresh, "channels_source": "checklist"}, []) == [])

    lowered = build_facts({**quickicp_raw, "sending": {
        **quickicp_raw["sending"], "limits": {"skip_warmup": True},
        "mailboxes": [{**m, "cap": 20} for m in quickicp_raw["sending"]["mailboxes"]]}})
    after = recalc({**alone, "channels": ["email"]}, lowered)
    expect("Sending limits: the mailbox's tool cap 20 a day, warm-up skipped -> 20 every week day from week 1; recalc "
           "gives a new realism + lead budget suggestion from it (code only), and the FACTS block names the limits",
           lowered["capacity"]["email"]["per_day"] == [20, 20, 20, 20] and lowered["lead_budget"] == 480
           and after["lead_budget_suggestion"] == 480 and after["channel_capacity"]["email"] == 480
           and after["realism"] != fresh["realism"] and "own daily cap in the email tool" in facts_text(lowered)
           and new_mailbox_month(4, {"email_per_mailbox_day": 20, "skip_warmup": True}) == 1200
           and new_mailbox_month(4) == 690)

    # Live 15 Dec (quickicp-7d996e-2026-12): campaigns titled Purchase Head / Sourcing Manager / Plant Head (who
    # QuickICP's customers sell to), while the checklist's buyer personas are sales / marketing / owner roles.
    personas = ["Director/Owner", "Sales Head", "Head of Marketing", "BD Manager", "Territory Manager", "Country Head"]
    with_personas = build_facts({**quickicp_raw, "personas": personas})
    wrong = plan_of(campaign(segment={"industries": ["Manufacturing"], "size": "50-500", "cities": ["Pune"],
                                      "titles": ["Purchase Head", "Sourcing Manager", "Plant Head"],
                                      "people_per_company": 2}))
    right = plan_of(campaign(segment={"industries": ["Manufacturing"], "size": "50-500", "cities": ["Pune"],
                                      "titles": ["VP Sales", "Head of Business Development", "Founder"],
                                      "people_per_company": 2}))
    title_problems = [p for p in check_campaigns(wrong, with_personas) if "buyer personas" in p]
    expect("Personas: QuickICP replay titles Purchase Head / Sourcing Manager / Plant Head -> one problem naming all "
           "three and the allowed personas; persona-family titles (VP Sales, Head of BD, Founder) pass; no personas = no check",
           len(title_problems) == 1 and all(t in title_problems[0] for t in ("Purchase Head", "Sourcing Manager",
                                                                              "Plant Head", "BD Manager"))
           and not any("persona" in p for p in check_campaigns(right, with_personas))
           and not any("persona" in p for p in check_campaigns(wrong, facts)))
    expect("Personas: code blocks only purchase / procurement / sourcing / plant (unless a persona names it); "
           "Head of Business Development, VP Sales, Managing Director, Founder, Marketing Manager pass",
           persona_ok("Purchase Head", ["Purchase Head", "Sales Head"])
           and not persona_ok("Purchase Director", personas) and not persona_ok("Procurement Manager", personas)
           and all(persona_ok(t, personas) for t in ("Head of Business Development", "VP Sales", "Managing Director",
                                                      "Founder", "Marketing Manager")))
    master_agent_rules = master_agent.hard_rules(with_personas)
    expect("Personas reach the prompt (FACTS + a hard rule: ONLY these roles, never purchase / plant) and the "
           "contacts task (work order personas)",
           "Buyer personas (the ONLY roles" in facts_text(with_personas) and "ONLY from the buyer personas" in
           master_agent_rules and "procurement" in master_agent_rules
           and [t.get("personas") for t in campaigns_to_tasks(normalize(right), with_personas)
                if t["task_id"].endswith("-CON")] == [personas]
           and "personas" in master_agent.TASK_KEYS)

    print(f"\n{'ALL PASSED' if not failed else f'{len(failed)} FAILED'}")
    return not failed


if __name__ == "__main__":
    import sys
    if sys.argv[1:] == ["selftest"]:
        sys.exit(0 if selftest() else 1)
    print("Usage: python campaigns.py selftest")
