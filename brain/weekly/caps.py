"""
weekly/caps.py  -  every sending limit in one place (pure, no I/O). The brain never plans above these.

    email     per mailbox: the email tool's own daily cap (brain_email_mailboxes.daily_cap, set on the mailbox page in the
              email tool: the one number the tool enforces per calendar day; the config fallback when unread), at
              least 60 s apart, only inside the sending window;
              a new mailbox ramps up (WARMUP); a mailbox on a safety hold sends 0. A campaign sends from EVERY
              connected mailbox (the email tool's rotation), each warming up on its own. A mailbox shared by n
              projects (shared_by, weekly/facts.py) gives each 1/n of its cap, so it is never double-booked.
    whatsapp  per phone: the lower of the owner's Sending limit and the device's limit per 25 h
              (whatsapp_devices.daily_limit); one campaign at most 30 a day; a new phone ramps up; a paused /
              disconnected phone sends 0. A phone shared by n projects gives each 1/n.
    warm-up   skipped when the owner ticks "Skip warm-up" or the mailbox address / phone already sent before (any
              project; sent_before from brain_sender_history, 0024).
    calls     09:00-19:00 Mon-Sat, one call at a time per client: the window / the real average attempt (ring + talk,
              + the gap before the next call; weekly/facts.py reads them), at most CALLS_MAX_PER_DAY.
    leads     the lead budget: people per week. One batch gets every channel, so no channel sends to more people.

weekly_capacity(facts) -> {channel: safe sends per week}; per_day(facts) -> the daily caps behind it.
spread(weekly, per_day_cap, days, behind) -> sends per working day: even, catch-up at most +30%, never above the cap.
"""

import math

from sending_limits import CONFIG, owner_limits  # one config place

TOOL_FALLBACK = CONFIG["tool_fallback"]                  # only when a tool's own ceiling cannot be read
EMAIL_PER_MAILBOX_24H = TOOL_FALLBACK["email_per_mailbox_day"]
EMAIL_SPACING_SECONDS = CONFIG["email"]["spacing_seconds"]
EMAIL_WINDOW_HOURS = CONFIG["email"]["window_hours"]     # the tool's default window 09:00-17:30
WHATSAPP_PER_PHONE_25H = TOOL_FALLBACK["whatsapp_per_phone_25h"]
WHATSAPP_WINDOW_HOURS = CONFIG["whatsapp"]["window_hours"]
WHATSAPP_PER_CAMPAIGN_DAY = CONFIG["whatsapp"]["per_campaign_day"]
CALL_WINDOW_HOURS = CONFIG["call"]["window_hours"]       # 09:00-19:00 (campaign_monitor.config.CALL_WINDOW)
CALL_DAYS = CONFIG["call"]["days"]                       # Mon-Sat
CALL_ATTEMPT_SECONDS = CONFIG["call"]["attempt_seconds"]  # until the customer has calls: ring + talk
CALL_GAP_SECONDS = CONFIG["call"]["gap_seconds"]         # until measured: preparation before each dial
CALLS_MAX_PER_DAY = CONFIG["call"]["max_per_day"]        # config max, whatever the measured pace allows
WORKING_DAYS = CONFIG["email"]["working_days"]           # email and WhatsApp
VERSIONS = CONFIG["versions"]                            # each channel runs 2 versions (2 campaigns) a week
CATCH_UP = CONFIG["catch_up"]                            # a day may send at most this share more to catch up
# Warm-up for a new mailbox / phone: (age in days below which, max per day). Older = the full policy.
WARMUP = tuple(tuple(step) for step in CONFIG["warmup"])


def warmup_cap(age_days: int, full: int) -> int:
    for below, cap in WARMUP:
        if age_days < below:
            return min(cap, full)
    return full


def _sender_cap(sender: dict, full: int, skip_warmup: bool) -> int:
    """One mailbox / phone: no warm-up when the owner skips it or it already sent before (any project)."""
    return full if skip_warmup or sender.get("sent_before") else warmup_cap(int(sender["age_days"]), full)


