"""
runner_quickicp_accounts.py
===========================

Tool runner for QuickICP 'accounts' tasks (T3: "150-200 accounts built"). Called by
orchestrator.py 'run'. Wraps company_loop.py (same rounds, same judge), with the brain's rules.

FLOW (each step recorded in brain_tool_calls; see runner_kit.py)
----
    1. payload   FREE  keywords (LLM) -> Prospeo exact names -> payload. Done once, then reused.
    2. reuse     FREE  read THIS customer's companies already in Supabase, judge them with this
                       payload. Done once, then reused. Campaign tasks (work order 'campaign') reuse
                       only companies whose INDUSTRY is one of this payload's Prospeo industries, and
                       never one an accounts task of ANOTHER campaign in this run recorded (counts:
                       skipped_other_segment / skipped_other_campaign). Task-list plans: no filter.
    3. shortfall = target - reused companies that pass. 0 -> NO paid search at all.
    4. rounds    PAID  company search for the shortfall only (round 0 + up to 2 extra rounds,
                       company_loop's next-page / adjust rules). Each search: 'running' row BEFORE
                       the call, reply saved right after. Companies we already have are never
                       counted again (their domains start in LoopState.seen).
                 FREE  judge + a state snapshot after every round.
    5. goal      still short after the extra rounds -> goal_check decision:
                       continue (done with shortfall) | more (2 more rounds) | stop
                       'more' at most 2 times; then goal_check_final: continue | stop
    6. save      FREE  passed NEW companies -> supabase_store.save_companies(customer); the ids of
                       reused + new companies are recorded for this run (owned_rows_output)
    7. done      the orchestrator records the brain review (code: achieved vs target)

CRASH SAFETY
------------
    during payload / reuse / judge / save (free)  -> repeated on the next run
    during the paid search (row 'running')        -> 'unknown' + paid_call_unknown decision:
                                                     rerun (new search) | skip (round = empty) | stop
                                                     never repeated automatically
    after the search, before the judge            -> the SAVED reply is judged; no new search
    during the rounds                             -> continue from the last state snapshot
    the judge's payload after a crash             -> read back from the ledger (never a file); none -> STOPPED

TARGET (code)
------
    real:       task target_number (largest number in the target text, e.g. 200)
    TEST_MODE:  min(target_number, company_loop.TEST_TARGET = 40)
    TEST_TARGET_OVERRIDE in .env (test mode only): use that number instead, e.g. to force a shortfall

READS / WRITES
--------------
    Supabase quickicp_revenueos_client_company_data (this customer): read for reuse; new passed companies saved
    brain_tool_calls / brain_decisions via runner_kit + orchestrator
    brain_customer_runs.understanding + THIS task's work order (never data/understanding.json or
                                 data/work_orders.json): keywords, the judge's context, the brain's adjustment
    the judge's cities + minimum size: the payload of the round being judged, from this task's ledger
                                 ('payload' / 'adjust' step, saved 'search' request, 'state' snapshot), kept
                                 in memory; data/quickicp_payload.json is never read or written by a run
    data/runs/<run_key>/<task>_company_loop_log.json   round log (backup)
    data/maps/*_industry_map.json   the judge may ADD industries it has not seen (never removes)

DEBUGGING
---------
    "STOPPED: <task> target has no number"     -> the work order target has no number; fix the plan
    "STOPPED: TEST_TARGET_OVERRIDE ..."         -> must be a whole number > 0, and only in TEST_MODE
    "STOPPED: no search payload from this task's ledger" -> the judge ran before any ledger payload (bug)
    "STOPPED: run ... has no understanding saved" -> load the plan again so the run carries it
    Rounds and reasons: brain_tool_calls rows step 'state' (output.loop.log), and the log file above.
"""

import os

import re

from company_loop import (MAX_EXTRA_ROUNDS, MAX_USER_RETRIES, TEST_TARGET, LoopState, LoopTools,
                          count_passed, described, previous_payload, rejection_summary, request_size,
                          run_extra_rounds, run_round)
