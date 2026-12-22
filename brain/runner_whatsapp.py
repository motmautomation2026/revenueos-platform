"""
runner_whatsapp.py
==================

Tool runner for the WhatsApp Agent 'messages' tasks. Called by orchestrator.py 'run'.
Wraps whatsapp_tool.py (the RevenueOS WhatsApp tool integration API) with the brain's rules.

FLOW (each step recorded in brain_tool_calls)
----
    0. account   FREE  a phone must be LINKED for this customer (platform WhatsApp tab -> scan QR). No account or
                       no phone -> WAITS (task stays 'running', nothing sent); the next 'run' starts it once linked.
    1. contacts  FREE  the people T4 recorded for THIS run that have a phone number. CRM-handled leads are
                       dropped (contacts_split). TEST_MODE: the phones are replaced by WHATSAPP_TEST_NUMBERS.
    2. message   FREE  one short template message (LLM), with {name}/{company} the tool fills per recipient.
    3. request   FREE  the /launch payload (auto_start false), made ONCE; the reference is reused on later runs.
    4. launch    PAID  store a DRAFT (nobody messaged). Crash/failure -> resent (same reference -> duplicate).
    5. samples   FREE  up to 3 of the template filled in with real contacts, shown in the approval decision.
    6. decision  whatsapp_send: who gets the message + 3 samples. yes -> approve + start | no -> stopped.
    7. approve   PAID  approve the DRAFT (resent on crash).
    8. start     PAID  start sending (the tool refuses if the phone is not connected). Resent on crash.
    9. done      right after the start: achieved = recipients launched; result.tracking = true. campaign_monitor
                       then keeps the REAL numbers on the task (delivered, read, replied, opted out, deals) and
                       watches pause_reason (slow pacing: ~50/day; later tasks never wait for it).
    A4: the CRM's do-not-contact list (runner_kit.dnc_filter / dnc_gate) when picking and again right before
        approve + start. Unreadable -> the task waits (CrmWait), never sends.

PLAN DATA
---------
    brain_customer_runs.understanding (runner_kit.run_understanding) + THIS task's work order.

DEBUGGING
---------
    "waiting: no WhatsApp phone is linked"      -> connect one on the project's WhatsApp tab; the next run starts it
    "no Indian mobile number among ..." (done, 0) -> none of T4's people has one; done with 0 and that note
                                                 (runner_kit.nothing_to_send), never a question
    "STOPPED: TEST_MODE but WHATSAPP_TEST_NUMBERS is not set" -> add it to the Brain env (safety)
    Every call: Supabase brain_tool_calls where idempotency_key like '<run_key>:T*:%' (tool 'whatsapp').
"""

import os
import re

from quickicp import TEST_MODE, ToolError
from runner_kit import (
    NothingToSend, RunnerContext, RunnerResult, contacts_split, dnc_filter, dnc_gate, list_clean, nothing_to_send,
    reuse_approval, version_hash, winner_feedback,
)
from state_store import owned_rows_output

SAMPLES_IN_DECISION = 3

# The platform appends " · via RevenueOS app: <who>" to every answered decision's reason (write.ts). Strip it
# from a feedback note so that attribution never reaches the LLM as part of the requested change.
_ATTRIBUTION = re.compile(r"\s*·\s*via RevenueOS app:[^·]*", re.IGNORECASE)


def _clean_feedback(reason: str) -> str:
    return _ATTRIBUTION.sub("", reason or "").strip()


# ================= REAL TOOLS =================