def email_per_day(mailboxes: list[dict], window_hours: float = EMAIL_WINDOW_HOURS, limits: dict | None = None) -> int:
    """mailboxes: [{'age_days', 'hold', 'shared_by'?, 'cap'? (the tool's own daily cap), 'sent_before'?}].
    Each mailbox: the tool's cap (the fallback when unread; the brain plans with the number the tool enforces, so
    there is no second email number), spacing inside the window, warm-up; a shared mailbox counts its share."""
    limits = owner_limits(limits)
    spacing = int(window_hours * 3600 // EMAIL_SPACING_SECONDS)
    total = 0.0
    for m in mailboxes:
        if m.get("hold"):
            continue
        full = min(m.get("cap") or EMAIL_PER_MAILBOX_24H, spacing)
        total += _sender_cap(m, full, limits["skip_warmup"]) / max(1, m.get("shared_by") or 1)
    return int(total + 1e-9)                                      # 1e-9: thirds add up to a whole again


def whatsapp_per_day(phones: list[dict], versions: int = VERSIONS, limits: dict | None = None) -> int:
    """phones: [{'age_days', 'paused', 'cap_25h'? (the device's own limit), 'shared_by'?, 'sent_before'?}].
    The tool's limit per 25 h as a day (50 -> 48), never above the owner's setting; all campaigns <= 30 each."""
    limits = owner_limits(limits)
    total = 0.0
    for p in phones:
        if p.get("paused"):
            continue
        tool = (p.get("cap_25h") or WHATSAPP_PER_PHONE_25H) * 24 // WHATSAPP_WINDOW_HOURS
        full = min(limits["whatsapp_per_phone_day"], int(tool))
        total += _sender_cap(p, full, limits["skip_warmup"]) / max(1, p.get("shared_by") or 1)
    return min(int(total + 1e-9), WHATSAPP_PER_CAMPAIGN_DAY * versions)


def calls_per_day(attempt_seconds: int = CALL_ATTEMPT_SECONDS, gap_seconds: int = CALL_GAP_SECONDS,
                  window_hours: float = CALL_WINDOW_HOURS, max_per_day: int = CALLS_MAX_PER_DAY) -> int:
    """One at a time: the window divided by (attempt + gap), never above the config max."""
    return min(max_per_day, int(window_hours * 3600 // max(1, attempt_seconds + gap_seconds)))


def per_day(facts: dict) -> dict:
    """facts: mailboxes, phones, calls {call_attempt_seconds?, call_gap_seconds?} (weekly/facts.py), versions?,
    calls_max_per_day?, limits? (the owner's Sending limits), off? {channel: why it sends 0}"""
    calls, off, limits = facts.get("calls") or {}, facts.get("off") or {}, facts.get("limits")
    caps = {"email": email_per_day(facts.get("mailboxes") or [], facts.get("email_window_hours", EMAIL_WINDOW_HOURS),
                                   limits),
            "whatsapp": whatsapp_per_day(facts.get("phones") or [], facts.get("versions", VERSIONS), limits),
            "call": calls_per_day(
                calls.get("call_attempt_seconds", CALL_ATTEMPT_SECONDS), calls.get("call_gap_seconds", CALL_GAP_SECONDS),
                max_per_day=facts.get("calls_max_per_day", CALLS_MAX_PER_DAY))}
    return {channel: 0 if channel in off else cap for channel, cap in caps.items()}


def weekly_capacity(facts: dict) -> dict:
    """Safe sends per week per channel: the daily cap x its days (calls Mon-Sat), never above the weekly lead budget."""
    budget = facts.get("leads_per_week")
    out = {}
    for channel, cap in per_day(facts).items():
        week = cap * (CALL_DAYS if channel == "call" else facts.get("working_days", WORKING_DAYS))
        out[channel] = min(week, budget) if budget is not None else week
    return out


def spread(weekly: int, per_day_cap: int, days: int = WORKING_DAYS, behind: int = 0) -> list[int]:
    """
    Sends per working day: the week's number spread evenly; `behind` (sends missed earlier) is caught up, but no day
    goes above its even share + 30% or above the channel's daily cap. What does not fit is left (never pushed).
    """
    base = [weekly // days + (1 if i < weekly % days else 0) for i in range(days)]
    base = [min(b, per_day_cap) for b in base]
    out = []
    for b in base:
        room = min(math.floor(b * CATCH_UP), per_day_cap - b, behind)
        out.append(b + max(room, 0))
        behind -= max(room, 0)
    return out