from quickicp import PAGE_SIZE, TEST_MODE, CompanyPayload, ToolError, clean_domain, save_json
from runner_kit import RunnerContext, RunnerResult, target_for
from state_store import finish_step, get_steps, get_tasks, mark_unknown, owned_rows_output
from validator import industry_key

GOAL_KINDS = ("goal_check", "goal_check_final")


# ================= TARGET (code) =================

def runner_target(task: dict) -> int:
    """How many passed companies this task needs (see TARGET in the header; rule in runner_kit.target_for)."""
    return target_for(task, TEST_TARGET)


# ================= REAL TOOLS =================

class RealAccountsTools(LoopTools):
    """The real calls: company_loop's search / judge / adjust, plus payload, Supabase read and save."""

    def __init__(self, run_key: str, task_id: str, understanding: dict, work_order: dict):
        """understanding: the run's (runner_kit.run_understanding); work_order: THIS task's. Never data/ files."""
        self.log_file = os.path.join("data", "runs", run_key, f"{task_id}_company_loop_log.json")
        self.understanding, self.work_order = understanding, work_order
        self.payload: dict | None = None          # the payload of the round being judged (from the ledger)

    def context(self) -> dict:
        """What the industry judge and the brain's adjustment know: the run's customer + this task's tier."""
        from validator import company_context
        return company_context(self.understanding, self.work_order)

    def build_payload(self, work_order: dict) -> CompanyPayload:
        """Keywords (LLM) -> Prospeo suggestions -> exact names (LLM) -> payload."""
        from quickicp import build_company_payload
        return build_company_payload(work_order, self.understanding)

    def existing_companies(self, customer: str) -> list[dict]:
        """This customer's companies in Supabase, in QuickICP field names (+ '_id' = row id)."""
        from supabase_store import COMPANY_TABLE, db
        rows = (db.table(COMPANY_TABLE).select("id, company_name, website, location, industry, headcount, phone, linkedin")
                  .eq("customer", customer).execute().data)
        return [{"_id": r["id"], "COMPANY": r["company_name"], "WEBSITE": r["website"], "LOCATION": r["location"],
                 "INDUSTRY": r["industry"], "HEADCOUNT": r["headcount"], "PHONE": r["phone"],
                 "LINKEDIN": r["linkedin"]} for r in rows]

    def save_payload(self, payload: CompanyPayload) -> None:
        """
        Keep the round's payload IN MEMORY for the judge. It always comes from this task's ledger (the
        'payload' step, an 'adjust' step, a saved 'search' request or a 'state' snapshot), also after a
        crash. No file is written: a dry run (its own toolset) can never change what the real judge uses.
        """
        self.payload = payload.model_dump()

    def judge(self, companies: list[dict]) -> list[dict]:
        """The company judge with THIS round's ledger payload (cities, size) and the run's context."""
        from validator import judge_companies
        if self.payload is None:
            raise ToolError("STOPPED: no search payload from this task's ledger (payload / adjust step) for the "
                            "company judge. data/quickicp_payload.json is never used by a run.")
        return judge_companies(companies, payload=self.payload, context=self.context())

    def adjust(self, work_order: dict, log: list[dict], summary: dict, shortfall: int,
               switch: bool = False) -> tuple[str, CompanyPayload]:
        """New filters from the brain (LLM, with the run's context) + Prospeo exact names. switch: a NEW group."""
        from company_loop import brain_adjust, resolve_payload
        adjust = brain_adjust(work_order, log, summary, shortfall, context=self.context(), switch=switch)
        payload = resolve_payload(adjust, work_order, shortfall, previous_payload(log))
        return described(adjust.explanation, payload), payload

    def save_log(self, log: list[dict]) -> None:
        """Round log as a backup file for this run and task."""
        save_json(self.log_file, log)

    def save_companies(self, companies: list[dict], customer: str) -> dict[str, int]:
        """Save passed new companies for this customer; returns {domain: company row id}."""
        from supabase_store import save_companies
        lookups = save_companies(companies, customer)
        domains = [clean_domain(c.get("WEBSITE")) for c in companies]
        return {d: lookups["domain"][d] for d in domains if d and d in lookups["domain"]}