class RealWhatsAppTools:
    """The real WhatsApp tool: Supabase people + the integration API (account, launch, samples, approve, start)."""

    def __init__(self, run_key: str, task_id: str, understanding: dict, work_order: dict):
        self.understanding, self.work_order = understanding, work_order

    def people(self, customer: str, ids: list[int]) -> list[dict]:
        """T4's people for THIS customer, each with its company joined, in the given order."""
        from supabase_store import COMPANY_TABLE, PEOPLE_TABLE, db
        from company_match import effective_company   # the person's own company (all channels)
        people = (db.table(PEOPLE_TABLE).select("*").eq("customer", customer).in_("id", ids).execute().data)
        company_ids = sorted({p["company_id"] for p in people if p.get("company_id")})
        companies = ({c["id"]: c for c in db.table(COMPANY_TABLE).select("*").eq("customer", customer)
                      .in_("id", company_ids).execute().data} if company_ids else {})
        for person in people:
            person["company"] = effective_company(person, companies.get(person.get("company_id")) or {})
        order = {person_id: i for i, person_id in enumerate(ids)}
        return sorted(people, key=lambda p: order.get(p["id"], 10**9))

    def account(self, customer: str) -> dict | None:
        """The customer's WhatsApp account + devices, or None when the tool has no account for it (404)."""
        import whatsapp_tool
        try:
            return whatsapp_tool.call_api("GET", "/account", params={"client_reference": customer})
        except ToolError as error:
            if "HTTP 404" in str(error):
                return None
            raise

    def customer_profile(self, customer: str) -> dict:
        from supabase_store import customer_profile
        return customer_profile(customer)

    def write_messages(self, recipients: list[dict], profile: dict | None = None, feedback: str | None = None) -> list[str]:
        import whatsapp_tool
        return whatsapp_tool.write_messages(self.understanding, self.work_order, recipients, profile, feedback)

    def build_request(self, customer: str, recipients: list[dict], messages: list[str], device=None) -> dict:
        import whatsapp_tool
        return whatsapp_tool.build_request(customer, recipients, messages, device)

    def launch(self, request: dict) -> dict:
        import whatsapp_tool
        return whatsapp_tool.call_api("POST", "/launch", body=request)

    def samples(self, reference: str, customer: str) -> list[dict]:
        import whatsapp_tool
        reply = whatsapp_tool.call_api("GET", f"/campaigns/{reference}/samples",
                                       params={"client_reference": customer})
        return (reply.get("samples") or [])[:SAMPLES_IN_DECISION]

    def approve(self, reference: str, customer: str) -> dict:
        import whatsapp_tool
        return whatsapp_tool.call_api("POST", f"/campaigns/{reference}/approve", body={"client_reference": customer})

    def start(self, reference: str, customer: str) -> dict:
        import whatsapp_tool
        return whatsapp_tool.call_api("POST", f"/campaigns/{reference}/start", body={"client_reference": customer})

    def status(self, reference: str, customer: str) -> dict:
        import whatsapp_tool
        return whatsapp_tool.call_api("GET", f"/campaigns/{reference}", params={"client_reference": customer})

    def draft_references(self, customer: str) -> list[str]:
        from supabase_store import whatsapp_draft_references
        return whatsapp_draft_references(customer)

    def cancel(self, reference: str, customer: str) -> dict:
        import whatsapp_tool
        return whatsapp_tool.call_api("POST", f"/campaigns/{reference}/cancel", body={"client_reference": customer})

    def test_numbers(self) -> list[str]:
        import whatsapp_tool
        return whatsapp_tool.test_numbers()


# ================= FAKE TOOLS (selftest only: no network, no LLM) =================

