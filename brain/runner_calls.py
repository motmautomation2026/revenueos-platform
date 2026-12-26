"""
runner_calls.py
===============

Tool runner for Quickhowl 'calls' tasks (T7). Called by orchestrator.py 'run'.
Wraps quickhowl.py (same profile, same safety checks, same API calls) with the brain's rules.

FLOW (each step recorded in brain_tool_calls)
----
    1. contacts  FREE  the people T4 recorded for THIS run (this customer only). Every person with a
                       phone number is called: mobile, landline and unknown line types alike. Only a
                       person with no phone number at all is skipped and recorded.
                       TEST_MODE: real details, but the phone is one of TEST_CALL_NUMBERS (max 3).
                       REAL MODE needs REAL_CALLS_ENABLED = True (stays False until go-live) AND
                       QUICKHOWL_DND_HANDLED=true (DND is handled by the Quickhowl platform).
    2. request   FREE  company profile (LLM) + contacts + our reference, made ONCE; quickhowl.assert_safe()
    3. store     PAID  the SAVED request with auto_start = false: stored, nobody is called.
                       Crash or failure -> resent automatically (same reference -> duplicate: true).
    4. decision  call_start: who will be called, which numbers. yes -> start | no -> task stopped
                       (the campaign stays stored, nobody is called)
    5. start     PAID  the IDENTICAL request with auto_start = true. Crash -> resent ('already_started').
    6. done      right after the start: achieved = contacts launched; result.tracking = true. The start reply
                       still a DRAFT -> STOPPED at once (known issue 3) -> task_failed. campaign_monitor then keeps
                       the REAL numbers on the task (answered, interested, deals) and the call outcomes; later
                       tasks never wait for the calls to finish.
    A4: the CRM's do-not-contact list (runner_kit.dnc_filter / dnc_gate) when picking and again right before the
        start. Unreadable -> the task waits (CrmWait), nobody is called.

PLAN DATA
---------
    brain_customer_runs.understanding (runner_kit.run_understanding) + THIS task's work order.
    Never data/understanding.json or data/work_orders.json: those belong to the latest plan.

DEBUGGING
---------
    "no phone number among T4's people" (done, 0)   -> none of T4's people has a phone; see 'skipped'. Like "all
                                                       reached in 90 days" / "all worked in the CRM": done with 0
                                                       and that note (runner_kit.nothing_to_send), never a question
    "STOPPED: Real calls are off"                   -> by design until go-live (REAL_CALLS_ENABLED)
    "STOPPED: QUICKHOWL_DND_HANDLED is not true"    -> add QUICKHOWL_DND_HANDLED=true to .env (DND by Quickhowl)
    contacts_rejected                               -> numbers Quickhowl refused (bad, duplicate, do-not-call);
                                                       recorded in the T7 output and counted by the review
    "STOPPED: the campaign is still a DRAFT after start" -> the start did not take; check Quickhowl
    Every call: Supabase brain_tool_calls where idempotency_key like 'motm-%-call-%' or '<run_key>:T7:%'
"""

import json
import os
import uuid

from quickicp import TEST_MODE, ToolError
from runner_kit import (
    NothingToSend, RunnerContext, RunnerResult, contacts_split, dnc_filter, dnc_gate, list_clean, nothing_to_send,
    reuse_approval, version_hash, winner_output,
)
from state_store import owned_rows_output


# ================= REAL TOOLS =================

class RealCallTools:
    """The real calls: Supabase people, quickhowl profile + launch."""

    def __init__(self, run_key: str, task_id: str, understanding: dict, work_order: dict):
        """understanding: the run's (runner_kit.run_understanding); work_order: THIS task's. Never data/ files."""
        self.understanding, self.work_order = understanding, work_order

    def people(self, customer: str, ids: list[int]) -> list[dict]:
        """T4's people for THIS customer, each with its company joined (quickhowl's row format)."""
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

    def test_cap(self) -> int:
        """TEST_MODE: how many contacts at most (our test numbers, max quickhowl.MAX_TEST_CALLS)."""
        import quickhowl
        return min(len(quickhowl.test_numbers()), quickhowl.MAX_TEST_CALLS)

    def contacts(self, people: list[dict]) -> list[dict]:
        import quickhowl
        reason = quickhowl.real_calls_block_reason()
        if reason:
            raise ToolError(reason)
        return quickhowl.contacts_from_people(people)

    def dnd(self) -> tuple[bool, str]:
        """(DND confirmed as handled by Quickhowl?, the note recorded for the call start)."""
        import quickhowl
        return quickhowl.dnd_handled(), quickhowl.dnd_note()

    def account(self) -> str | None:
        """The calling account chosen for this customer NOW (run_for.py, from the platform)."""
        return (os.getenv("QUICKHOWL_CLIENT_REFERENCE") or "").strip() or None

    def build_request(self, contacts: list[dict], voice: dict | None = None, script: dict | None = None) -> dict:
        import quickhowl
        request = quickhowl.build_request(contacts, understanding=self.understanding,
                                          work_order=self.work_order, voice=voice, script=script)
        quickhowl.assert_safe(request)
        return request

    def launch(self, request: dict, auto_start: bool) -> dict:
        import quickhowl
        quickhowl.assert_safe(request)                  # checked again right before every send
        reply = quickhowl.call_api("POST", "/launch", body=quickhowl.with_secrets(request, auto_start=auto_start))
        if reply.get("start_status") == "blocked":
            raise ToolError(f"Quickhowl {'start' if auto_start else 'store'} blocked: {reply.get('start_reason')}")
        return reply

