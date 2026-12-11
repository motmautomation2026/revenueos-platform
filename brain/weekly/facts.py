"""
weekly/facts.py  -  the sending facts caps.py needs, read automatically (READ-ONLY; never written).

    email     view brain_email_mailboxes (CRM migration 028): every mailbox of the customer's email-tool workspace.
              A mailbox sends 0 (hold) unless it is CONNECTED, policy ENABLED, circuit not OPEN, not blocked_until a
              later time, has no ACTIVE safety hold, and its workspace is ACTIVE with no sending restriction.
              age_days = days since the mailbox was created (warm-up).
    whatsapp  public.whatsapp_devices (client_reference = customer): status 'connected' sends; anything else = paused.
              age_days = days since the phone was linked (created_at).
    calls     view brain_call_pace (028): the real average attempt (ended - started = ring + talk) and the gap after a
              call, from voice.calls of the brain's own campaigns. No calls yet -> caps.py's defaults.
    calls_account the project's calling account (revenueos_brain_accounts.calls_account_status, set by the platform):
              created / reused = set up and working; anything else -> off['call'] (calls capacity 0, with the reason).
    channels  the customer's choice (the active checklist's CHANNELS answer, intake_adapter.channel_codes): a channel
              not chosen -> off[channel] = NOT_CHOSEN (capacity 0). No answer = email + whatsapp + call (as before);
              unreadable = None (never planned blind).
              No own caller line (calls_did) is only noted: the tool then dials from its default line.

read_facts(customer) -> (facts, problems). A source that cannot be read is None in facts and named in problems (the
caller refuses to plan that channel blind). The pure parts (mailbox_facts, phone_facts, call_facts) are selftested.
"""

from datetime import datetime, timezone

MAILBOX_OK = {"connection_state": "CONNECTED", "policy_state": "ENABLED"}


def _when(value) -> datetime | None:
    try:
        moment = datetime.fromisoformat(str(value).replace("Z", "+00:00").replace(" ", "T"))
    except (TypeError, ValueError):
        return None
    return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)


def _age(value, now: datetime) -> int:
    moment = _when(value)
    return max(0, (now - moment).days) if moment else 0          # unknown = brand new: the slowest warm-up


def mailbox_hold(row: dict, now: datetime) -> str | None:
    """Why this mailbox may not send now, or None."""
    if row.get("workspace_status") != "ACTIVE" or row.get("sending_restriction_reason"):
        return f"workspace {row.get('workspace_status')} {row.get('sending_restriction_reason') or ''}".strip()
    for field, wanted in MAILBOX_OK.items():
        if row.get(field) != wanted:
            return f"{field} {row.get(field)}"
    if row.get("circuit_state") == "OPEN":
        return "circuit OPEN"
    blocked = _when(row.get("blocked_until"))
    if blocked and blocked > now:
        return f"blocked until {row['blocked_until']}"
    if row.get("safety_hold"):
        return "safety hold ACTIVE"
    return None


def mailbox_facts(rows: list[dict], now: datetime) -> list[dict]:
    out = []
    for row in rows:
        if not row.get("mailbox_id"):
            continue                                              # a workspace with no mailbox
        why = mailbox_hold(row, now)
        out.append({"age_days": _age(row.get("created_at"), now), "hold": why is not None, "why": why})
    return out


def phone_facts(rows: list[dict], now: datetime) -> list[dict]:
    return [{"age_days": _age(r.get("created_at"), now), "paused": r.get("status") != "connected",
             "why": None if r.get("status") == "connected" else f"status {r.get('status')}"} for r in rows]


def call_facts(rows: list[dict]) -> dict:
    """{} when the customer has no measured calls (caps.py's defaults apply)."""
    row = rows[0] if rows else {}
    out = {}
    if row.get("avg_attempt_seconds"):
        out["call_attempt_seconds"] = int(row["avg_attempt_seconds"])
        out["call_attempts"] = int(row.get("attempts") or 0)
    if row.get("avg_gap_seconds") is not None and row.get("avg_attempt_seconds"):
        out["call_gap_seconds"] = int(row["avg_gap_seconds"])
    return out