class FakeWhatsAppTools:
    """Canned WhatsApp tool for the selftest. Counts calls; the status walks through `statuses`."""

    def __init__(self, rows, connected=True, statuses=("running", "completed"),
                 test_numbers=("919000000001", "919000000002"), crash_launch=None, crash_start=None, signup_url=None):
        self.rows, self.connected, self.statuses = rows, connected, list(statuses)
        self.signup_url = signup_url      # own product: short message + the sign-up question, no contact block
        self.numbers = list(test_numbers)
        self.crash_launch, self.crash_start = crash_launch, crash_start
        self.calls = {"launch": 0, "samples": 0, "approve": 0, "start": 0, "status": 0}
        self.last = None

    def people(self, customer, ids):
        order = {pid: i for i, pid in enumerate(ids)}
        rows = [dict(r) for r in self.rows if r["customer"] == customer and r["id"] in ids]
        return sorted(rows, key=lambda p: order.get(p["id"], 10**9))

    def account(self, customer):
        return {"exists": True, "connected": self.connected,
                "devices": [{"id": 1, "name": "test", "phone": "918000000000",
                             "status": "connected" if self.connected else "disconnected"}]}

    def customer_profile(self, customer):
        return {"company_name": "MOTM", "website": "https://example.com", "email": "sales@example.com"}

    def write_messages(self, recipients, profile=None, feedback=None):
        if self.signup_url:
            from email_tool import SIGNUP_CTA
            return [f"Hi {(r.get('name') or 'there').split()[0]}, QuickICP finds your buyers.\n\n"
                    + SIGNUP_CTA.format(link=self.signup_url) for r in recipients]
        return [f"\U0001f6a8 Hook for {(r.get('name') or 'there').split()[0]}\n\n"
                f"Hi {(r.get('name') or 'there').split()[0]}, Greetings from MOTM\n\n\U0001f3ed About Us\nWe help teams.\n\n"
                "\U0001f310 https://example.com" for r in recipients]

    def build_request(self, customer, recipients, messages, device=None):
        out = [{**r, "message": m} for r, m in zip(recipients, messages)]
        return {"reference": f"MOTM-{customer.upper()}-WA-selftest", "client_reference": customer,
                "auto_start": False, "message": {"template": "Hi {name}?"}, "recipients": out, "device": device}

    def launch(self, request):
        from runner_quickicp_accounts import SimulatedCrash
        self.calls["launch"] += 1
        if self.crash_launch == self.calls["launch"]:
            raise SimulatedCrash("crash during the WhatsApp launch")
        self.last = request
        return {"campaign_id": 1, "reference": request["reference"], "status": "draft",
                "recipients_created": len(request["recipients"]), "duplicate": self.calls["launch"] > 1}

    def samples(self, reference, customer):
        self.calls["samples"] += 1
        return [{"phone": r["phone"], "contact_name": r.get("name"), "text": r.get("message")}
                for r in (self.last or {}).get("recipients", [])[:SAMPLES_IN_DECISION]]

    def approve(self, reference, customer):
        self.calls["approve"] += 1
        return {"reference": reference, "status": "draft", "approved": True}

    def start(self, reference, customer):
        from runner_quickicp_accounts import SimulatedCrash
        self.calls["start"] += 1
        if self.crash_start == self.calls["start"]:
            raise SimulatedCrash("crash during the WhatsApp start")
        return {"reference": reference, "status": "running"}

    def status(self, reference, customer):
        self.calls["status"] += 1
        status = self.statuses[min(self.calls["status"] - 1, len(self.statuses) - 1)]
        return {"reference": reference, "status": status,
                "messages": {"sent": len((self.last or {}).get("recipients", [])) if status == "completed" else 0},
                "replied": 0}

    def draft_references(self, customer):
        return []

    def cancel(self, reference, customer):
        return {"reference": reference, "status": "cancelled"}

    def test_numbers(self):
        return list(self.numbers)


# ================= THE RUNNER =================

# Work order fields that differ between weeks / versions but not the messages' content (the version hash skips them).
NOT_CONTENT = {"task_id", "work_order_id", "target", "depends_on", "week", "week_start", "split", "variant",
               "content_from", "manager", "share", "challenge", "approach"}


def message_version(work_order: dict, notes: list[str], profile) -> str:
    """The WhatsApp version: what the messages are written from (work order content, the angle, notes, profile)."""
    angle = work_order.get("approach") or work_order.get("challenge")    # W{n}-A carries the winner's angle as 'approach'
    return version_hash({"work_order": {k: v for k, v in work_order.items() if k not in NOT_CONTENT}, "angle": angle,
                         "notes": notes, "profile": profile})


def _pick(ctx: RunnerContext, tools, customer: str) -> dict:
    """Recipients for this run (an Indian mobile required, CRM-handled dropped, TEST_MODE -> our test numbers)."""
    import whatsapp_tool
    kept, crm_skipped, cooled = contacts_split(ctx)
    if not kept and crm_skipped:
        raise NothingToSend(f"STOPPED: all {len(crm_skipped)} contact(s) are already being worked in the CRM; "
                        "nothing to message on WhatsApp.")
    from supabase_store import indian_mobile
    people, cleaned = list_clean(ctx, "whatsapp", tools.people(customer, kept))   # duplicates, no contact, title
    # WhatsApp only to one Indian mobile (+91XXXXXXXXXX); a comma list / landline / US number is never sent as is.
    people = [{**p, "phone_number": indian_mobile(p.get("phone_number"))} for p in people]
    with_phone, dnc_skipped = dnc_filter(ctx, "whatsapp", [p for p in people if p["phone_number"]])
    skipped = [{"person_id": p["id"], "name": p.get("full_name")} for p in people if not p["phone_number"]]
    if not with_phone:
        raise NothingToSend(f"STOPPED: no Indian mobile number among the {len(people)} contact(s) for WhatsApp"
                        + (f" that is not do-not-contact in the CRM ({len(dnc_skipped)} blocked)." if dnc_skipped else "."))
    recipients = [whatsapp_tool.to_recipient(p) for p in with_phone]
    person_ids = [p["id"] for p in with_phone]
    if TEST_MODE:
        numbers = tools.test_numbers()
        if not numbers:
            raise ToolError("STOPPED: TEST_MODE but WHATSAPP_TEST_NUMBERS is not set; refusing to message real "
                            "numbers in a test. Add WHATSAPP_TEST_NUMBERS to the Brain env.")
        recipients = [{**r, "phone": numbers[i % len(numbers)]} for i, r in enumerate(recipients[:len(numbers)])]
        person_ids = person_ids[:len(recipients)]
    return {"recipients": recipients, "person_ids": person_ids, "skipped": skipped, "crm_skipped": crm_skipped,
            "dnc_skipped": dnc_skipped, "cooldown_skipped": cooled, "list_clean": cleaned}