# ================= FAKE TOOLS (selftest only: no network, no LLM) =================

class SimulatedCrash(BaseException):
    """Stands in for a killed process in the selftest (not an Exception, so nothing catches it)."""


class FakeAccountsTools(LoopTools):
    """
    Canned companies for the orchestrator selftest. Counts every call. Can crash on purpose.
        existing      companies 'already in Supabase' (QuickICP fields + '_id')
        good_rate     every n-th searched company passes (1 = all pass, 0 = none pass)
        crash_search  crash INSIDE search call number n (1-based); crash_judge: inside judge call n
    """

    def __init__(self, existing=None, good_rate=1, crash_search=None, crash_judge=None,
                 fail_search=None, on_search=None):
        self.existing = existing or []
        self.good_rate, self.crash_search, self.crash_judge = good_rate, crash_search, crash_judge
        self.fail_search, self.on_search = fail_search, on_search
        self.calls = {"build_payload": 0, "search": 0, "judge": 0, "adjust": 0, "save_companies": 0}
        self.made = 0          # companies 'found' so far (unique domains)

    @staticmethod
    def company(domain: str, good: bool) -> dict:
        return {"COMPANY": domain, "WEBSITE": domain, "LOCATION": "Delhi, India",
                "INDUSTRY": "good" if good else "bad", "HEADCOUNT": 500}

    def build_payload(self, work_order: dict) -> CompanyPayload:
        self.calls["build_payload"] += 1
        return CompanyPayload(industries=["good"], locations=["Delhi, India"], company_size=["201-500"],
                              company_count=0, coveredpages=0)

    def existing_companies(self, customer: str) -> list[dict]:
        return [dict(c) for c in self.existing]

    def search(self, payload: CompanyPayload) -> list[dict]:
        self.calls["search"] += 1
        if self.on_search:
            self.on_search()                      # e.g. check the ledger row is already 'running'
        if self.crash_search == self.calls["search"]:
            raise SimulatedCrash("crash during the paid search")
        if self.fail_search == self.calls["search"]:
            raise ToolError("Company search failed after 4 attempts: server error 502")
        found = []
        for _ in range(payload.company_count):
            self.made += 1
            good = self.good_rate and self.made % self.good_rate == 0
            found.append(self.company(f"new{self.made}.test", bool(good)))
        return found

    def judge(self, companies: list[dict]) -> list[dict]:
        self.calls["judge"] += 1
        if self.crash_judge == self.calls["judge"]:
            raise SimulatedCrash("crash after the search, before the judge")
        return [{**c, "validation": {"status": "pass" if c.get("INDUSTRY") == "good" else "fail",
                                     "score": 90 if c.get("INDUSTRY") == "good" else 10,
                                     "reason": "fake", "checked_by": "llm"}} for c in companies]

    def adjust(self, work_order, log, summary, shortfall, switch=False):
        self.calls["adjust"] += 1
        self.calls["switch"] = self.calls.get("switch", 0) + (1 if switch else 0)   # a new industry each time: a repeated search is refused (LedgeredTools.adjust)
        return "fake adjust", CompanyPayload(industries=[f"adjusted{self.calls['adjust']}"], locations=["Delhi, India"],
                                             company_size=["201-500"], company_count=request_size(shortfall),
                                             coveredpages=0)

    def save_payload(self, payload) -> None:
        pass

    def save_log(self, log) -> None:
        pass

    def save_companies(self, companies: list[dict], customer: str) -> dict[str, int]:
        self.calls["save_companies"] += 1
        return {clean_domain(c["WEBSITE"]): 900000 + i for i, c in enumerate(companies)}


# ================= LEDGER AROUND THE LOOP =================