# ================= FAKE TOOLS (selftest only: no network, no LLM) =================

class FakeCallTools:
    """
    Canned Quickhowl for the orchestrator selftest. Counts every call.
        start_status  the campaign status the start reply carries ('draft' = known issue 3)
        crash_store / crash_start   crash INSIDE that launch call
    """

    def __init__(self, rows, start_status="running", test_numbers=("+919000000001", "+919000000002"),
                 crash_store=None, crash_start=None, dnd_handled=True, rejected=None):
        self.dnd_handled, self.rejected = dnd_handled, rejected or []
        self.rows, self.start_status = rows, start_status
        self.numbers = list(test_numbers)
        self.crash_store, self.crash_start = crash_store, crash_start
        self.calls = {"build": 0, "store": 0, "start": 0}

    def people(self, customer, ids):
        return [dict(r) for r in self.rows if r["customer"] == customer and r["id"] in ids]

    def test_cap(self):
        return min(len(self.numbers), 3)

    def contacts(self, people):
        if not TEST_MODE:
            raise ToolError("STOPPED: Real calls are off (REAL_CALLS_ENABLED = False; switched on at go-live).")
        return [{"name": p["full_name"], "phone": self.numbers[i], "company": p["company"].get("company_name")}
                for i, p in enumerate(people)]

    def build_request(self, contacts, voice=None, script=None):
        self.calls["build"] += 1
        self.script = script
        agent = voice or {"name": "Simran", "language": "hinglish"}
        return {"client_reference": "selftest", "reference": f"motm-selftest-call-{uuid.uuid4().hex[:12]}",
                "contacts": contacts, "agent": {"name": agent.get("name", "Simran"),
                                                "language": agent.get("language", "hinglish"),
                                                "system_prompt": (script or {}).get("system_prompt") or "auto prompt"}}

    def launch(self, request, auto_start):
        from runner_quickicp_accounts import SimulatedCrash
        kind = "start" if auto_start else "store"
        self.calls[kind] += 1
        if getattr(self, f"crash_{kind}") == self.calls[kind]:
            raise SimulatedCrash(f"crash during the Quickhowl {kind}")
        return {"reference": request["reference"], "duplicate": self.calls[kind] > 1,
                "start_status": ("already_started" if self.calls[kind] > 1 else "started") if auto_start else "pending",
                "contacts_rejected": list(self.rejected),
                "campaign": {"id": "01a2-selftest", "status": self.start_status if auto_start else "draft"}}

    def dnd(self):
        return self.dnd_handled, ("DND: handled by the Quickhowl platform (QUICKHOWL_DND_HANDLED=true)"
                                  if self.dnd_handled else "DND: not confirmed (test mode: our own numbers only)")


# ================= THE RUNNER =================

DO_NOT_CALL_WORDS = ("dnd", "do_not_call", "do-not-call", "do not call", "ndnc")


def is_do_not_call(entry) -> bool:
    """Code: a rejected contact whose reason names do-not-call (any field, any case)."""
    text = json.dumps(entry, ensure_ascii=False).lower()
    return any(word in text for word in DO_NOT_CALL_WORDS)


def rejected_contacts(ctx: RunnerContext) -> list:
    """Every contact Quickhowl rejected, from the saved store / start replies (no duplicates)."""
    found, seen = [], set()
    for step in ("store", "start"):
        for row in ctx.steps(step):
            if row["status"] == "done":
                for entry in (row["response"] or {}).get("contacts_rejected") or []:
                    key = json.dumps(entry, sort_keys=True, ensure_ascii=False)
                    if key not in seen:
                        seen.add(key)
                        found.append(entry)
    return found


