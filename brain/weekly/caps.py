"""
weekly/caps.py  -  every sending limit in one place (pure, no I/O). The brain never plans above these.

    email     per mailbox: the tool's policy 50 per 24 h, at least 60 s apart, only inside the sending window;
              a new mailbox ramps up (WARMUP); a mailbox on a safety hold sends 0. A campaign sends from EVERY
              connected mailbox (the email tool's rotation), each warming up on its own. A mailbox shared by n
              projects (shared_by, weekly/facts.py) gives each 1/n of its cap, so it is never double-booked.
    whatsapp  per phone: 50 per 25 h (the tool's rolling window); one campaign at most 30 a day; a new phone ramps up;
              a paused / disconnected phone sends 0.
    calls     09:00-19:00 Mon-Sat, one call at a time per client: the window / the real average attempt (ring + talk,
              + the gap before the next call; weekly/facts.py reads them), at most CALLS_MAX_PER_DAY.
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
CALL_WINDOW_HOURS = 10.0                 # 09:00-19:00 (campaign_monitor.config.CALL_WINDOW)
CALL_DAYS = 6                            # Mon-Sat
CALL_ATTEMPT_SECONDS = 150               # until the customer has calls: ring + talk (measured 2026-12-09: 156 s)
CALL_GAP_SECONDS = 30                    # until measured: 20-40 s preparation before each dial
CALLS_MAX_PER_DAY = 150                  # config max, whatever the measured pace allows
WORKING_DAYS = 5                         # email and WhatsApp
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
    """mailboxes: [{'age_days': int, 'hold': bool, 'shared_by'?: int}]. Spacing inside the window can cap below 50
    for short windows; a shared mailbox counts its share (floor of the total)."""
    full = min(EMAIL_PER_MAILBOX_24H, int(window_hours * 3600 // EMAIL_SPACING_SECONDS))
    return int(sum(0 if m.get("hold") else warmup_cap(int(m["age_days"]), full) / max(1, m.get("shared_by") or 1)
                   for m in mailboxes) + 1e-9)                  # 1e-9: thirds add up to a whole again


def whatsapp_per_day(phones: list[dict], versions: int = VERSIONS) -> int:
    """phones: [{'age_days': int, 'paused': bool}]. 50 per 25 h = 48 per day; all campaigns together <= 30 each."""
    full = WHATSAPP_PER_PHONE_25H * 24 // 25
    per_phones = sum(0 if p.get("paused") else warmup_cap(int(p["age_days"]), full) for p in phones)
    return min(per_phones, WHATSAPP_PER_CAMPAIGN_DAY * versions)


def calls_per_day(attempt_seconds: int = CALL_ATTEMPT_SECONDS, gap_seconds: int = CALL_GAP_SECONDS,
                  window_hours: float = CALL_WINDOW_HOURS, max_per_day: int = CALLS_MAX_PER_DAY) -> int:
    """One at a time: the window divided by (attempt + gap), never above the config max."""
    return min(max_per_day, int(window_hours * 3600 // max(1, attempt_seconds + gap_seconds)))


def per_day(facts: dict) -> dict:
    """facts: mailboxes, phones, calls {call_attempt_seconds?, call_gap_seconds?} (weekly/facts.py), versions?,
    calls_max_per_day?, off? {channel: why it sends 0} (not chosen on the checklist, calling account not working)"""
    calls, off = facts.get("calls") or {}, facts.get("off") or {}
    caps = {"email": email_per_day(facts.get("mailboxes") or [], facts.get("email_window_hours", EMAIL_WINDOW_HOURS)),
            "whatsapp": whatsapp_per_day(facts.get("phones") or [], facts.get("versions", VERSIONS)),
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