class LedgeredTools(LoopTools):
    """
    What company_loop's rounds see. search -> PAID ledger row; adjust -> FREE ledger row;
    after every round -> state snapshot (FREE row 'state'). A saved reply can be replayed once.
    """

    def __init__(self, inner, ctx: RunnerContext, progress: dict, earlier: list[dict] = ()):
        self.inner, self.ctx, self.progress = inner, ctx, progress
        self.replay: list[dict] | None = None
        self.earlier = list(earlier)          # this campaign's searches in earlier weeks (earlier_searches)

    def search(self, payload: CompanyPayload) -> list[dict]:
        if self.replay is not None:
            companies, self.replay = self.replay, None
            return companies
        return self.ctx.paid_call("search", self.ctx.next_seq("search"), lambda: self.inner.search(payload),
                                  {"payload": payload.model_dump()})

    def judge(self, companies: list[dict]) -> list[dict]:
        return self.inner.judge(companies)

    def adjust(self, work_order, log, summary, shortfall):
        # The brain sees the earlier weeks' searches too (they are 'Searches already done'), and a widened search
        # that only repeats one of them is never sent: it would return the same companies again.
        # Earlier weeks first, so "the previous search" (company_loop.previous_payload) stays this task's latest.
        done = [{"payload": e["payload"], "week_task": e["week_task"]} for e in self.earlier] + [
            e for e in log if e.get("payload") or e.get("repeat_of")]

        switch = bool(self.progress.get("switched"))

        def call():
            # Only a switching round passes the flag, so a runner's tools without it keep working unchanged.
            explanation, payload = (self.inner.adjust(work_order, done, summary, shortfall, switch=True) if switch
                                    else self.inner.adjust(work_order, done, summary, shortfall))
            twin = next((e for e in done if same_filters(e.get("payload") or e.get("repeat_of"), payload.model_dump())), None)
            if twin:
                raise ToolError("The wider search the brain designed repeats one already done"
                                + (f" by {twin['week_task']}" if twin.get("week_task") else "")
                                + ": it would only return the same companies.")
            return {"explanation": explanation, "payload": payload.model_dump(), "switch": switch}
        out = self.ctx.free_call("adjust", call, seq=self.ctx.next_seq("adjust"))
        return out["explanation"], CompanyPayload.model_validate(out["payload"])

    def save_payload(self, payload) -> None:
        self.inner.save_payload(payload)

    def save_log(self, log) -> None:
        self.inner.save_log(log)

    def after_round(self, state: LoopState) -> None:
        self.save_snapshot(state)

    def save_snapshot(self, state: LoopState | None) -> None:
        """Save the loop state + progress (decisions used, 'more' count) as a new 'state' row."""
        snapshot = {"loop": state.to_json() if state else None, **self.progress}
        self.ctx.free_call("state", lambda: snapshot, seq=self.ctx.next_seq("state"))


# ================= THE RUNNER =================

def latest_unconsumed(ctx: RunnerContext, kinds: tuple[str, ...], consumed: list[int]) -> dict | None:
    """The newest decision of these kinds for this task that this runner has not acted on yet."""
    found = [d for kind in kinds for d in ctx.decisions(kind) if d["id"] not in consumed]
    return max(found, key=lambda d: d["id"]) if found else None


def reuse_check(tools, customer: str, industries: list[str] | None = None, taken: set[int] = frozenset()) -> dict:
    """
    FREE: this customer's companies already in Supabase, judged with the current payload.
    industries (campaign tasks): only companies in one of THIS payload's Prospeo industries are reused.
    taken: ids another campaign of this run already uses (never shared between campaigns).
    existing_domains stays ALL companies, so a skipped one is never bought again.
    """
    existing = tools.existing_companies(customer)
    wanted = {industry_key(i) for i in industries} if industries is not None else None
    same_segment = [c for c in existing if wanted is None or industry_key(c.get("INDUSTRY")) in wanted]
    free = [c for c in same_segment if c["_id"] not in taken]
    judged = tools.judge(free) if free else []
    passed = [c for c in judged if c["validation"]["status"] == "pass"]
    return {"existing": len(existing), "passed": len(passed), "passed_ids": [c["_id"] for c in passed],
            "skipped_other_segment": len(existing) - len(same_segment),
            "skipped_other_campaign": len(same_segment) - len(free),
            "existing_domains": sorted({clean_domain(c.get("WEBSITE")) for c in existing if c.get("WEBSITE")})}