def retry_words(retry: dict) -> str:
    """'Retry 1 of 2 (people not reached): calls run 16:00-19:00 Mon-Sat' (the question and the campaign name)."""
    from call_retry import MAX_TRIES, WINDOWS
    start, end = WINDOWS[retry["window"]]
    return (f"Retry {retry['round']} of {MAX_TRIES - 1} (people not reached, {retry['window']}): "
            f"calls run {start}-{end} Mon-Sat")


def as_retry(request: dict, retry: dict | None) -> dict:
    """A retry's request: its calling window (the tool's schedule) and a campaign name / description that say so.
    No retry = the request unchanged."""
    if not retry:
        return request
    from call_retry import schedule_of
    campaign = dict(request.get("campaign") or {})
    campaign["name"] = f"{campaign.get('name') or 'AI calls'} - retry {retry['round']} ({retry['window']})"[:255]
    campaign["description"] = (f"Retry {retry['round']} of the people not reached by {retry.get('of')} "
                               f"({retry['window']} calls)")
    return {**request, "campaign": campaign, "schedule": schedule_of(retry["window"])}


def run_calls(ctx: RunnerContext, tools) -> RunnerResult:
    """One call of the calls runner. Returns done / waiting / stopped / failed / running (or dry)."""
    task, customer = ctx.task, ctx.run["customer"]

    # 1. contacts: every person who has a phone number (FREE, done once). Line type is NOT a filter:
    #    mobile, landline and unknown are all dialled. Only a person with no phone at all is skipped.
    def pick():
        kept, crm_skipped, cooled = contacts_split(ctx)   # drop leads the CRM is working / reached in 90 days
        if not kept and crm_skipped:
            raise NothingToSend(f"STOPPED: all {len(crm_skipped)} of T4's contacts are already being worked in "
                            "the CRM; nothing to call.")
        people, cleaned = list_clean(ctx, "call", tools.people(customer, kept))   # duplicates, no contact, title
        callable_people, dnc_skipped = dnc_filter(ctx, "call", [p for p in people if (p.get("phone_number") or "").strip()])
        skipped = [{"person_id": p["id"], "name": p.get("full_name"), "phone_type": "no_number"}
                   for p in people if not (p.get("phone_number") or "").strip()]
        if not callable_people:
            raise NothingToSend(f"STOPPED: no phone number among T4's {len(people)} people"
                            + (f" that is not do-not-contact in the CRM ({len(dnc_skipped)} blocked)." if dnc_skipped else "."))
        if TEST_MODE:
            callable_people = callable_people[:tools.test_cap()]   # each one gets one of OUR test numbers
        return {"contacts": tools.contacts(callable_people), "person_ids": [p["id"] for p in callable_people],
                "skipped": skipped, "crm_skipped": crm_skipped, "dnc_skipped": dnc_skipped, "cooldown_skipped": cooled,
                "list_clean": cleaned}
    try:
        picked = ctx.free_call("contacts", pick, tool="supabase")
    except NothingToSend as nobody:          # nobody to call is not a fault: done with 0, no question
        return nothing_to_send(ctx, str(nobody))

    # 2. the request (profile by the LLM), made ONCE. The project's chosen voice (platform) shapes the
    #    agent; None keeps the default agent.
    from supabase_store import agent_voice, agent_script
    voice = agent_voice(customer)
    script_override = agent_script(customer)
    winner = (winner_output(ctx, "request") or {}).get("agent")      # W{n}-A: last week's winning script, as it was
    if winner and winner.get("system_prompt"):
        script_override = {k: winner.get(k) for k in ("welcome_message", "system_prompt", "language")}
    retry = (task.get("work_order") or {}).get("retry")       # call_retry.py: the people not reached, own window
    request = ctx.free_call("request",
                            lambda: as_retry(tools.build_request(picked["contacts"], voice=voice, script=script_override),
                                             retry),
                            tool="quickhowl")
    reference = request["reference"]

    # WHICH calling account the campaign goes to is chosen in the platform, and can still be changed
    # while the campaign has not been stored (for example: the customer's new account turned out to
    # have no phone number, so an existing account is used instead). Until the store has succeeded
    # it goes to the account chosen NOW; once stored, it stays with the account it was stored in.
    stored = [r for r in ctx.steps("store") if r["status"] == "done"]
    account = ((stored[-1]["response"] or {}).get("client_reference_used") if stored
               else getattr(tools, "account", lambda: None)())
    if account and request.get("client_reference") != account:
        request = {**request, "client_reference": account}

    def store():
        reply = tools.launch(request, auto_start=False)
        return {**reply, "client_reference_used": request.get("client_reference")} if isinstance(reply, dict) else reply

    if ctx.dry:
        lines = [f"Contacts:               {len(request['contacts'])} (all line types"
                 + (", TEST MODE: our TEST_CALL_NUMBERS only" if TEST_MODE else "") + ")",
                 f"Skipped:                {len(picked['skipped'])} with no phone number",
                 f"Left out (CRM):         {len(picked['crm_skipped'])} already being worked in the CRM",
                 "Would do:               store the campaign (nobody called), then ask you before dialling"]
        lines += [f"  {c.get('name')} | {c.get('company')} | phone {c.get('phone')}" for c in request["contacts"]]
        return RunnerResult("dry", output={"contacts": len(request["contacts"]), "skipped": len(picked["skipped"]),
                                           "crm_skipped": len(picked["crm_skipped"]), "lines": lines})

    # 3. store (PAID, auto_start false; the tool de-duplicates by our reference)
    ctx.resendable_call("store", f"{reference}:store", store,
                        {"reference": reference, "auto_start": False}, tool="quickhowl")

    # 4. a human decides before anyone is called
    started = [r for r in ctx.steps("start") if r["status"] == "done"]
    if not started:
        decisions = ctx.decisions("call_start")
        decision = decisions[-1] if decisions else None
        if decision and decision["status"] == "answered" and decision["answer"] == "no":
            return RunnerResult.stopped(f"calls not started (decision #{decision['id']}): {decision['reason']}. "
                                        "The campaign stays stored; nobody is called.")
        if not (decision and decision["status"] == "answered" and decision["answer"] == "yes"):
            agent = request.get("agent") or {}
            question = {
                "text": f"{task['task_id']}: START calling {len(request['contacts'])} contact(s)"
                        + f" [{tools.dnd()[1]}]"
                        + (" (TEST MODE: only our own test numbers ring)" if TEST_MODE else "")
                        + (f"? {retry_words(retry)}" if retry else "? Calls run 09:00-19:00 Mon-Sat")
                        + ", one at a time. yes = start, no = stop (nobody is called).",
                "reference": reference,
                "contacts": [{"name": c.get("name"), "company": c.get("company"), "phone": c.get("phone")}
                             for c in request["contacts"]],
                "version": version_hash({k: agent.get(k) for k in ("welcome_message", "system_prompt", "language",
                                                                  "voice_id")})}
            # the same script + voice a person approved before, never warned about: the brain says yes itself
            if decision is not None or not reuse_approval(ctx, "call_start", question):
                return RunnerResult.waiting("call_start", question)
        # A4: the CRM's do-not-contact list again, right before anyone is called (test numbers: ids only)
        dnc_gate(ctx, "call", picked["person_ids"], phones=[] if TEST_MODE else [c.get("phone") for c in request["contacts"]])
        # 5. start (PAID; the identical request with auto_start true)
        handled, note = tools.dnd()
        ctx.resendable_call("start", f"{reference}:start", lambda: tools.launch(request, auto_start=True),
                            {"reference": reference, "auto_start": True, "dnd_handled": handled, "dnd_note": note},
                            tool="quickhowl")

    start_rows = [r for r in ctx.steps("start") if r["status"] == "done"]
    reply = start_rows[-1]["response"] or {}
    if ((reply.get("campaign") or {}).get("status") or "").lower() == "draft":
        # Known issue 3: a draft never starts by itself.
        raise ToolError(f"STOPPED: campaign {reference} is still a DRAFT after start; nobody is being called. "
                        "Check it in Quickhowl, then answer retry.")

    # 6. done at launch (later tasks never wait); campaign_monitor keeps the real numbers on the task.
    rejected = rejected_contacts(ctx)
    launched = len(request["contacts"]) - len(rejected)          # the contacts Quickhowl took
    output = owned_rows_output(ctx.run, people_ids=picked["person_ids"], achieved=launched,
                               contacts_rejected=rejected, rejected_by_quickhowl=len(rejected),
                               rejected_do_not_call=sum(1 for r in rejected if is_do_not_call(r)),
                               dnd_confirmation=(start_rows[-1]["request"] or {}).get("dnd_note"),
                               target=len(request["contacts"]), reference=reference, campaign_id=(reply.get("campaign") or {}).get("id"),
                               skipped_landlines=picked["skipped"], skipped_crm_handled=picked["crm_skipped"],
                               dnc_skipped=picked.get("dnc_skipped") or [], cooldown_skipped=picked.get("cooldown_skipped") or [],
                               list_clean=picked.get("list_clean"), test_mode=TEST_MODE, tracking=not TEST_MODE,
                               **({"retry_of": retry.get("of"), "retry_round": retry.get("round"),
                                   "retry_window": retry.get("window")} if retry else {}))
    note = (f"campaign {reference} started for {launched} contact(s); results are tracked"
            + (" (TEST MODE: our test numbers)" if TEST_MODE else ""))
    return RunnerResult.done(launched, len(request["contacts"]), output, note)
