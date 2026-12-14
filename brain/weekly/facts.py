"""
weekly/facts.py  -  the sending facts caps.py needs, read automatically (READ-ONLY; never written).

    email     view brain_email_mailboxes (CRM migration 028): every mailbox of the customer's email-tool workspace.
              A mailbox sends 0 (hold) unless it is CONNECTED, policy ENABLED, circuit not OPEN, not blocked_until a
              later time, has no ACTIVE safety hold, and its workspace is ACTIVE with no sending restriction.
              age_days = days since the mailbox was created (warm-up).
              The platform's Credentials tab (revenueos_project_credentials, 0023; never the secret) is the truth once
              the project has ANY email row there: a stored mailbox the tool does not list yet (no launch yet) = a NEW
              mailbox (new=True, age 0, warms up from week 1). A mailbox address used by n projects (a shared
              mailbox) is one real mailbox: each project counts 1/n of it (shared_by = n, caps.email_per_day).
              No store row at all = the old fallback: SENDER-EMAIL + SENDER-SMTP-PASSWORD answered and no mailbox
              row yet -> one NEW mailbox.
    whatsapp  public.whatsapp_devices (client_reference = customer): status 'connected' sends; anything else = paused.
              age_days = days since the phone was linked (created_at).
              'pending' / 'connecting' = configured, not connected yet -> a NEW phone (new=True, age 0, warms up).
    calls     view brain_call_pace (028): the real average attempt (ended - started = ring + talk) and the gap after a
              call, from voice.calls of the brain's own campaigns. No calls yet -> caps.py's defaults.
    calls_account the project's calling account (revenueos_brain_accounts.calls_account_status, set by the platform):
              created / reused = set up and working; credentials saved (the old columns or the store's `call` row)
              but no status yet = configured (counted, new);
              anything else -> off['call'] (calls capacity 0, with the reason).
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
        out.append({"mailbox_id": str(row["mailbox_id"]), "age_days": _age(row.get("created_at"), now),
                    "hold": why is not None, "why": why})
    return out


PHONE_CONFIGURED = {"pending", "connecting"}               # linked in the tool, not connected yet: warms up once it is


def phone_facts(rows: list[dict], now: datetime) -> list[dict]:
    out = []
    for r in rows:
        if r.get("status") in PHONE_CONFIGURED:
            out.append({"age_days": 0, "paused": False, "why": None, "new": True})
        else:
            out.append({"age_days": _age(r.get("created_at"), now), "paused": r.get("status") != "connected",
                        "why": None if r.get("status") == "connected" else f"status {r.get('status')}"})
    return out


SENDER_NEEDED = ("SENDER-EMAIL", "SENDER-SMTP-PASSWORD")
# A ticked channel that cannot send yet: its tasks wait with this status and start the Monday after it is connected.
WAITING = {"email": "waiting for a mailbox", "whatsapp": "waiting for a WhatsApp phone", "call": "waiting for a call account"}


def with_store(mailboxes: list[dict], store: list[dict]) -> list[dict]:
    """
    The email tool's mailboxes (mailbox_facts) + the Credentials tab's (store_rows). A stored mailbox the tool does
    not list yet = NEW (age 0); removed / failed rows never count. Every mailbox gets shared_by = the projects using
    its address, so a mailbox shared by two projects is booked once in total, half each.
    A stored row with no tool id (moved from the checklist, never connected from this project, e.g. a project that
    reuses another project's email account) is NEW only while the tool lists no mailbox (the old rule); a listed
    mailbox no row names takes those rows' share (shortcut: the view has no address to match them exactly).
    """
    def tool_id(row: dict) -> str | None:
        return (row.get("public") or {}).get("mailboxId") or None

    live = [r for r in store if not r.get("removed_at") and r.get("status") != "failed"]
    shared = {tool_id(r): r.get("shared_by") or 1 for r in live if tool_id(r)}
    unnamed = [r for r in live if not tool_id(r)]
    guess = max((r.get("shared_by") or 1 for r in unnamed), default=1)
    listed = {m.get("mailbox_id") for m in mailboxes}
    new = [r for r in live if tool_id(r) and tool_id(r) not in listed] + (unnamed if not mailboxes else [])
    return ([{**m, "shared_by": shared.get(m.get("mailbox_id"), guess)} for m in mailboxes]
            + [{"age_days": 0, "hold": False, "why": None, "new": True, "shared_by": r.get("shared_by") or 1}
               for r in new])


def configured_mailboxes(sender_codes: list[str], mailboxes: list[dict] | None) -> list[dict]:
    """The configured sender as one NEW mailbox, only while the customer has no mailbox row (not provisioned yet)."""
    if mailboxes or not all(code in sender_codes for code in SENDER_NEEDED):
        return []
    return [{"age_days": 0, "hold": False, "why": None, "new": True}]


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
    return {"status": row.get("calls_account_status"), "caller_line": bool(row.get("calls_did")),
            "configured": bool(row.get("configured"))}


NOT_CHOSEN = "not chosen on the checklist"
OUTREACH_CHANNELS = ("email", "whatsapp", "call")


def checklist_items(db, customer: str, columns: str):
    """A select on the project's active checklist's items, or None (no project / active checklist)."""
    projects = db.table("revenueos_projects").select("id").eq("brain_customer_key", customer).execute().data or []
    if not projects:
        return None
    checklists = (db.table("revenueos_checklists").select("id").eq("project_id", projects[0]["id"])
                    .eq("is_active", True).execute().data) or []
    if not checklists:
        return None
    return db.table("revenueos_checklist_items").select(columns).eq("checklist_id", checklists[0]["id"])


def channel_rows(db, customer: str) -> list[dict]:
    """The project's active checklist's CHANNELS answer row ([] = no project / checklist / answer)."""
    from intake_adapter import CHANNELS_CODE
    items = checklist_items(db, customer, "answer")
    return (items.eq("code", CHANNELS_CODE).execute().data or []) if items is not None else []


CREDENTIALS = "revenueos_project_credentials"


def project_id(db, customer: str) -> str | None:
    projects = db.table("revenueos_projects").select("id").eq("brain_customer_key", customer).execute().data or []
    return projects[0]["id"] if projects else None


def store_rows(db, customer: str, channel: str = "email") -> list[dict] | None:
    """
    The project's Credentials-tab rows of one channel (0023), removed ones too; email rows get shared_by = how many
    projects have a live row with that address. Never the secret column. None = no project or no table yet.
    """
    try:
        pid = project_id(db, customer)
        if pid is None:
            return None
        rows = (db.table(CREDENTIALS).select("address, public, status, removed_at").eq("project_id", pid)
                .eq("channel", channel).execute().data) or []
        live = [r["address"] for r in rows if not r.get("removed_at") and r.get("status") != "failed"]
        users = (db.table(CREDENTIALS).select("project_id, address, status").eq("channel", channel)
                 .is_("removed_at", "null").in_("address", live).execute().data or []) if live and channel == "email" else []
    except Exception:                                            # noqa: BLE001 -- before 0023: the old fields decide
        return None
    for row in rows:
        row["shared_by"] = len({u["project_id"] for u in users
                                if u.get("address") == row.get("address") and u.get("status") != "failed"}) or 1
    return rows


def sender_codes(db, customer: str) -> list[str]:
    """The old fallback: which checklist sender answers are filled in (codes only: an answer is never read)."""
    items = checklist_items(db, customer, "code")
    if items is None:
        return []
    return [r["code"] for r in items.in_("code", list(SENDER_NEEDED)).neq("answer", "").execute().data or []]


def chosen_channels(rows: list[dict]) -> list[str]:
    from intake_adapter import channel_codes
    return channel_codes(rows[0].get("answer") if rows else None)


def off_channels(facts: dict) -> dict:
    """{channel: why it sends 0}: not chosen on the checklist first, then a calling account not working."""
    off = {c: NOT_CHOSEN for c in OUTREACH_CHANNELS if facts.get("channels") is not None and c not in facts["channels"]}
    account = facts.get("calls_account")
    configured = account and account.get("configured") and not account["status"]    # saved, not made yet: counted
    if "call" not in off and account and account["status"] not in CALLS_WORKING and not configured:
        off["call"] = f"calling account {account['status'] or 'not set up'}"
    return off


def account_rows(db, customer: str) -> list[dict]:
    """
    The calling account's status + whether it has its own caller line (never the line itself or any secret). The
    Credentials store's `call` row (its existence only: the password / Vobiz token are in it) counts as saved
    credentials; the old plain columns are the fallback.
    """
    pid = project_id(db, customer)
    if pid is None:
        return []
    rows = (db.table("revenueos_brain_accounts").select("calls_account_status, calls_did, calls_user_email, calls_client_reference")
              .eq("project_id", pid).execute().data) or []
    stored = any(not r.get("removed_at") for r in store_rows(db, customer, "call") or [])
    return [{"calls_account_status": r.get("calls_account_status"),
             "calls_did": bool(r.get("calls_did")),
             "configured": bool(r.get("calls_user_email") or r.get("calls_client_reference") or stored)} for r in rows]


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
    try:                                                         # extra capacity only: unreadable = not counted
        if facts["mailboxes"] is not None:
            store = store_rows(db, customer)
            facts["mailboxes"] = (with_store(facts["mailboxes"], store) if store else      # the Credentials tab first
                                  facts["mailboxes"] + configured_mailboxes(sender_codes(db, customer), facts["mailboxes"]))
    except Exception as error:                                   # noqa: BLE001
        problems.append(f"sender: cannot read the stored mailboxes or the checklist's sender answers ({type(error).__name__})")
    facts["off"] = off_channels(facts)
    return facts, problems