def other_campaign_ids(ctx: RunnerContext) -> set[int]:
    """Company ids recorded by accounts tasks of ANOTHER campaign in this run (same campaign, later week = allowed)."""
    mine = (ctx.task["work_order"].get("campaign") or {}).get("id")
    return {i for t in get_tasks(ctx.run["id"])
            if t["id"] != ctx.task["id"] and t["output_type"] == "accounts"
            and (t["work_order"].get("campaign") or {}).get("id") != mine
            for i in ((t.get("result") or {}).get("company_ids") or [])}


# ================= EARLIER WEEKS OF THIS CAMPAIGN (2026-12-22) =================

def same_filters(a: dict | None, b: dict | None) -> bool:
    """Two company searches with the same industries, cities and sizes (order, count and page do not matter)."""
    key = lambda p: tuple(frozenset((p or {}).get(k) or []) for k in ("industries", "locations", "company_size"))
    return bool(a and b) and key(a) == key(b)


def week_of(task_id: str) -> int | None:
    """3 for 'W3-C1-ACC'; None for a task that is not a weekly batch."""
    m = re.match(r"W(\d+)-", task_id or "")
    return int(m.group(1)) if m else None


def earlier_searches(ctx: RunnerContext) -> list[dict]:
    """
    The company searches THIS campaign's accounts tasks of earlier weeks made in this run (done 'search' steps):
    [{'week_task', 'payload', 'received'}]. Empty for week 1, a task-list plan or a task without a campaign.
    """
    mine, week = (ctx.task["work_order"].get("campaign") or {}).get("id"), week_of(ctx.task["task_id"])
    if not mine or not week:
        return []
    found = []
    for t in get_tasks(ctx.run["id"]):
        if (t["output_type"] == "accounts" and (week_of(t["task_id"]) or week) < week
                and (t["work_order"].get("campaign") or {}).get("id") == mine):
            for s in get_steps(t["id"]):
                if s["step"] == "search" and s["status"] == "done" and (s.get("request") or {}).get("payload"):
                    found.append({"week_task": t["task_id"], "payload": s["request"]["payload"],
                                  "received": len((s.get("response") or {}).get("items") or [])})
    return found


def used_up(payload: dict, earlier: list[dict]) -> dict | None:
    """
    An earlier week's search with these exact filters that got fewer companies than it asked for: it already had
    every company those filters find, so the same search now would only return them again (live 2026-12-21:
    W2-C1-ACC got 143, 142 of them W1's). None = worth searching.
    """
    return next((e for e in earlier if same_filters(e["payload"], payload)
                 and e["received"] < (e["payload"].get("company_count") or 0)), None)


def goal_text(task: dict, achieved: int, target: int, rounds: int, new: int, earlier: list[dict],
              final: bool) -> tuple[str, bool]:
    """
    The goal_check question. When a later week found NO new company, it says so plainly: the campaign's search has
    run out and what it has are earlier weeks' companies, whose people were mostly contacted already (live
    2026-12-21: "95 of 675 ... continue" was answered without knowing the 95 were week 1's). Returns (text, used_up).
    """
    if earlier and new == 0:
        more = "" if final else ", more = 2 more rounds with a wider search"
        name = (task["work_order"].get("campaign") or {}).get("name") or (task["work_order"].get("campaign") or {}).get("id")
        return (f"{task['task_id']}: no new companies found for {name}. This campaign's search has run out: the "
                f"{achieved} companies are from earlier weeks, and most of their people were already contacted, so "
                f"little will be sent from them. continue = go on with those {achieved}{more}, stop = no companies "
                "this week.", True)
    return (f"{task['task_id']} companies: {achieved} of {target} (short by {target - achieved}) after {rounds} round(s). "
            f"continue = go on with {achieved}" + ("" if final else ", more = 2 more rounds") + ", stop = stop this task.",
            False)


# ================= A NEW GROUP WHEN THIS ONE IS USED UP (2026-12-28) =================

SWITCH_BELOW = 0.25   # a campaign search that found fewer new companies than this share of the shortfall is used up


