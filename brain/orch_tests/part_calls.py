"""
orch_tests/part_calls.py
========================

Part 'calls' (Quickhowl runner).
Moved unchanged from orchestrator_selftest.py (2026-10-16). Run through: python orchestrator.py selftest.
"""

from datetime import datetime, timezone
from orchestrator import *
from orch_tests.common import expect, outreach_fixture, raises, sweep_selftest_runs


def capture_error(function):
    try:
        function()
    except Exception as error:                     # noqa: BLE001
        return error
    return None


def selftest_calls() -> bool:
    """Calls runner (T7) with FakeCallTools, + Quickhowl safety checks (no network, no LLM, no calls)."""
    import contextlib
    import io
    import quickhowl
    from runner_calls import FakeCallTools
    from runner_quickicp_accounts import SimulatedCrash
    customer = "selftest-" + datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-%f")
    print(f"\nOrchestrator CALLS selftest (fake Quickhowl): customer '{customer}'")
    real_entry = WIRED_RUNNERS["calls"]
    ok = False
    # Line type is not a filter any more: the mobile, the landline (2nd) and the unknown (3rd) are all
    # called. Only the last person, who has no phone number, is skipped.
    phones = ["+919811300501", "+911126142451", "+918126409111", "+919694757222", ""]
    rows = [{"id": 911 + i, "customer": customer, "full_name": f"Caller {i}", "phone_number": phone,
             "email": f"caller{i}@prospect.test", "company": {"company_name": f"C{i}"}} for i, phone in enumerate(phones)]

    def setup(month, fake):
        WIRED_RUNNERS["calls"] = (real_entry[0], lambda ctx: fake)
        return outreach_fixture(customer, month, "Quickhowl", "calls", [r["id"] for r in rows])

    def t2(run):
        return [t for t in get_tasks(run["id"]) if t["task_id"] == "T2"][0]

    def decision(run, kind="call_start"):
        found = [d for d in get_decisions(run["id"]) if d["kind"] == kind]
        return found[-1] if found else None

    def started(month, fake):
        run = setup(month, fake)
        cmd_run(customer, month)
        cmd_answer(customer, decision(run)["id"], "yes", "call our test phones")
        return run

    import runner_calls
    from state_store import record_decision, update_task
    saved_flags = (quickhowl.TEST_MODE, quickhowl.REAL_CALLS_ENABLED)
    real_reuse = runner_calls.reuse_approval                       # every test shares one customer: reuse only in Q3c-e
    runner_calls.reuse_approval = lambda ctx, kind, question, field_name="version": None
    try:
        # Q1-Q3. all line types called; test numbers only; stored -> call_start -> start -> done at launch
        fake = FakeCallTools(rows)
        run = setup("2029-07", fake)
        cmd_run(customer, "2029-07")
        q = decision(run)["question"]
        expect("Q1 TEST MODE: 2 contacts (2 test numbers), our numbers only; stored, nobody called",
               [c["phone"] for c in q["contacts"]] == ["+919000000001", "+919000000002"]
               and fake.calls["store"] == 1 and fake.calls["start"] == 0 and t2(run)["waiting_for"] == "call_start")
        cmd_answer(customer, decision(run)["id"], "yes", "call our test phones")
        cmd_run(customer, "2029-07")
        task = t2(run)
        expect("Q3 yes -> start -> done at launch: 2 launched, campaign id kept; the no-phone person is the only "
               "one skipped (line type is not a filter); test mode -> not tracked; nobody DNC-blocked",
               fake.calls["start"] == 1 and task["status"] == "done" and task["achieved_number"] == 2
               and task["result"]["campaign_id"] == "01a2-selftest" and task["result"]["tracking"] is False
               and [s["phone_type"] for s in task["result"]["skipped_landlines"]] == ["no_number"]
               and task["result"]["dnc_skipped"] == [] and "outcomes" not in task["result"])
        expect("Q3b the automatic list clean ran before the pick and its counts are on the task (nobody dropped)",
               task["result"]["list_clean"] == {"checked": 5, "kept": 5, "dropped": {}})

        # Q3c-e. approval reuse: the same script version a person approved (Q3), never warned about -> the brain says yes
        runner_calls.reuse_approval = real_reuse
        first, first_run = task, run
        try:
            fake = FakeCallTools(rows)
            run = setup("2034-01", fake)
            cmd_run(customer, "2034-01")
            d = decision(run)
            expect("Q3c the same call script version (hash) as Q3's 'yes', same test mode, no warning -> answered "
                   "'yes' by the brain, started without a person",
                   d["status"] == "answered" and d["decided_by"] == "brain"
                   and d["question"]["version"] == decision(first_run)["question"]["version"]
                   and fake.calls["start"] == 1 and t2(run)["status"] == "done")
            record_decision(run["id"], "campaign_health", "keep", "user", "bounce", task_row_id=t2(run)["id"])
            fake = FakeCallTools(rows)
            run = setup("2034-02", fake)
            cmd_run(customer, "2034-02")
            expect("Q3d that version got a campaign_health warning -> a person is asked again",
                   decision(run)["status"] == "open" and fake.calls["start"] == 0)
            fake = FakeCallTools(rows)
            run = setup("2034-03", fake)
            t = t2(run)
            update_task(t["id"], work_order={**t["work_order"], "content_from": first["id"]})
            cmd_run(customer, "2034-03")
            expect("Q3e W{n}-A (content_from = last week's winner): the winner's saved script is used, no new one",
                   fake.script == {"welcome_message": None, "system_prompt": "auto prompt", "language": "hinglish"})
        finally:
            runner_calls.reuse_approval = lambda ctx, kind, question, field_name="version": None

        # Q3f. the copy and version rules of the other channels (pure)
        import email_tool
        from runner_whatsapp import message_version
        body = {"campaign": {"name": "Acme - CFO - Dec 2026 · 101500", "description": "d"},
                "objective": {"objective": "o", "offer": "f", "cta": "A short call?", "target": "CFOs",
                              "problem_solved": "p", "tone": "t", "must_mention": ["SAP"], "never_say": [],
                              "email_format": "TEXT"},
                "emails": [{"subject": "Hi", "body_html": "<p>x</p>", "preheader": "h", "wait_days_before": 0}]}
        copied = email_tool.copied_content(body)
        expect("Q3f email: W{n}-A rebuilds the winner's content as it was (name without the launch stamp, the objective "
               "without the tool's format) -> the same config_digest; a body that cannot be rebuilt -> None (LLM)",
               copied.campaign_name == "Acme - CFO - Dec 2026" and copied.emails[0].subject == "Hi"
               and "email_format" not in copied.objective.model_dump() and email_tool.copied_content({}) is None)
        from runner_kit import RunnerContext as _Ctx
        from runner_whatsapp import FakeWhatsAppTools, run_whatsapp

        class _NoAccount(FakeWhatsAppTools):
            def account(self, customer):
                return None
        wa_ctx = _Ctx(run={"customer": "selftest-wa"}, task={"id": 0, "task_id": "W1-WA-A"}, lock_holder=None)
        no_phone, no_account = run_whatsapp(wa_ctx, FakeWhatsAppTools([], connected=False)), run_whatsapp(wa_ctx, _NoAccount([]))
        expect("Q3f WhatsApp: no linked phone / no account yet -> WAIT (task stays running, re-checked next run), not STOPPED",
               no_phone.kind == "running" and "no WhatsApp phone is linked" in no_phone.note
               and no_account.kind == "running" and "no WhatsApp account exists" in no_account.note)
        # Q3g. WhatsApp own product (QuickICP 2026-12-r2: a 'Greetings from MOTM Technologies' company profile with
        # the owner's email in the footer, no sign-up link): short, as the product, ends with the sign-up question.
        import whatsapp_tool
        from email_tool import SIGNUP_CTA
        link = "https://quickicp.test/signup"
        profile = {"company_name": "MOTM Technologies", "email": "owner@x.test", "location": "Pune"}
        asked = []
        # Two different fake own products: the LLM returns content fields only, code builds the fixed layout.
        products = {
            "Lumora": {"und": {"customer_name": "Lumora", "product": "Online appointment booking for clinics",
                               "offer": "14-day free trial", "industries": ["Dental clinics", "Physiotherapy",
                                                                            "Dermatology", "Eye care"]},
                       "fields": {"hook_emoji": "\u23f3",
                                  "hook_question": "Are no-shows costing Pune dental clinics hours every week?",
                                  "what_emoji": "\U0001f4c5",
                                  "what_we_do": "Lumora lets patients book and reschedule clinic appointments online.",
                                  "why_emoji": "\U0001f9b7",
                                  "benefits": ["\u2714 Clinic managers see the whole day's schedule at a glance",
                                               "Automatic reminders cut no-shows", "Start with a 14-day free trial"],
                                  "built_for_emoji": "\U0001f3e5",
                                  "industries": ["Dental clinics", "Physiotherapy", "Dermatology"]}},
            "FleetPulse": {"und": {"customer_name": "FleetPulse", "product": "Live GPS tracking for truck fleets",
                                   "industries": ["Logistics", "Construction", "Cold chain"]},
                           "fields": {"hook_emoji": "\U0001f4c9",
                                      "hook_question": "How many idle hours do your Chennai trucks lose each week?",
                                      "what_emoji": "\U0001f69a",
                                      "what_we_do": "FleetPulse shows every truck's live location and idle time.",
                                      "why_emoji": "\U0001f4ca",
                                      "benefits": ["Fleet heads spot idle trucks the same hour",
                                                   "Fuel and route reports without spreadsheets",
                                                   "Set up in a day with your existing trucks"],
                                      "built_for_emoji": "\U0001f3d7\ufe0f",
                                      "industries": ["Logistics", "Construction", "Cold chain", "Mining"]}},
        }
        bad_answers = []    # answers to give (in order) before the good one

        def wa_ask(schema, prompts, name, max_concurrency=5):
            asked.append((schema, prompts))
            if schema is not whatsapp_tool.OwnProductWhatsAppMessage:
                return [schema(message="Hi Ravi, about Acme.") for _ in prompts]
            return [schema(**(bad_answers.pop(0) if bad_answers else
                              next(p["fields"] for n, p in products.items() if f"from {n} to" in prompt)))
                    for prompt in prompts]
        cta = SIGNUP_CTA.format(link=link)
        people = {"Lumora": {"name": "Ravi Kumar", "company": "Smile Dental", "city": "Pune", "custom": "Clinic Manager",
                             "industry": "Dental clinics"},
                  "FleetPulse": {"name": "Meena Iyer", "company": "Swift Haul", "city": "Chennai",
                                 "custom": "Fleet Head", "industry": "Logistics"}}
        own = {n: whatsapp_tool.write_messages(p["und"], {"signup_url": link}, [people[n]], profile, ask=wa_ask,
                                               feedback="Shorter hook" if n == "FleetPulse" else None)[0]
               for n, p in products.items()}
        own_asked = [prompts[0] for schema, prompts in asked]
        client = whatsapp_tool.write_messages({"customer_name": "Acme Client"}, {}, [{"name": "Ravi Kumar"}], profile,
                                              ask=wa_ask)
        client_asked = asked[-1]
        lumora = ("\u23f3 Are no-shows costing Pune dental clinics hours every week?\n\n"
                  "Hi Ravi, greetings from Lumora\n\n"
                  "\U0001f4c5 What we do\nLumora lets patients book and reschedule clinic appointments online.\n\n"
                  "\U0001f9b7 Why teams use Lumora\n"
                  "\u2714\ufe0f Clinic managers see the whole day's schedule at a glance\n"
                  "\u2714\ufe0f Automatic reminders cut no-shows\n\u2714\ufe0f Start with a 14-day free trial\n\n"
                  "\U0001f3e5 Built for\nDental clinics | Physiotherapy | Dermatology\n\n" + cta)
        fleet = own["FleetPulse"].splitlines()
        template = whatsapp_tool._own_product_rules({}, {})
        expect("Q3g WhatsApp own product: code builds the fixed layout from the LLM's fields (hook, greeting as the "
               "product, What we do, Why teams use <product> + 3 \u2714\ufe0f, Built for a | b | c, CTA last); a "
               "\u2714 the LLM put before a benefit dropped; the person's industry reaches the prompt",
               own["Lumora"] == lumora
               and fleet[2] == "Hi Meena, greetings from FleetPulse" and fleet[-3] == "Logistics | Construction | Cold chain | Mining"
               and fleet[-1] == cta and sum(line.startswith("\u2714\ufe0f ") for line in fleet) == 3
               and '"industry": "Dental clinics"' in own_asked[0] and '"industry": "Logistics"' in own_asked[1]
               and "MOTM Technologies" not in own_asked[0] and "from Lumora to" in own_asked[0]
               and all("owner@x.test" not in t and "MOTM" not in t for t in own.values()))
        expect("Q3g WhatsApp own product: the Improve note reaches the prompt (wording only; the layout stays)",
               "Shorter hook" in own_asked[1] and "layout is fixed by code" in own_asked[1]
               and "Shorter hook" not in own_asked[0])
        expect("Q3g WhatsApp own product: nothing product-specific is hard-coded (neither product's words leak into "
               "the other's prompt or text; the template has no QuickICP / 50 credits / fixed industries / fixed emoji)",
               not any(w in own_asked[0] + own["Lumora"] for w in ("FleetPulse", "truck", "Logistics", "Chennai"))
               and not any(w in own_asked[1] + own["FleetPulse"] for w in ("Lumora", "clinic", "Dental", "14-day"))
               and not any(w in template for w in ("QuickICP", "50 credits", "Manufactur", "\U0001f6a8")))

        def lumora_with(**changes):
            return {**products["Lumora"]["fields"], **changes}
        asked.clear()
        bad_answers[:] = [lumora_with(hook_question="Hi Ravi, are no-shows hurting Smile Dental?")]
        retried = whatsapp_tool.write_messages(products["Lumora"]["und"], {"signup_url": link}, [people["Lumora"]],
                                               profile, ask=wa_ask)[0]
        hook_retry = list(asked)
        asked.clear()
        bad_answers[:] = [{k: v for k, v in lumora_with().items() if k != "what_we_do"}] * 2
        failed = capture_error(lambda: whatsapp_tool.write_messages(
            products["Lumora"]["und"], {"signup_url": link}, [people["Lumora"]], profile, ask=wa_ask))
        expect("Q3g WhatsApp own product: a hook with 'Hi <name>' is rejected and retried once with the reason; a missing "
               "field twice = ToolError 'Nothing was sent'",
               retried == lumora and len(hook_retry) == 2 and "must not greet or name" in hook_retry[1][1][0]
               and len(asked) == 2 and "what_we_do is missing" in asked[1][1][0]
               and isinstance(failed, ToolError) and "Nothing was sent" in str(failed)
               and "what_we_do is missing" in str(failed))
        checks = {
            "two emojis": lumora_with(why_emoji="\U0001f9b7\U0001f3e5"),
            "a word as emoji": lumora_with(what_emoji="calendar"),
            "no question mark": lumora_with(hook_question="No-shows cost clinics hours."),
            "2 benefits": lumora_with(benefits=["a b", "c d"]),
            "4 benefits": lumora_with(benefits=["a", "b", "c", "d"]),
            "2 industries": lumora_with(industries=["Dental clinics", "Physiotherapy"]),
            "5 industries": lumora_with(industries=["a", "b", "c", "d", "e"]),
            "a link": lumora_with(what_we_do="See lumora.test at https://lumora.test"),
            "an email": lumora_with(benefits=["Mail hi@lumora.test", "b", "c"]),
            "a phone": lumora_with(industries=["Call +91 98113 00501", "b", "c"]),
            "a long hook": lumora_with(hook_question=" ".join(["word"] * 19) + "?"),
        }
        rejected = {name: bool(whatsapp_tool._own_product_fields(
            whatsapp_tool.OwnProductWhatsAppMessage(**fields), "Ravi")[1]) for name, fields in checks.items()}
        expect("Q3g WhatsApp own product field checks: one emoji each (a ZWJ / variation-selector emoji is one), "
               "'?', 3 benefits, 3-4 industries, no link / email / phone, word caps",
               all(rejected.values()) and not whatsapp_tool._own_product_fields(
                   whatsapp_tool.OwnProductWhatsAppMessage(**lumora_with(why_emoji="\U0001f469\u200d\U0001f4bb",
                                                                         what_emoji="\U0001f3d7\ufe0f")), "Ravi")[1])
        request = whatsapp_tool.build_request("selftest-wa", [{**people["Lumora"], "phone": "+919811300501"}], ["x"])
        expect("Q3g the industry is prompt-only: the /launch recipients never carry it",
               "industry" not in request["recipients"][0] and request["recipients"][0]["city"] == "Pune")
        expect("Q3g WhatsApp client project unchanged: the structured prompt + the contact block",
               client_asked[0] is whatsapp_tool.PersonalWhatsAppMessage
               and "Greetings from MOTM Technologies" in client_asked[1][0]
               and client[0].endswith("\U0001f4cd Pune\n\U0001f4e7 owner@x.test"))
        expect("Q3g the fake WhatsApp tool follows the same own-product shape",
               FakeWhatsAppTools([], signup_url=link).write_messages([{"name": "Ravi"}])[0].endswith(
                   SIGNUP_CTA.format(link=link)))

        # Q3h. phones (W1-C1-WA-B: 'recipients[4].phone is too long', a comma list of 339 chars)
        from supabase_store import indian_mobile, save_phone
        listed = "1 203-788-9050, 91 90612 42125, +91 22 2345 6789"
        expect("Q3h indian_mobile: the first +91 mobile of a comma list; US (+1 / '1 ') never; landline-only None; "
               "clean numbers kept (0-prefix, bare 10 digits, ; / | separators)",
               indian_mobile(listed) == "+919061242125" and indian_mobile("+1 917 555 1234") is None
               and indian_mobile("1 917 555 1234") is None and indian_mobile("+91 22 2345 6789") is None
               and indian_mobile("+919811300501") == "+919811300501" and indian_mobile("09811300501") == "+919811300501"
               and indian_mobile("98113 00501") == "+919811300501"
               and indian_mobile("022 2345 6789; 98113 00501") == "+919811300501"
               and indian_mobile("x / 98113 00501 | y") == "+919811300501" and indian_mobile(None) is None
               and indian_mobile("") is None)
        expect("Q3h save_phone: the mobile, else the first Indian landline (calls dial it), else None (US only)",
               save_phone(listed) == "+919061242125" and save_phone("1 203-788-9050, 022 2345 6789") == "+912223456789"
               and save_phone("1 203-788-9050") is None and save_phone("+919811300501") == "+919811300501")
        import runner_whatsapp
        saved_wa = (runner_whatsapp.contacts_split, runner_whatsapp.list_clean, runner_whatsapp.dnc_filter,
                    runner_whatsapp.TEST_MODE)
        runner_whatsapp.contacts_split = lambda ctx: ([1, 2, 3, 4], [], [])
        runner_whatsapp.list_clean = lambda ctx, channel, people: (people, {})
        runner_whatsapp.dnc_filter = lambda ctx, channel, people: (people, [])
        runner_whatsapp.TEST_MODE = False
        try:
            wa_rows = [{"id": i, "customer": "selftest-wa", "full_name": f"P{i} X", "phone_number": phone}
                       for i, phone in [(1, listed), (2, "+1 917 555 1234"), (3, "+91 22 2345 6789"),
                                        (4, "+919811300501")]]
            picked = runner_whatsapp._pick(wa_ctx, FakeWhatsAppTools(wa_rows), "selftest-wa")
        finally:
            (runner_whatsapp.contacts_split, runner_whatsapp.list_clean, runner_whatsapp.dnc_filter,
             runner_whatsapp.TEST_MODE) = saved_wa
        expect("Q3h WhatsApp _pick: only contacts with an Indian mobile, sent as +91XXXXXXXXXX; US / landline-only "
               "skipped",
               [r["phone"] for r in picked["recipients"]] == ["+919061242125", "+919811300501"]
               and picked["person_ids"] == [1, 4] and [s["person_id"] for s in picked["skipped"]] == [2, 3])

        # Q3i. two WhatsApp tasks waiting at once never cancel each other's draft (QuickICP 2026-12-r2: 409
        # 'already cancelled' on start); a task's own earlier (Improve round) draft is still cancelled.
        server = {}                                     # the WA tool's campaigns: reference -> status

        class _Shared(FakeWhatsAppTools):
            def __init__(self, name):
                super().__init__([{"id": 1, "customer": customer, "full_name": "P1 X", "phone_number": "+919811300501"}])
                self.name, self.built = name, 0

            def build_request(self, customer_, recipients, messages, device=None):
                self.built += 1
                return {**super().build_request(customer_, recipients, messages, device),
                        "reference": f"WA-{self.name}-{self.built}"}

            def launch(self, request):
                server.setdefault(request["reference"], "draft")
                return super().launch(request)

            def draft_references(self, customer_):
                return [ref for ref, status in server.items() if status == "draft"]

            def cancel(self, reference, customer_):
                server[reference] = "cancelled"
                return {"reference": reference, "status": "cancelled"}
        saved_wa = (runner_whatsapp.contacts_split, runner_whatsapp.list_clean, runner_whatsapp.dnc_filter,
                    runner_whatsapp.TEST_MODE, runner_whatsapp.reuse_approval)
        runner_whatsapp.contacts_split = lambda ctx: ([1], [], [])
        runner_whatsapp.list_clean = lambda ctx, channel, people: (people, {})
        runner_whatsapp.dnc_filter = lambda ctx, channel, people: (people, [])
        runner_whatsapp.TEST_MODE = False
        runner_whatsapp.reuse_approval = lambda ctx, kind, question, field_name="version": None
        try:
            runs = [outreach_fixture(customer, month, "WhatsApp Agent", "messages", [1]) for month in ("2036-01", "2036-02")]
            ctxs = [_Ctx(run=r, task=t2(r), lock_holder=None) for r in runs]
            fa, fb = _Shared("A"), _Shared("B")
            first_a = run_whatsapp(ctxs[0], fa)
            first_b = run_whatsapp(ctxs[1], fb)
            again_a = run_whatsapp(ctxs[0], fa)
            expect("Q3i two WhatsApp tasks waiting at once: both drafts stay drafts (neither cancels the other)",
                   first_a.kind == first_b.kind == again_a.kind == "waiting"
                   and server == {"WA-A-1": "draft", "WA-B-1": "draft"})
            record_decision(runs[0]["id"], "whatsapp_send", "feedback", "user", "shorter", task_row_id=t2(runs[0])["id"])
            improved = run_whatsapp(ctxs[0], fa)
            expect("Q3i an Improve round: the task's OWN old draft is cancelled, the other task's draft is not",
                   improved.kind == "waiting"
                   and server == {"WA-A-1": "cancelled", "WA-B-1": "draft", "WA-A-2": "draft"})
        finally:
            (runner_whatsapp.contacts_split, runner_whatsapp.list_clean, runner_whatsapp.dnc_filter,
             runner_whatsapp.TEST_MODE, runner_whatsapp.reuse_approval) = saved_wa

        b = {"task_id": "W1-WA-B", "week": 1, "week_start": "2026-12-14", "split": [1, 2], "variant": "B",
             "target": "20 messages", "instructions": ["x"], "challenge": "new angle"}
        a = {"task_id": "W2-WA-A", "week": 2, "week_start": "2026-12-21", "split": [0, 2], "variant": "A",
             "target": "30 messages", "instructions": ["x"], "approach": "new angle", "content_from": 5,
             "manager": {"winner": "B"}}
        expect("Q3f WhatsApp: the version = content inputs only (week, split, target, manager keys skipped; the winner's "
               "angle kept on A as 'approach'); a different note or angle = a new version",
               message_version(b, ["shorter"], {"p": 1}) == message_version(a, ["shorter"], {"p": 1})
               != message_version(a, [], {"p": 1}) and message_version({**a, "approach": "other"}, ["shorter"], {"p": 1})
               != message_version(a, ["shorter"], {"p": 1}))

        # Q2. Quickhowl's own safety checks (module flags switched for this check only)
        quickhowl.TEST_MODE, quickhowl.REAL_CALLS_ENABLED = False, False
        expect("Q2 real mode refused by quickhowl.assert_safe (REAL_CALLS_ENABLED = False)",
               raises(lambda: quickhowl.assert_safe({"contacts": [{"phone": "+919811300501"}]})))
        quickhowl.TEST_MODE, quickhowl.REAL_CALLS_ENABLED = saved_flags
        if quickhowl.TEST_MODE and os.getenv("TEST_CALL_NUMBERS"):
            expect("Q2 test mode refuses a phone that is not a TEST_CALL_NUMBER",
                   raises(lambda: quickhowl.assert_safe({"contacts": [{"phone": "+910000000000"}]})))

        # Q4. no -> stopped, nobody called
        fake = FakeCallTools(rows)
        run = setup("2029-08", fake)
        cmd_run(customer, "2029-08")
        cmd_answer(customer, decision(run)["id"], "no", "not today")
        cmd_run(customer, "2029-08")
        expect("Q4 no -> task stopped, start never sent", t2(run)["status"] == "stopped" and fake.calls["start"] == 0)

        # Q5. crash DURING start -> sent again automatically ('already_started') -> done
        fake = FakeCallTools(rows, crash_start=1)
        run = setup("2029-09", fake)
        cmd_run(customer, "2029-09")
        cmd_answer(customer, decision(run)["id"], "yes", "go")
        try:
            cmd_run(customer, "2029-09")
            crashed = False
        except SimulatedCrash:
            crashed = True
        cmd_run(customer, "2029-09")
        expect("Q5 crash during start -> next run resends the SAME request (no human) -> done",
               crashed and fake.calls["start"] == 2 and fake.calls["build"] == 1 and t2(run)["status"] == "done")

        # Q6. still a DRAFT after start (known issue 3) -> task_failed, never 'done'
        fake = FakeCallTools(rows, start_status="draft")
        run = started("2029-10", fake)
        cmd_run(customer, "2029-10")
        expect("Q6 draft after start -> task_failed decision (retry / skip / stop), not done",
               t2(run)["waiting_for"] == "task_failed" and "DRAFT" in t2(run)["last_error"])

        # Q9. --dry
        fake = FakeCallTools(rows)
        run = setup("2030-01", fake)
        result = cmd_dry(customer, "2030-01")
        expect("Q9 --dry: 2 contacts, 1 skipped (no phone number); nothing stored, nothing recorded",
               result.output["contacts"] == 2 and result.output["skipped"] == 1 and fake.calls["store"] == 0
               and t2(run)["status"] == "pending")
        # Q10. the real-call gate: REAL_CALLS_ENABLED (go-live) AND QUICKHOWL_DND_HANDLED=true (flags in-process only)
        saved_dnd = os.environ.get("QUICKHOWL_DND_HANDLED")
        try:
            real_contact = {"contacts": [{"phone": "+919811300501"}]}
            quickhowl.TEST_MODE, quickhowl.REAL_CALLS_ENABLED = False, False
            os.environ["QUICKHOWL_DND_HANDLED"] = "true"
            expect("Q10 real mode + REAL_CALLS_ENABLED False -> blocked ('off ... go-live'), even with DND handled",
                   raises(lambda: quickhowl.assert_safe(real_contact))
                   and "go-live" in quickhowl.real_calls_block_reason())
            quickhowl.REAL_CALLS_ENABLED = True
            os.environ.pop("QUICKHOWL_DND_HANDLED")
            expect("Q10 real mode + REAL on + QUICKHOWL_DND_HANDLED missing -> blocked (names the setting)",
                   raises(lambda: quickhowl.assert_safe(real_contact))
                   and "QUICKHOWL_DND_HANDLED" in quickhowl.real_calls_block_reason())
            os.environ["QUICKHOWL_DND_HANDLED"] = "yes"
            expect("Q10 QUICKHOWL_DND_HANDLED=yes is not 'true' -> still blocked", raises(lambda: quickhowl.assert_safe(real_contact)))
            os.environ["QUICKHOWL_DND_HANDLED"] = "TRUE"
            quickhowl.assert_safe(real_contact)
            expect("Q10 real mode + REAL on + QUICKHOWL_DND_HANDLED=TRUE -> allowed (no call is made here)",
                   quickhowl.real_calls_block_reason() is None)
            quickhowl.TEST_MODE, quickhowl.REAL_CALLS_ENABLED = True, False
            os.environ.pop("QUICKHOWL_DND_HANDLED")
            expect("Q10 test mode unchanged: never blocked by the DND setting; the note says 'own numbers only'",
                   quickhowl.real_calls_block_reason() is None and "own numbers only" in quickhowl.dnd_note())
        finally:
            quickhowl.TEST_MODE, quickhowl.REAL_CALLS_ENABLED = saved_flags
            if saved_dnd is None:
                os.environ.pop("QUICKHOWL_DND_HANDLED", None)
            else:
                os.environ["QUICKHOWL_DND_HANDLED"] = saved_dnd

        # Q11 / Q12. DND note on every call start; contacts Quickhowl rejected -> T7 output + review counts
        rejected = [{"phone": "+919811300501", "reason": "Number is on the DND registry"},
                    {"phone": "+918126409111", "reason": "duplicate"}]
        fake = FakeCallTools(rows, rejected=rejected)
        run = setup("2030-02", fake)
        cmd_run(customer, "2030-02")
        q = decision(run)["question"]
        cmd_answer(customer, decision(run)["id"], "yes", "go")
        cmd_run(customer, "2030-02")
        from state_store import get_steps
        start_row = [r for r in get_steps(t2(run)["id"]) if r["step"] == "start"][0]
        result = t2(run)["result"]
        expect("Q11 call_start question shows the DND confirmation; the ledger start row saves it; T7 output keeps it",
               "DND: handled by the Quickhowl platform" in q["text"] and start_row["request"]["dnd_handled"] is True
               and "Quickhowl platform" in start_row["request"]["dnd_note"]
               and "Quickhowl platform" in result["dnd_confirmation"])
        expect("Q12 T7 output: 2 contacts rejected by Quickhowl (store + start replies, no duplicates), 1 do-not-call",
               result["rejected_by_quickhowl"] == 2 and result["rejected_do_not_call"] == 1
               and len(result["contacts_rejected"]) == 2)
        from brain_review import task_numbers
        numbers = task_numbers(t2(run))
        expect("Q12 the review counts them: rejected_by_quickhowl 2, rejected_do_not_call 1",
               numbers["rejected_by_quickhowl"] == 2 and numbers["rejected_do_not_call"] == 1)

        # Q13. check_system: Quickhowl DND PASS when true, WARN when missing; real calls reported as set.
        # The flag is set here (in-process, restored with saved_flags), never read from the shared quickhowl.py value.
        import check_system
        saved_dnd = os.environ.get("QUICKHOWL_DND_HANDLED")
        try:
            lines = {}
            for value, real in (("true", False), (None, True)):
                if value is None:
                    os.environ.pop("QUICKHOWL_DND_HANDLED", None)
                else:
                    os.environ["QUICKHOWL_DND_HANDLED"] = value
                quickhowl.REAL_CALLS_ENABLED = real
                check_system.results.clear()
                captured = io.StringIO()
                with contextlib.redirect_stdout(captured):
                    check_system.check_quickhowl()
                lines[value] = captured.getvalue()
            expect("Q13 check_system: 'Quickhowl DND' PASS with true, WARN when missing; 'Real calls' PASS "
                   "'off until go-live' when off, WARN 'real prospects can be called' when on",
                   "PASS  Quickhowl DND" in lines["true"] and "WARN  Quickhowl DND" in lines[None]
                   and "PASS  Real calls" in lines["true"] and "off until go-live" in lines["true"]
                   and "WARN  Real calls" in lines[None] and "real prospects can be called" in lines[None])
        finally:
            check_system.results.clear()
            if saved_dnd is None:
                os.environ.pop("QUICKHOWL_DND_HANDLED", None)
            else:
                os.environ["QUICKHOWL_DND_HANDLED"] = saved_dnd

        # Q15. CRM do-not-contact (A4): pick leaves blocked people out, the gate re-checks, unreadable -> wait
        import supabase_store
        from runner_kit import CrmWait, dnc_filter, dnc_gate
        dnc = [{"scope": "email", "quickicp_person_id": None, "email": "P@X.test", "phone_e164": None},
               {"scope": "phone", "quickicp_person_id": "912", "email": None, "phone_e164": "+91 98113 00501"}]
        ctx_ = type("Ctx", (), {"run": {"customer": customer}})()
        people = [{"id": 911, "email": "p@x.test", "phone_number": "+919811300501"}, {"id": 912}, {"id": 913}]
        mail_ok, mail_out = dnc_filter(ctx_, "email", people, read=lambda c: dnc)
        call_ok, call_out = dnc_filter(ctx_, "call", people, read=lambda c: dnc)
        expect("Q15 DNC: an email block (any case) only stops email; a phone block stops calls by id and by number",
               mail_out == [911] and call_out == [911, 912] and [p["id"] for p in call_ok] == [913])
        expect("Q15 DNC gate: someone blocked since the pick -> STOPPED; unreadable list -> CrmWait",
               raises(lambda: dnc_gate(ctx_, "whatsapp", [912], read=lambda c: dnc))
               and isinstance(capture_error(lambda: dnc_gate(ctx_, "email", [], read=lambda c: (_ for _ in ()).throw(OSError()))), CrmWait))
        saved_dnc = supabase_store.crm_dnc
        try:
            supabase_store.crm_dnc = lambda c: (_ for _ in ()).throw(OSError("CRM down"))
            fake = FakeCallTools(rows)
            run = setup("2030-03", fake)
            cmd_run(customer, "2030-03")
            expect("Q15 CRM down -> the task stays 'running' (waits), nothing stored, no decision",
                   t2(run)["status"] == "running" and fake.calls["store"] == 0 and decision(run) is None)
        finally:
            supabase_store.crm_dnc = saved_dnc

        # Q17. Phase B: batch per version (dependent contacts task + its half) and the 90-day cooldown
        from datetime import timedelta
        from runner_kit import contacts_people_ids, contacts_source, contacts_split, recently_contacted, version_half
        from state_store import update_run
        expect("Q17 halves [0,2] / [1,2]: disjoint, together the whole batch, fixed by id order",
               version_half([915, 911, 913, 912, 914], [0, 2]) == [911, 913, 915]
               and version_half([915, 911, 913, 912, 914], [1, 2]) == [912, 914]
               and version_half([3, 1], None) == [3, 1])
        expect("Q17 a bad split is refused", raises(lambda: version_half([1], [2, 2])) and raises(lambda: version_half([1], "A")))
        tasks_ = [{"task_id": "T1", "agent": "QuickICP", "output_type": "contacts", "status": "done", "result": {"people_ids": [1]}},
                  {"task_id": "T5", "agent": "QuickICP", "output_type": "contacts", "status": "done", "result": {"people_ids": [2]}}]
        expect("Q17 source batch: the contacts task it depends on; older plans (no such dependency): the latest done one",
               contacts_source({"depends_on": ["T1"]}, tasks_)["task_id"] == "T1"
               and contacts_source({"depends_on": ["T3"]}, tasks_)["task_id"] == "T5"
               and contacts_source({"depends_on": []}, tasks_[:0]) is None)
        run_a = outreach_fixture(customer, "2030-05", "Quickhowl", "calls", [r["id"] for r in rows])
        task_a = t2(run_a)

        def ctx_for(run, task_id="T2", split=None, deps=("T1",)):
            return type("Ctx", (), {"run": run, "task": {"task_id": task_id, "depends_on": list(deps),
                                                        "work_order": {"split": split} if split else {}}})()
        expect("Q17 a version task gets only its half of its batch; a single-version task the whole batch",
               contacts_people_ids(ctx_for(run_a, split=[1, 2])) == [912, 914]
               and contacts_people_ids(ctx_for(run_a)) == [r["id"] for r in rows])
        run_b = outreach_fixture(customer, "2030-06", "Quickhowl", "calls", [r["id"] for r in rows])
        update_run(run_b["id"], test_mode=False)
        run_b = get_run(run_b["run_key"])
        update_task(t2(run_b)["id"], status="done", finished_at=now_iso(),
                    result={"people_ids": [911, 912], "customer": customer, "run_key": run_b["run_key"]})
        crm = [{"run_key": "elsewhere-2030-01", "task_id": "T2", "quickicp_person_id": "913"},
               {"run_key": run_b["run_key"], "task_id": "T2", "quickicp_person_id": "914"},
               {"run_key": "elsewhere-2030-01", "task_id": "T2", "quickicp_person_id": None}]
        expect("Q17 cooldown: the brain's real launches (911, 912) + the CRM's leads (913, 914) count",
               recently_contacted(ctx_for(run_a), read=lambda c, s: crm) == {911, 912, 913, 914})
        expect("Q17 cooldown: another channel on the SAME batch of the same run is not blocked (one batch, every channel)",
               recently_contacted(ctx_for(run_b, "T9"), read=lambda c, s: crm) == {913})
        later_ = datetime.now(timezone.utc) + timedelta(days=91)
        expect("Q17 cooldown: a launch more than 90 days ago no longer counts; test runs never count",
               recently_contacted(ctx_for(run_a), read=lambda c, s: [], now=later_) == set()
               and recently_contacted(ctx_for(run_b, "T9", deps=("T1",)), read=lambda c, s: []) == set())
        expect("Q17 cooldown: the CRM history unreadable -> CrmWait (nothing launched)",
               isinstance(capture_error(lambda: recently_contacted(ctx_for(run_a), read=lambda c, s: (_ for _ in ()).throw(OSError()))), CrmWait))
        kept_, crm_skip_, cooled_ = contacts_split(ctx_for(run_a), read=lambda c, s: crm)
        expect("Q17 contacts_split: cooled people left out and returned; the rest kept",
               kept_ == [915] and crm_skip_ == [] and cooled_ == [911, 912, 913, 914])
        from runner_kit import cooled_people, e164
        expect("Q17 E.164: +91 kept, spaces dropped, bare 10 digits and 0-prefixed = +91, 0091 = +91, junk = ''",
               [e164(x) for x in ("+91 98113 00501", "9811300501", "09811300501", "00919811300501", "12", None)]
               == ["+919811300501"] * 4 + ["", ""])
        crm_one = [{"run_key": "elsewhere-2030-01", "task_id": "T2", "quickicp_person_id": "911"}]
        by_email = {911: {"email": "Same@Person.test", "phone": None}, 915: {"email": " same@person.TEST", "phone": None}}
        by_phone = {911: {"email": None, "phone": "+91 98113 00501"}, 913: {"email": "other@x.test", "phone": "09811300501"}}
        batch_ = [913, 915]
        expect("Q17 cooldown matches the same email (any case) under a new QuickICP id",
               cooled_people(ctx_for(run_a), batch_, read=lambda c, s: crm_one, points=lambda c, ids: by_email) == [915])
        expect("Q17 cooldown matches the same phone in E.164 under a new QuickICP id",
               cooled_people(ctx_for(run_a), batch_, read=lambda c, s: crm_one, points=lambda c, ids: by_phone) == [913])
        expect("Q17 contact details unreadable -> CrmWait",
               isinstance(capture_error(lambda: cooled_people(ctx_for(run_a), batch_, read=lambda c, s: crm_one,
                                                              points=lambda c, ids: (_ for _ in ()).throw(OSError()))), CrmWait))
        expect("Q17 contacts_split: everyone cooled -> STOPPED (a new batch is needed)",
               raises(lambda: contacts_split(ctx_for(run_a), read=lambda c, s: [{"quickicp_person_id": r["id"]} for r in rows])))
        expect("Q17 the fixture task is untouched", t2(run_a)["status"] == task_a["status"])

        # Q16. run locked by the campaign monitor: wait for it; still held -> the worker's 'look again' line, exit 0
        import io as io_
        import orch.run as orch_run
        import run_for
        from campaign_monitor import config as monitor_config
        from state_store import release_run_lock, take_run_lock
        fake = FakeCallTools(rows)
        run = setup("2030-04", fake)
        take_run_lock(run["id"], monitor_config.LOCK_HOLDER)
        saved_wait = orch_run.MONITOR_WAIT_SECONDS
        try:
            orch_run.MONITOR_WAIT_SECONDS = 1
            out = io_.StringIO()
            with contextlib.redirect_stdout(out):
                said = cmd_run_until_wait(customer, "2030-04")
            text = out.getvalue()
            freed = orch_run.take_lock_after_monitor(run["id"], "selftest-worker", sleep=lambda s: release_run_lock(
                run["id"], monitor_config.LOCK_HOLDER))
            release_run_lock(run["id"], "selftest-worker")
        finally:
            orch_run.MONITOR_WAIT_SECONDS = saved_wait
            release_run_lock(run["id"], monitor_config.LOCK_HOLDER)
        expect("Q16 monitor holds the run -> run --until-wait returns (no raise), the worker's TOOL_STILL_RUNNING "
               "matches its STOPPED line (look again in a minute, no failed step), nothing ran, no task_failed; "
               "once the monitor frees it the lock is taken",
               said["steps"] == 0 and run_for.TOOL_STILL_RUNNING.search(run_for.last_stopped_line(text))
               and fake.calls["store"] == 0 and decision(run, "task_failed") is None and freed is True)
        expect("Q16 any other holder -> still the usual 'run is busy' STOPPED",
               (take_run_lock(run["id"], "someone-else") or True)
               and raises(lambda: orch_run.take_lock_after_monitor(run["id"], "selftest-worker", sleep=lambda s: None))
               and release_run_lock(run["id"], "someone-else"))

        # Q14. ONE login per client: QUICKHOWL_USER_* when set, else the email tool's; never saved, never in an error
        names = ("QUICKHOWL_USER_EMAIL", "QUICKHOWL_USER_PASSWORD", "EMAIL_TOOL_USER_EMAIL", "EMAIL_TOOL_USER_PASSWORD")
        saved_login = {name: os.environ.get(name) for name in names}
        try:
            for name in names:
                os.environ.pop(name, None)
            os.environ.update({"EMAIL_TOOL_USER_EMAIL": "owner@client.test", "EMAIL_TOOL_USER_PASSWORD": "Fake6x"})
            request = {"reference": "R-14", "contacts": []}
            shared = quickhowl.with_secrets(request, auto_start=False)["user"]
            os.environ.update({"QUICKHOWL_USER_EMAIL": "calls@client.test", "QUICKHOWL_USER_PASSWORD": "FakeCalls9"})
            own = quickhowl.with_secrets(request, auto_start=False)["user"]

            class EchoReply:
                status_code, text = 422, ""

                def json(self):
                    return {"detail": "invalid", "user": {"password": "FakeCalls9"}, "also": "Fake6x"}
            error = quickhowl.explain_error(EchoReply())
            for name in names:
                os.environ.pop(name, None)
            nothing = raises(quickhowl.check_login)
            try:
                quickhowl.check_login()
            except ToolError as stop:
                said = str(stop)
        finally:
            for name, value in saved_login.items():
                if value is None:
                    os.environ.pop(name, None)
                else:
                    os.environ[name] = value
        expect("Q14 no calling login set -> the email tool's login (the one the admin set) is used; a calling login "
               "that is set wins; the saved request never gets a user block; an echoed password is masked in the "
               "error; no login at all -> STOPPED naming the settings",
               (shared["email"], shared["password"]) == ("owner@client.test", "Fake6x")
               and (own["email"], own["password"]) == ("calls@client.test", "FakeCalls9") and "user" not in request
               and "FakeCalls9" not in error and "Fake6x" not in error and "********" in error
               and nothing and "QUICKHOWL_USER_PASSWORD or EMAIL_TOOL_USER_PASSWORD" in said)
        ok = True
    except AssertionError as error:
        print(f"  FAIL  {error}")
    finally:
        WIRED_RUNNERS["calls"] = real_entry
        runner_calls.reuse_approval = real_reuse
        quickhowl.TEST_MODE, quickhowl.REAL_CALLS_ENABLED = saved_flags
        total, left = sweep_selftest_runs(customer)
        print(f"  {'FAIL' if left else 'PASS'}  cleanup: {total} test rows deleted, {'SOME' if left else 'none'} left")
        ok = ok and not left
    print("ORCHESTRATOR SELFTEST (calls) OK" if ok else "ORCHESTRATOR SELFTEST (calls) FAILED")
    return ok
