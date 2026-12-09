"""
weekly/caps.py  -  every sending limit in one place (pure, no I/O). The brain never plans above these.

    email     per mailbox: the tool's policy 50 per 24 h, at least 60 s apart, only inside the sending window;
              a new mailbox ramps up (WARMUP); a mailbox on a safety hold sends 0.
    whatsapp  per phone: 50 per 25 h (the tool's rolling window); one campaign at most 30 a day; a new phone ramps up;
              a paused / disconnected phone sends 0.
    calls     only inside the calling window, one call at a time per client (+ 20-40 s preparation per dial).
    leads     the lead budget: people per week. One batch gets every channel, so no channel sends to more people.

weekly_capacity(facts) -> {channel: safe sends per week}; per_day(facts) -> the daily caps behind it.
spread(weekly, per_day_cap, days, behind) -> sends per working day: even, catch-up at most +30%, never above the cap.
"""

import math

EMAIL_PER_MAILBOX_24H = 50
EMAIL_SPACING_SECONDS = 60
EMAIL_WINDOW_HOURS = 8.5                 # the tool's default window 09:00-17:30
WHATSAPP_PER_PHONE_25H = 50
WHATSAPP_PER_CAMPAIGN_DAY = 30
CALL_WINDOW_HOURS = 10.0                 # Quickhowl's default 09:00-19:00 (campaign_monitor.config.CALL_WINDOW)
CALL_SECONDS = 30                        # average call length, measured on our Quickhowl calls (crm_calls)
CALL_PREP_SECONDS = 30                   # 20-40 s preparation before each dial
WORKING_DAYS = 5
VERSIONS = 2                             # each channel runs 2 versions (2 campaigns) a week
CATCH_UP = 0.30                          # a day may send at most 30% more than its even share to catch up
# Warm-up for a new mailbox / phone: (age in days below which, max per day). Older = the full policy.
WARMUP = ((7, 10), (14, 20), (21, 35))


def warmup_cap(age_days: int, full: int) -> int:
    for below, cap in WARMUP:
        if age_days < below:
            return min(cap, full)
    return full


def email_per_day(mailboxes: list[dict], window_hours: float = EMAIL_WINDOW_HOURS) -> int:
    """mailboxes: [{'age_days': int, 'hold': bool}]. Spacing inside the window can cap below 50 for short windows."""
    full = min(EMAIL_PER_MAILBOX_24H, int(window_hours * 3600 // EMAIL_SPACING_SECONDS))
    return sum(0 if m.get("hold") else warmup_cap(int(m["age_days"]), full) for m in mailboxes)


def whatsapp_per_day(phones: list[dict], versions: int = VERSIONS) -> int:
    """phones: [{'age_days': int, 'paused': bool}]. 50 per 25 h = 48 per day; all campaigns together <= 30 each."""
    full = WHATSAPP_PER_PHONE_25H * 24 // 25
    per_phones = sum(0 if p.get("paused") else warmup_cap(int(p["age_days"]), full) for p in phones)
    return min(per_phones, WHATSAPP_PER_CAMPAIGN_DAY * versions)


def calls_per_day(window_hours: float = CALL_WINDOW_HOURS, call_seconds: int = CALL_SECONDS,
                  prep_seconds: int = CALL_PREP_SECONDS) -> int:
    """One at a time: the window divided by (call + preparation)."""
    return int(window_hours * 3600 // (call_seconds + prep_seconds))


def per_day(facts: dict) -> dict:
    """facts: mailboxes, phones, call_window_hours?, call_seconds?, email_window_hours?, versions?, calls_off?"""
    versions = facts.get("versions", VERSIONS)
    return {"email": email_per_day(facts.get("mailboxes") or [], facts.get("email_window_hours", EMAIL_WINDOW_HOURS)),
            "whatsapp": whatsapp_per_day(facts.get("phones") or [], versions),
            "call": 0 if facts.get("calls_off") else calls_per_day(facts.get("call_window_hours", CALL_WINDOW_HOURS),
                                                                   facts.get("call_seconds", CALL_SECONDS))}


def weekly_capacity(facts: dict) -> dict:
    """Safe sends per week per channel: the daily cap x working days, never more than the weekly lead budget."""
    days = facts.get("working_days", WORKING_DAYS)
    budget = facts.get("leads_per_week")
    out = {}
    for channel, cap in per_day(facts).items():
        week = cap * days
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