def should_switch(new: int, shortfall: int, campaign: bool, switched) -> bool:
    """
    Owner's decision 2026-12-28 (live QuickICP Main batch 3: Auto Components 19 new of 401 needed, Pharma 11 of 32):
    a campaign whose rounds found fewer than 25% of the shortfall moves to a NEW group close to it by itself (once per
    task), instead of a person answering "continue" every week. Task-list plans never switch.
    """
    return bool(campaign) and not switched and shortfall > 0 and new < SWITCH_BELOW * shortfall


def group_words(payload: dict | None) -> str:
    """'Chennai, Coimbatore | Auto Parts' (cities | industries), for the note and the platform."""
    p = payload or {}
    return f"{', '.join(p.get('locations') or [])} | {', '.join(p.get('industries') or [])}"


def switch_result(state: LoopState, switched: dict) -> dict | None:
    """From / to groups and the new companies the new group brought; None when no search of the new group ran."""
    rounds = [e for e in state.log if e.get("payload") and e.get("round", 0) > switched["round"]]
    if not rounds:
        return None
    keep = lambda p: {k: (p or {}).get(k) for k in ("industries", "locations", "company_size")}
    return {"from": keep(switched["from"]), "to": keep(rounds[-1]["payload"]),
            "new": count_passed(state.all_judged) - switched["before"]}


def group_to_carry(state: LoopState | None, switched: dict | None, carried: dict | None) -> dict | None:
    """
    The group this campaign's next week starts from (result 'group'): the latest search, at its next page, when this
    task switched or itself started from a carried group. None = the next week builds the plan's own group again.
    """
    if not (switched or carried) or state is None or state.payload is None:
        return None
    p = state.payload.model_dump()
    return {"payload": {**p, "coveredpages": state.covered}, "full": state.received >= (p.get("company_count") or 0)}


def carried_group(ctx: RunnerContext) -> dict | None:
    """The group the latest earlier week of THIS campaign moved to (its result 'group'); None = the plan's own."""
    mine, week = (ctx.task["work_order"].get("campaign") or {}).get("id"), week_of(ctx.task["task_id"])
    if not mine or not week:
        return None
    found = [t for t in get_tasks(ctx.run["id"])
             if t["output_type"] == "accounts" and (week_of(t["task_id"]) or week) < week
             and (t["work_order"].get("campaign") or {}).get("id") == mine and (t.get("result") or {}).get("group")]
    if not found:
        return None
    latest = max(found, key=lambda t: week_of(t["task_id"]))
    return {"week_task": latest["task_id"], **latest["result"]["group"]}