def run_whatsapp(ctx: RunnerContext, tools) -> RunnerResult:
    """One call of the WhatsApp runner. Returns done / waiting / stopped / failed / running (or dry)."""
    task, customer = ctx.task, ctx.run["customer"]

    # 0. a phone must be linked (platform WhatsApp tab). No account / no phone -> WAIT (like CrmWait): the task
    #    stays 'running' and the next 'run' re-checks, so it starts by itself once a phone is linked.
    account = tools.account(customer)
    if not account or not account.get("connected"):
        return RunnerResult.running(
            "waiting: " + ("no WhatsApp account exists for this customer yet" if not account
                           else "no WhatsApp phone is linked for this customer")
            + ". Link one on the project's Credentials or WhatsApp tab (scan the QR); the next run starts it.")
    # Send from the CONNECTED device (the account may hold several; the tool rejects an ambiguous launch).
    device = next((d.get("id") for d in (account.get("devices") or []) if d.get("status") == "connected"), None)

    # 1. recipients (FREE)
    try:
        picked = ctx.free_call("contacts", lambda: _pick(ctx, tools, customer), tool="supabase")
    except NothingToSend as nobody:          # nobody to message is not a fault: done with 0, no question
        return nothing_to_send(ctx, str(nobody))

    # 2. messages (FREE, LLM) — a STRUCTURED message per recipient (personalized hook + the company profile
    #    sections + a contact block from the checklist). + 3. request (FREE). Regenerated each "Improve" round.
    #    Each answered 'feedback' (Improve) decision is a round: the messages + request are keyed by round so a
    #    new round rewrites them (with the reviewer's note) under a new reference/draft.
    feedbacks = [d for d in ctx.decisions("whatsapp_send") if d["status"] == "answered" and d["answer"] == "feedback"]
    round_n = len(feedbacks)
    # Apply ALL the reviewer's change requests cumulatively (not just the latest), each cleaned of the
    # "via RevenueOS app" attribution, so every round's request keeps being honoured.
    # W{n}-A: last week's winner's notes first (it was rewritten with them), then this task's own
    notes = [_clean_feedback(r) for r in winner_feedback(ctx, "whatsapp_send")] + [_clean_feedback(d["reason"]) for d in feedbacks]
    feedback_note = "\n".join(f"- {note}" for note in notes if note) or None
    profile = ctx.free_call("profile", lambda: tools.customer_profile(customer), tool="supabase")
    messages = ctx.free_call("messages", lambda: tools.write_messages(picked["recipients"], profile, feedback_note),
                             seq=(round_n or None), tool="whatsapp")
    request = ctx.free_call("request", lambda: tools.build_request(customer, picked["recipients"], messages, device),
                            seq=(round_n or None), tool="whatsapp")
    reference = request["reference"]

    if ctx.dry:
        lines = [f"Recipients:   {len(request['recipients'])}"
                 + (" (TEST MODE: WHATSAPP_TEST_NUMBERS only)" if TEST_MODE else ""),
                 f"Skipped:      {len(picked['skipped'])} with no phone number",
                 f"Left out:     {len(picked['crm_skipped'])} already being worked in the CRM",
                 f"Sample msg:   {messages[0] if messages else '(none)'}",
                 "Would do:     store a DRAFT (one personalized message per contact), then ask you before sending"]
        return RunnerResult("dry", output={"recipients": len(request["recipients"]),
                                           "sample": messages[0] if messages else None, "lines": lines})

    # 4. launch a DRAFT (PAID; the tool de-duplicates by our reference)
    ctx.resendable_call("launch", f"{reference}:launch", lambda: tools.launch(request),
                        {"reference": reference, "auto_start": False}, tool="whatsapp")

    # Remove THIS task's superseded drafts (an earlier Improve round launched under another reference), only
    # while still drafts. Never another task's: two WhatsApp tasks waiting at once cancelled each other
    # (QuickICP 2026-12-r2, 409 'already cancelled' on start). Best-effort, but a failure is logged.
    own_old = {(row.get("request") or {}).get("reference") for row in ctx.steps("launch")} - {reference, None}
    if own_old:
        for old_ref in sorted(own_old & set(tools.draft_references(customer))):
            try:
                tools.cancel(old_ref, customer)
            except ToolError as error:
                from orch import brain_log
                brain_log.write("WARNING", f"whatsapp: could not cancel {task['task_id']}'s old draft {old_ref}",
                                error=error)

    # 5./6. a human approves (yes), stops (no), or asks to Improve (feedback -> regenerated above, re-ask).
    started = [r for r in ctx.steps("start") if r["status"] == "done"]
    if not started:
        decisions = ctx.decisions("whatsapp_send")
        latest = decisions[-1] if decisions else None
        decided = latest["answer"] if (latest and latest["status"] == "answered") else None
        if decided == "no":
            return RunnerResult.stopped(f"WhatsApp not sent (decision #{latest['id']}): {latest['reason']}. "
                                        "The campaign stays a draft; nobody is messaged.")
        if decided != "yes":
            # No decision yet, OR the last answer was 'feedback' (messages regenerated above): ask again with
            # the fresh samples. A new whatsapp_send decision is opened for this round.
            samples = ctx.free_call("samples", lambda: tools.samples(reference, customer),
                                    seq=ctx.next_seq("samples"), tool="whatsapp")
            question = {
                "text": f"{task['task_id']}: SEND WhatsApp to {len(request['recipients'])} contact(s)"
                        + (" (TEST MODE: only WHATSAPP_TEST_NUMBERS)" if TEST_MODE else "")
                        + "? yes = send | no = stop (nobody messaged) | Improve = rewrite with your note.",
                "reference": reference,
                "message": messages[0] if messages else "",
                "samples": [{"name": s.get("contact_name"), "phone": s.get("phone"),
                             "for": s.get("contact_name") or s.get("phone"), "text": s.get("text")}
                            for s in samples],
                "version": message_version(task.get("work_order") or {}, notes, profile)}
            # the same version a person approved before (no Improve round since), never warned about: yes by the brain
            if latest is not None or not reuse_approval(ctx, "whatsapp_send", question):
                return RunnerResult.waiting("whatsapp_send", question)
        # A4: the CRM's do-not-contact list again, right before anything is sent (test numbers: ids only)
        dnc_gate(ctx, "whatsapp", picked["person_ids"], phones=[] if TEST_MODE else
                 [r.get("phone") for r in request["recipients"]])
        # 7. approve + 8. start (PAID; resent on crash)
        ctx.resendable_call("approve", f"{reference}:approve", lambda: tools.approve(reference, customer),
                            {"reference": reference}, tool="whatsapp")
        ctx.resendable_call("start", f"{reference}:start", lambda: tools.start(reference, customer),
                            {"reference": reference}, tool="whatsapp")

    # 9. done at launch (later tasks never wait); campaign_monitor keeps the real numbers on the task.
    target = len(request["recipients"])
    output = owned_rows_output(ctx.run, people_ids=picked["person_ids"], achieved=target, target=target,
                               reference=reference, sample_message=(messages[0] if messages else None),
                               skipped_no_phone=picked["skipped"], skipped_crm_handled=picked["crm_skipped"],
                               dnc_skipped=picked.get("dnc_skipped") or [], cooldown_skipped=picked.get("cooldown_skipped") or [],
                               list_clean=picked.get("list_clean"), test_mode=TEST_MODE, tracking=not TEST_MODE)
    note = (f"WhatsApp campaign {reference} started for {target} recipient(s); results are tracked"
            + (" (TEST MODE: WHATSAPP_TEST_NUMBERS)" if TEST_MODE else ""))
    return RunnerResult.done(target, target, output, note)