CALLS_WORKING = {"created", "reused"}


def calls_account(rows: list[dict]) -> dict:
    """The project's calling account -> {'status', 'caller_line'}; no project / no account row = not set up."""
    row = rows[0] if rows else {}
    return {"status": row.get("calls_account_status"), "caller_line": bool(row.get("calls_did"))}


NOT_CHOSEN = "not chosen on the checklist"
OUTREACH_CHANNELS = ("email", "whatsapp", "call")


def channel_rows(db, customer: str) -> list[dict]:
    """The project's active checklist's CHANNELS answer row ([] = no project / checklist / answer)."""
    from intake_adapter import CHANNELS_CODE
    projects = db.table("revenueos_projects").select("id").eq("brain_customer_key", customer).execute().data or []
    if not projects:
        return []
    checklists = (db.table("revenueos_checklists").select("id").eq("project_id", projects[0]["id"])
                    .eq("is_active", True).execute().data) or []
    if not checklists:
        return []
    return (db.table("revenueos_checklist_items").select("answer").eq("checklist_id", checklists[0]["id"])
              .eq("code", CHANNELS_CODE).execute().data) or []


def chosen_channels(rows: list[dict]) -> list[str]:
    from intake_adapter import channel_codes
    return channel_codes(rows[0].get("answer") if rows else None)


def off_channels(facts: dict) -> dict:
    """{channel: why it sends 0}: not chosen on the checklist first, then a calling account not working."""
    off = {c: NOT_CHOSEN for c in OUTREACH_CHANNELS if facts.get("channels") is not None and c not in facts["channels"]}
    account = facts.get("calls_account")
    if "call" not in off and account and account["status"] not in CALLS_WORKING:
        off["call"] = f"calling account {account['status'] or 'not set up'}"
    return off


def account_rows(db, customer: str) -> list[dict]:
    """The calling account's status + whether it has its own caller line (never the line itself or any secret)."""
    projects = db.table("revenueos_projects").select("id").eq("brain_customer_key", customer).execute().data or []
    if not projects:
        return []
    rows = (db.table("revenueos_brain_accounts").select("calls_account_status, calls_did")
              .eq("project_id", projects[0]["id"]).execute().data) or []
    return [{"calls_account_status": r.get("calls_account_status"), "calls_did": bool(r.get("calls_did"))} for r in rows]


def read_facts(customer: str, now: datetime | None = None, db=None) -> tuple[dict, list[str]]:
    """FREE Supabase reads (SELECT only). Unreadable source -> None + a line in problems."""
    if db is None:
        from supabase_store import db
    now = now or datetime.now(timezone.utc)
    facts, problems = {}, []
    reads = {
        "mailboxes": (lambda: db.table("brain_email_mailboxes").select(
            "mailbox_id, workspace_status, sending_restriction_reason, connection_state, health_state, policy_state, "
            "circuit_state, blocked_until, created_at, safety_hold").eq("customer", customer).execute().data,
            lambda rows: mailbox_facts(rows, now), "brain_email_mailboxes (CRM migration 028)"),
        "phones": (lambda: db.table("whatsapp_devices").select("status, created_at")
                   .eq("client_reference", customer).execute().data,
                   lambda rows: phone_facts(rows, now), "whatsapp_devices"),
        "calls": (lambda: db.table("brain_call_pace").select("attempts, avg_attempt_seconds, avg_gap_seconds")
                  .eq("customer", customer).execute().data, call_facts, "brain_call_pace (CRM migration 028)"),
        "calls_account": (lambda: account_rows(db, customer), calls_account, "revenueos_brain_accounts"),
        "channels": (lambda: channel_rows(db, customer), chosen_channels, "the checklist's CHANNELS answer"),
    }
    for key, (fetch, shape, source) in reads.items():
        try:
            facts[key] = shape(fetch() or [])
        except Exception as error:                               # noqa: BLE001 -- unreadable = not planned blind
            facts[key] = None
            problems.append(f"{key}: cannot read {source} ({type(error).__name__})")
    facts["off"] = off_channels(facts)
    return facts, problems