def run_quickicp_accounts(ctx: RunnerContext, tools) -> RunnerResult:
    """One call of the accounts runner. Returns done / waiting / stopped / failed (or dry)."""
    task, customer = ctx.task, ctx.run["customer"]
    target = runner_target(task)

    # A paid search left 'running' by a crash: it becomes 'unknown' (never repeated automatically).
    for row in ctx.steps("search"):
        if row["status"] == "running" and not ctx.dry:
            mark_unknown(row["id"], "crash during the paid company search (no reply saved)")
    unknown = [row for row in ctx.steps("search") if row["status"] in ("unknown", "running")]
    if ctx.dry and unknown:
        return RunnerResult("dry", note=f"{task['task_id']} has an unresolved paid search ({unknown[-1]['idempotency_key']}); "
                                        "answer its paid_call_unknown decision first.")

    # 1-2. payload and reuse check (FREE, done once, then reused)
    campaign = bool(task["work_order"].get("campaign"))      # task-list plans keep the old reuse (no filter)
    # An earlier week moved this campaign to a new group: start there, at its next page (never the used-up group).
    carried = carried_group(ctx) if campaign else None
    payload = CompanyPayload.model_validate(
        ctx.free_call("payload", lambda: dict(carried["payload"]) if carried
                      else tools.build_payload(task["work_order"]).model_dump()))
    tools.save_payload(payload)
    reuse = ctx.free_call("reuse", lambda: reuse_check(
        tools, customer, payload.industries if campaign else None,
        other_campaign_ids(ctx) if campaign else set()), tool="supabase")
    shortfall = max(0, target - reuse["passed"])

    if ctx.dry:
        pages = -(-request_size(shortfall) // PAGE_SIZE) if shortfall else 0
        would = request_size(shortfall) if shortfall else 0
        lines = [f"Target:                 {target}",
                 f"Already in Supabase:    {reuse['existing']} companies for this customer, {reuse['passed']} pass the judge",
                 f"Not reused:             {reuse.get('skipped_other_segment', 0)} other segment, "
                 f"{reuse.get('skipped_other_campaign', 0)} used by another campaign of this run",
                 f"Shortfall:              {shortfall}",
                 f"Would buy:              {would} companies (about {pages} page(s) of 25)" if shortfall
                 else "Would buy:              NOTHING (reuse covers the target)"]
        return RunnerResult("dry", achieved=reuse["passed"], target=target,
                            output={"existing": reuse["existing"], "reused_passing": reuse["passed"],
                                    "skipped_other_segment": reuse.get("skipped_other_segment", 0),
                                    "skipped_other_campaign": reuse.get("skipped_other_campaign", 0),
                                    "shortfall": shortfall, "would_request": would, "pages": pages, "lines": lines})

    # Progress and loop state from the latest snapshot
    snapshots = [row for row in ctx.steps("state") if row["status"] == "done"]
    last = snapshots[-1]["output"] if snapshots else {}
    progress = {"consumed": list(last.get("consumed", [])), "mores": last.get("mores", 0),
                "switched": last.get("switched")}
    state = LoopState.from_json(last["loop"]) if last.get("loop") else None
    earlier = earlier_searches(ctx)
    ledgered = LedgeredTools(tools, ctx, progress, earlier)

    def new_state() -> LoopState:
        return LoopState(work_order=task["work_order"], target=shortfall, seen=set(reuse["existing_domains"]))

    # 3. an unknown paid search: a human decides (rerun / skip / stop)
    if unknown:
        row = unknown[-1]
        decision = latest_unconsumed(ctx, ("paid_call_unknown",), progress["consumed"])
        if decision is None or decision["status"] == "open":
            return RunnerResult.waiting("paid_call_unknown", {
                "text": f"{task['task_id']}: the paid company search {row['idempotency_key']} was interrupted; "
                        "we cannot know if it ran (and was charged). rerun = search again, skip = treat that "
                        "round as empty, stop = stop this task.",
                "call": row["idempotency_key"], "request": row["request"]})
        answer = decision["answer"]
        progress["consumed"].append(decision["id"])
        finish_step(row["id"], "failed", error=f"outcome unknown; human chose '{answer}' (decision #{decision['id']})")
        if answer == "skip":
            state = state or new_state()
            number = state.rounds + 1 if state.log else 0
            state.log.append({"round": number, "skipped": True, "reason": f"unknown paid search skipped (decision #{decision['id']})"})
            state.rounds, state.received, state.last_passed = number, 0, 0
        ledgered.save_snapshot(state)
        if answer == "stop":
            return RunnerResult.stopped(f"stopped after an interrupted paid search (decision #{decision['id']}): {decision['reason']}")

    # 4. buy only the shortfall
    if shortfall > 0:
        state = state or new_state()
        rounds_logged = len([entry for entry in state.log if "payload" in entry])
        done_searches = [row for row in ctx.steps("search") if row["status"] == "done"]
        if len(done_searches) > rounds_logged:
            # Crash after the search, before the judge: judge the SAVED reply, no new search.
            ledgered.replay = done_searches[-1]["response"]["items"]
            run_round(state.rounds + 1 if state.log else 0, "replay",
                      CompanyPayload.model_validate(done_searches[-1]["request"]["payload"]), state,
                      "saved reply judged after a crash", ledgered)
        repeat = used_up(payload.model_dump(), earlier) if not state.log else None
        if repeat:
            # Not bought again: straight to a wider search (the extra rounds below see received = 0 -> adjust).
            state.log.append({"round": 0, "strategy": "skipped", "repeat_of": payload.model_dump(), "received": 0,
                              "new": 0, "passed": 0,
                              "explanation": f"Not searched again: {repeat['week_task']} searched these exact filters "
                                             f"and got every company there is ({repeat['received']}); a wider "
                                             "search follows."})
            ledgered.save_snapshot(state)
        if not state.log:
            try:
                run_round(0, "initial", payload.model_copy(update={"company_count": request_size(shortfall),
                                                                   "coveredpages": payload.coveredpages}),
                          state, f"Initial search for the shortfall of {shortfall}", ledgered)
            except ToolError as error:
                ledgered.save_snapshot(None if not state.log else state)
                return RunnerResult.failed(str(error))

        while True:
            rounds_allowed = MAX_EXTRA_ROUNDS * (1 + progress["mores"] + (1 if progress["switched"] else 0))
            if count_passed(state.all_judged) < shortfall and state.rounds < rounds_allowed:
                run_extra_rounds(state, rounds_allowed - state.rounds, ledgered)
                ledgered.save_snapshot(state)
            if count_passed(state.all_judged) >= shortfall:
                break

            # 5a. the group is used up: a new group close to it, by itself, once (should_switch)
            found = count_passed(state.all_judged)
            if should_switch(found, shortfall, campaign, progress["switched"]):
                progress["switched"] = {"round": state.rounds, "before": found, "from": previous_payload(state.log)}
                state.received, state.last_passed = 0, 0          # the next round designs a new search
                ledgered.save_snapshot(state)
                continue
            if progress["switched"] and found > progress["switched"]["before"]:
                break   # the new group brought companies: go on with them, nobody is asked

            # 5. goal check: still short after the allowed rounds
            decision = latest_unconsumed(ctx, GOAL_KINDS, progress["consumed"])
            if decision is None or decision["status"] == "open":
                achieved = reuse["passed"] + count_passed(state.all_judged)
                kind = "goal_check_final" if progress["mores"] >= MAX_USER_RETRIES else "goal_check"
                ledgered.save_snapshot(state)
                text, ran_out = goal_text(task, achieved, target, state.rounds + 1, count_passed(state.all_judged),
                                          earlier, kind == "goal_check_final")
                tried = switch_result(state, progress["switched"]) if progress["switched"] else None
                if tried:
                    text = f"A new group was tried too ({group_words(tried['to'])}) and found nothing new. " + text
                return RunnerResult.waiting(kind, {
                    "text": text,
                    "achieved": achieved, "target": target, "used_up": ran_out,
                    "details": rejection_summary(state.all_judged)})
            progress["consumed"].append(decision["id"])
            ledgered.save_snapshot(state)
            if decision["answer"] == "more":
                progress["mores"] += 1
                continue
            if decision["answer"] == "stop":
                return RunnerResult.stopped(f"stopped at the goal check (decision #{decision['id']}): {decision['reason']}")
            break   # continue with what we have

    # 6. save passed NEW companies for this customer; record which rows belong to this run
    new_passed = [c for c in (state.all_judged if state else []) if c["validation"]["status"] == "pass"]
    saved = ctx.free_call("save", lambda: {"ids": tools.save_companies(new_passed, customer)}, tool="supabase")
    achieved = reuse["passed"] + len(new_passed)
    output = owned_rows_output(ctx.run, company_ids=reuse["passed_ids"] + list(saved["ids"].values()),
                               achieved=achieved, target=target, reused=reuse["passed"], bought=len(new_passed),
                               shortfall=max(0, target - achieved), searches=len(ctx.steps("search")),
                               skipped_other_segment=reuse.get("skipped_other_segment", 0),
                               skipped_other_campaign=reuse.get("skipped_other_campaign", 0))
    switched = switch_result(state, progress["switched"]) if state and progress.get("switched") else None
    group = group_to_carry(state, switched, carried)
    if switched:
        output["switched"] = switched
    if group:
        output["group"] = group
    if carried:
        output["carried_from"] = carried["week_task"]
    continued = "continued by itself: new group" if switched and switched["new"] > 0 else "continued by a human"
    note = (f"{achieved} of {target}: {reuse['passed']} reused, {len(new_passed)} new"
            + (f", short by {target - achieved} ({continued})" if achieved < target else "")
            + (f"; the old group ran out, now searching {group_words(switched['to'])}" if switched else ""))
    return RunnerResult.done(achieved, target, output, note)
