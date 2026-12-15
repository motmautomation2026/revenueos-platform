"""
master_agent.py
===============

The brain: reads the customer's strategy document, understands it, analyses revenue,
plans the month as CAMPAIGNS (campaigns.py), asks a human to approve, then writes work orders and the approval proof.

FLOW
----
    read_document (+ the FACTS: campaigns.read_facts, free reads) -> understand_document -> analyze_revenue
        -> plan_month (the sales-manager prompt) -> validate_plan (campaigns.check_campaigns; problems go back to
        the AI, up to 3 rounds; then code shrinks the numbers, else "We couldn't finish the plan -- retry")
        -> human_review -> create_work_orders (one per task campaigns_to_tasks built)
    Own product (intake_source.json project_type): sign-ups, CTA signup_link, no revenue / close-rate forecast.

APPROVAL (code decides, see plan_approval.py)
--------
    the plan reaches a person only when it passes every check: 'yes' approves
    other text       feedback: the brain re-plans ('plan: ...' / 'analysis: ...')
    Who approves: PLAN_APPROVER in .env (required; checked BEFORE planning starts).

READS
-----
    data/extracted.txt            the customer's strategy document (text; default, from extract_html.py)
    data/intake_document.txt      with --intake: the platform plan as a document (from intake_adapter.py)
    data/intake_numbers.json      with --intake: revenue numbers taken by CODE from the platform plan (AOV,
                                  close rates, capacity, sales cycle, valid enquiries). They WIN over the
                                  LLM's numbers (settle_revenue_numbers); any other LLM number needs a quote
                                  found word for word in the document, else it is removed and listed as missing.
    knowledge/motm_context.md     MOTM context
    .env                          OPENAI_API_KEY, OPENAI_MODEL, PLAN_APPROVER

WRITES (old versions are MOVED, never deleted, to data/archive/<YYYYMMDD-HHMMSS>/ only AFTER approval
        and the work orders, just before the new files are saved; a stop or LLM timeout before that
        leaves the old plan files in place)
------
    data/understanding.json, data/revenue_analysis.json, data/month_plan.json
    data/work_orders.json         approved work orders (one per plan task)
    data/plan_approval.json       approval proof: approved_at, approved_by, answer, overridden,
                                  override_reason, validation_errors_at_approval, fingerprints
                                  of work_orders / month_plan / revenue_analysis

RUN
---
    python master_agent.py        uses LLM calls; after approval the current plan files are moved to data/archive/
    Importing this file runs nothing (the run is inside main()).
    LLM: quickicp.ask_llm / ask_llm_batch (OPENAI_MODEL, temperature 0, 2 retries): 120 s per attempt,
    300 s for the month plan and the work orders.

DEBUGGING
---------
    "STOPPED: PLAN_APPROVER is missing"   -> add PLAN_APPROVER=<your name> to .env
    "We couldn't finish the plan -- retry" -> the plan still broke a check after 3 rounds + the shrink; the
        problems are in logs/brain-*.log (and Sentry)
    "STOPPED: Month plan: the LLM did not answer within 300 s (2 retries)" -> nothing was saved or moved;
        run again (check the internet connection / OpenAI status)
    Plan check problems are printed per round ("Plan check N: ...").
    Next step after approval: python orchestrator.py load <YYYY-MM>
"""

import logging
import json
import os
import re
import sys
import warnings
from typing import TypedDict

from dotenv import load_dotenv
from langgraph.graph import StateGraph, START, END
from langgraph.types import interrupt, Command
from langgraph.checkpoint.memory import MemorySaver
from pydantic import BaseModel, Field

from plan_approval import (APPROVAL_FILE, archive_plan_files, ask_approval, describe, plan_approver,
                           write_proof)
from quickicp import LLM_TIMEOUT_LONG, ToolError, ask_llm, ask_llm_batch, report_event, usage_summary, TEST_MODE
import campaigns
import platform_approval
from brain_memory import lessons_text
from weekly.targets import campaign_targets

_LESSONS: dict = {}


def earlier_lessons() -> str:
    """Approved lessons of earlier months for this customer ('' = none: the prompts stay exactly as before).
    Lessons from TEST runs only when this plan is in test mode AND --allow-test is given (a real plan never gets them)."""
    key = (os.getenv("CUSTOMER_KEY") or "").strip()
    if key not in _LESSONS:
        _LESSONS[key] = lessons_text(key, allow_test=TEST_MODE and "--allow-test" in sys.argv) if key else ""
    return _LESSONS[key]

load_dotenv()

warnings.filterwarnings("ignore", message=".*Deserializing unregistered type.*")
logging.getLogger("langgraph").setLevel(logging.ERROR)

MOTM_CONTEXT_PATH = "knowledge/motm_context.md"


# ================= 1. UNDERSTANDING: what the document says =================

class PrioritySegment(BaseModel):
    tier: str = Field(description="P1, P2 or P3")
    segment: str
    reason: str


class Target(BaseModel):
    milestone: str
    target: str
    period: str


class PhaseActivities(BaseModel):
    phase: str
    period: str
    activities: list[str]


class Geography(BaseModel):
    region: str
    priority: str = Field(description="High, Medium or Test, exactly as written")
    clusters: list[str] = Field(
        description="Each named industrial belt, state or city exactly as written, "
                    "e.g. 'Mumbai–Pune industrial belt', 'Ankleshwar', 'Dahej'. Do not include 'public_data_to_verify'."
    )
    relevant_demand: list[str] = Field(description="Industries present in these clusters")
    reason: str
    needs_verification: bool = Field(
        description="True if the document marks these clusters as public data to verify"
    )


class FunnelFact(BaseModel):
    metric: str
    value: str = Field(description="Exactly as written; empty string if the document leaves it blank")
    unit: str
    source: str
    confidence: str


class Understanding(BaseModel):
    customer_name: str
    business_summary: str
    priority_segments: list[PrioritySegment]
    geographies: list[Geography]
    current_lead_sources: list[str] = Field(
        description="How the customer sells today, before MOTM (e.g. referrals, tenders)"
    )
    motm_channels: list[str] = Field(
        description="Only the channels MOTM will run, from the Lead engine section"
    )
    targets: list[Target]
    roadmap_activities: list[PhaseActivities] = Field(
        description="Every roadmap phase with its listed activities, exactly as written"
    )
    economics: list[FunnelFact] = Field(
        description="Every customer number on order value, conversion rates (inbound and outbound), sales cycle, "
                    "approval layers, follow-ups, repeat orders, margin and capacity, exactly as written. "
                    "Check both the diagnosis cards and the funnel facts table."
    )
    customer_resources: list[str] = Field(
        description="What the customer has that MOTM can use: technical team, alliances, proof assets, "
                    "support, references, existing relationships"
    )
    customer_constraints: list[str] = Field(
        description="Customer-side limits: capacity, response time, approval layers, price sensitivity"
    )
    qualification_questions: list[str]
    grade_rules: list[str] = Field(description="Meaning of each lead grade (A, B, C) exactly as written")
    customer_inputs_needed: list[str] = Field(
        description="What MOTM needs from the customer: proof assets, approvals, operational support"
    )
    customer_responsibilities: list[str]
    data_gaps: list[str]


# ================= 2. REVENUE ANALYSIS =================

class NumberSource(BaseModel):
    field: str = Field(description="The field name, e.g. 'qualified_opportunities_low' or 'aov_low_inr'")
    quote: str = Field(description="The exact sentence from the source document the number comes from")


class RevenueInputs(BaseModel):
    revenue_goal: str = Field(description="The customer's revenue or growth goal as written; 'not stated' if absent")
    aov_as_written: str = Field(description="Average order value exactly as written, e.g. '₹30 lakh to ₹2 crore'; "
                                            "empty if not given")
    aov_low_inr: float | None = Field(description="Lower AOV in rupees. 1 lakh = 100000, 1 crore = 10000000. "
                                                  "Null if not given")
    aov_high_inr: float | None = Field(description="Upper AOV in rupees (same as low if a single value). "
                                                   "Null if not given")
    outbound_close_rate_low_pct: float | None = Field(
        description="Outbound (or overall, if no split) enquiry-to-order rate, lower bound. Null if not given")
    outbound_close_rate_high_pct: float | None = Field(
        description="Upper bound (same as low if a single value). Null if not given")
    inbound_close_rate_pct: float | None = Field(description="Inbound rate if the document gives one; otherwise null")
    capacity_per_month: str = Field(description="Customer delivery capacity exactly as written; 'not stated' if absent")
    sales_cycle_weeks: float | None = Field(description="Only if the document gives a number; otherwise null")
    qualified_opportunities_low: int | None = Field(
        description="Lower bound of the roadmap target the close rate applies to (for an enquiry-to-order rate: "
                    "valid enquiries; never prospects, pipeline opportunities or RFQs)")
    qualified_opportunities_high: int | None = Field(description="Upper bound of that same target")
    opportunities_period: str = Field(description="Period of that target, e.g. 'Month 1–3'")
    customer_resources_to_use: list[str] = Field(description="Which customer resources MOTM should use, and how")
    revenue_levers: list[str] = Field(
        description="Actions most likely to increase revenue for this customer, given MOTM's process and limitations"
    )
    revenue_risks: list[str]
    missing_for_revenue_forecast: list[str]
    number_sources: list[NumberSource] = Field(
        description="For EVERY number you fill: the field name and the exact sentence from the source document")


class RevenueAnalysis(RevenueInputs):
    expected_orders_low: float | None
    expected_orders_high: float | None
    expected_revenue_low_inr: float | None
    expected_revenue_high_inr: float | None
    forecast_note: str
    numbers_source: dict[str, str] = {}          # per number group: 'platform plan: ...' or 'LLM, quoted: ...'


# ================= REVENUE NUMBERS: code decides =================

# Number groups: the platform plan's values win; an LLM value must carry a quote found in the document.
QUOTE_GROUPS = {
    "aov": ("aov_low_inr", "aov_high_inr"),
    "outbound_close_rate": ("outbound_close_rate_low_pct", "outbound_close_rate_high_pct"),
    "inbound_close_rate": ("inbound_close_rate_pct",),
    "sales_cycle_weeks": ("sales_cycle_weeks",),
    "qualified_opportunities": ("qualified_opportunities_low", "qualified_opportunities_high"),
}
PLAN_TEXT_FIELDS = ("aov_as_written", "capacity_per_month", "opportunities_period")


def plan_numbers(document_path: str) -> dict | None:
    """data/intake_numbers.json next to the intake document (master_agent --intake); None for the fallback."""
    if not document_path.endswith("intake_document.txt"):
        return None
    path = os.path.join(os.path.dirname(document_path), "intake_numbers.json")
    if not os.path.exists(path):
        return None
    with open(path, encoding="utf-8") as file:
        return json.load(file)


def intake_source(document_path: str) -> dict | None:
    """data/intake_source.json next to the intake document (intake_adapter); None for the scraped-document fallback."""
    if not document_path.endswith("intake_document.txt"):
        return None
    path = os.path.join(os.path.dirname(document_path), "intake_source.json")
    if not os.path.exists(path):
        return None
    with open(path, encoding="utf-8") as file:
        return json.load(file)


def intake_channels(document_path: str) -> list[str] | None:
    """The customer's chosen channels (intake_adapter 'channels'); None without an intake = every channel."""
    return (intake_source(document_path) or {}).get("channels")


def intake_project(document_path: str) -> dict:
    """The project type + sign-up URL the worker (run_for.py) put into intake_source.json (none = a client project),
    and the buyer personas intake_adapter read from the checklist."""
    source = intake_source(document_path) or {}
    return {"project_type": source.get("project_type") or "client", "signup_url": source.get("signup_url") or "",
            "personas": source.get("personas") or []}


OUTREACH_CHANNELS = campaigns.OUTREACH_CHANNELS


def squash(text: str | None) -> str:
    """Lowercase, single spaces: a quote matches the document regardless of line breaks or case."""
    return " ".join((text or "").lower().split())


def settle_revenue_numbers(inputs: RevenueInputs, plan: dict | None,
                           document_text: str) -> tuple[RevenueInputs, dict[str, str]]:
    """
    Code decides the revenue numbers (same input -> same numbers):
        1. a number group in the platform plan (intake_numbers.json) -> that value, whatever the LLM said
        2. else an LLM value is kept ONLY with a number_sources quote found word for word in the document;
           otherwise it is removed and listed in missing_for_revenue_forecast
    Returns (settled inputs, {group: where the number came from}).
    """
    plan = plan or {}
    plan_sources = plan.get("sources", {})
    values = inputs.model_dump()
    quotes: dict[str, list[str]] = {}
    for item in inputs.number_sources:
        quotes.setdefault(item.field.strip(), []).append(item.quote)
    document = squash(document_text)
    missing, settled = list(values["missing_for_revenue_forecast"]), {}
    for group, fields in QUOTE_GROUPS.items():
        if group in plan_sources:
            for field in fields:
                if field in plan:
                    values[field] = plan[field]
            settled[group] = f"platform plan: {plan_sources[group]}"
            continue
        if all(values[field] is None for field in fields):
            continue
        given = [quote for name in (group, *fields) for quote in quotes.get(name, [])]
        found = next((quote for quote in given if squash(quote) and squash(quote) in document), None)
        if found:
            settled[group] = f"LLM, quoted: '{found.strip()}'"
        else:
            for field in fields:
                values[field] = None
            missing.append(f"{group}: the LLM gave a number without a source quote found in the document "
                           "(removed by code)")
    for field in PLAN_TEXT_FIELDS:
        if field in plan:
            values[field] = plan[field]
    if "capacity_per_month" in plan_sources:
        settled["capacity_per_month"] = f"platform plan: {plan_sources['capacity_per_month']}"
    values["missing_for_revenue_forecast"] = missing
    return RevenueInputs(**values), settled


# ================= 3. WORK ORDERS: what each tool task returns =================

OUTPUTS = {
    ("QuickICP", "accounts"): ["company_name", "website_domain", "industry", "segment", "tier", "cluster", "city", "state",
                               "company_size", "priority_rank", "fit_reason", "source", "cluster_verified (yes/no)"],
    ("QuickICP", "contacts"): ["company_name", "website_domain", "contact_name", "designation", "buying_role", "phone",
                               "email", "linkedin_url", "source", "verified_status"],
    ("Quickhowl", "calls"): ["call_id", "contact_name", "company_name", "phone", "called_at",
                             "call_status (connected/no_answer/busy/wrong_number/not_reachable)",
                             "outcome (interested/callback/not_interested/technical_question)", "callback_at",
                             "summary", "recording_url", "transcript_url", "next_action"],
    ("Email Agent", "emails"): ["message_id", "contact_name", "email", "sent_at", "delivery_status (delivered/bounced)",
                                "opened (yes/no)", "reply_text",
                                "reply_type (interested/not_now/unsubscribe/wrong_person/out_of_office)", "next_action"],
    ("WhatsApp Agent", "messages"): ["message_id", "contact_name", "phone", "sent_at", "template", "delivery_status",
                                     "reply_text", "reply_type", "next_action"],
}
# Copied from the plan task onto its work order (code, never the LLM).
TASK_KEYS = ("task", "target", "tier", "geography", "revenue_link", "campaign", "audience", "approach", "messages",
             "signup_url", "weekly_sends", "weekly_contacts", "max_per_day", "waiting", "personas")
MAX_PLAN_ROUNDS = 3
PLAN_FAILED = "STOPPED: We couldn't finish the plan — retry."


class WorkOrderDetails(BaseModel):
    task_id: str
    instructions: list[str] = Field(description="Clear steps the agent must follow to produce its fixed output fields")
    inputs_needed: list[str] = Field(
        description="Data, assets or approvals needed before starting, naming the task that provides each"
    )
    done_when: str = Field(description="How we know the task is complete and correct")
    escalate_if: str = Field(description="When to stop and escalate, and to whom")


# ================= 4. STATE =================

class MasterState(TypedDict):
    document_path: str
    facts: dict                       # campaigns.read_facts: measured by code, never changed by the LLM
    motm_context: str
    document_text: str
    understanding: Understanding
    revenue_analysis: RevenueAnalysis
    month_plan: dict                  # the campaign plan (campaigns.publish once it passes the check)
    plan_errors: list[str]
    plan_attempts: int
    user_feedback: str
    analysis_feedback: str
    plan_feedback: str
    plan_approved: bool
    work_orders: list[dict]


# ================= 5. NODES =================

def motm_block(state: MasterState) -> str:
    return "MOTM operating context (always follow this; it is how MOTM works):\n" + state["motm_context"]


# ================= 6. NODES =================

def read_document(state: MasterState) -> dict:
    with open(state["document_path"], "r", encoding="utf-8") as file:
        text = file.read()
    with open(MOTM_CONTEXT_PATH, "r", encoding="utf-8") as file:
        motm_context = file.read()
    print("Read customer document characters:", len(text))
    print("Read MOTM context characters:", len(motm_context))
    path = state["document_path"]
    facts = campaigns.read_facts((os.getenv("CUSTOMER_KEY") or "").strip(), intake_project(path), intake_channels(path))
    return {"document_text": text, "motm_context": motm_context, "facts": facts}


def understand_document(state: MasterState) -> dict:
    prompt = (
        "You are the Master Agent of MOTM Revenue OS. "
        "Read this approved go-to-market strategy and extract the facts exactly as written. "
        "Do not invent numbers. If something is missing, list it in data_gaps.\n\n"
        + state["document_text"]
    )
    return {"understanding": ask_llm(Understanding, prompt, "Understanding")}


def analyze_revenue(state: MasterState) -> dict:
    parts = [
        "You are the revenue analyst inside the Master Agent of MOTM Revenue OS. "
        "MOTM's end goal is revenue for the customer, not just leads.",
        motm_block(state),
        "Analyse the customer's data:\n"
        "- Extract revenue inputs as numbers only when the document gives them; otherwise null. Never guess numbers.\n"
        "- Convert Indian units exactly: 1 lakh = 100000, 1 crore = 10000000. Keep the original text in "
        "aov_as_written.\n"
        "- If the document gives separate inbound and outbound conversion rates, put them in the matching fields. "
        "MOTM's work is outbound.\n"
        "- For qualified opportunities, use the roadmap target that the close rate applies to (for an "
        "enquiry-to-order rate: valid enquiries; never prospects, pipeline opportunities or RFQs) and state its period.\n"
        "- For EVERY number you fill, add an entry to number_sources: the field name and the exact sentence from the "
        "source document it comes from. A number without a matching quote is removed.\n"
        "- List which customer resources MOTM should use, and how.\n"
        "- List the revenue levers that will most increase this customer's revenue, considering MOTM's "
        "limitations (lead quality, sales capacity, customer delivery capacity, client response time, "
        "technical training, channel limits). Levers are about the customer's business, never about plan "
        "scheduling or which week something starts.\n"
        "- List revenue risks and what is missing for a revenue forecast.",
        "Customer understanding:\n" + state["understanding"].model_dump_json(indent=2),
        "Source document:\n" + state["document_text"],
    ]
    if earlier_lessons():
        parts.append(earlier_lessons())

    analysis_fb = state.get("analysis_feedback", "")
    previous = state.get("revenue_analysis")
    if analysis_fb and previous:
        parts.append("Your previous analysis:\n" + previous.model_dump_json(indent=2))
        parts.append("The user asked for these corrections to the analysis. Apply them:\n" + analysis_fb)

    inputs = ask_llm(RevenueInputs, "\n\n".join(parts), "Revenue analysis")
    # Code decides the numbers: the platform plan's numbers win; an LLM number needs a quote from the document.
    inputs, numbers_source = settle_revenue_numbers(inputs, plan_numbers(state["document_path"]), state["document_text"])

    orders_low = orders_high = revenue_low = revenue_high = None
    opp_low, opp_high = inputs.qualified_opportunities_low, inputs.qualified_opportunities_high
    rate_low = inputs.outbound_close_rate_low_pct
    rate_high = inputs.outbound_close_rate_high_pct if inputs.outbound_close_rate_high_pct is not None else rate_low
    aov_low = inputs.aov_low_inr
    aov_high = inputs.aov_high_inr if inputs.aov_high_inr is not None else aov_low

    if rate_low is not None and opp_low is not None:
        orders_low = round(opp_low * rate_low / 100, 1)
    if rate_high is not None and opp_high is not None:
        orders_high = round(opp_high * rate_high / 100, 1)

    if aov_low is not None and orders_low is not None:
        revenue_low = orders_low * aov_low
    if aov_high is not None and orders_high is not None:
        revenue_high = orders_high * aov_high

    if (state.get("facts") or {}).get("project_type") == "own_product":
        orders_low = orders_high = revenue_low = revenue_high = None
        note = "Own product: the goal is sign-ups; no revenue or close-rate forecast."
    elif aov_low is None:
        note = "Revenue forecast blocked: average order value is missing; ask the customer for it."
    elif orders_low is None:
        note = "Revenue forecast blocked: close rate or opportunity target is missing."
    else:
        note = (f"Forecast over {inputs.opportunities_period}: qualified opportunities x outbound close rate x AOV "
                f"(AOV as written: {inputs.aov_as_written}). A wide AOV range makes the revenue range wide.")
    platform = sorted(group for group, source in numbers_source.items() if source.startswith("platform plan"))
    if platform:
        note += f" Numbers taken by code from the platform plan: {', '.join(platform)}."

    analysis = RevenueAnalysis(
        **inputs.model_dump(),
        expected_orders_low=orders_low,
        expected_orders_high=orders_high,
        expected_revenue_low_inr=revenue_low,
        expected_revenue_high_inr=revenue_high,
        forecast_note=note,
        numbers_source=numbers_source,
    )
    return {"revenue_analysis": analysis}


AI_FIELDS = ("month", "goal", "campaigns", "reasoning")


def ai_part(plan: dict) -> dict:
    """What the AI wrote (code's additions left out), for a retry or a change request."""
    return {k: plan[k] for k in AI_FIELDS if k in plan}


def hard_rules(facts: dict) -> str:
    own = facts["project_type"] == "own_product"
    weeks = facts["weeks"]
    rules = [
        f"Use ONLY these outreach channels: {', '.join(campaigns.CHANNEL_WORDS[c] for c in facts['channels'])}. Never "
        "name any other outreach channel anywhere in the plan.",
        "Per channel and week, the sends of ALL campaigns together stay within that week's capacity; their "
        "max_per_day together stays within the daily cap.",
        "Units: weekly_sends = sends per WEEK (all working days together: a 50-a-day cap is up to 250 a week); "
        f"max_per_day = sends per DAY. weekly_sends <= max_per_day x {campaigns.caps.WORKING_DAYS} working days "
        f"(calls x {campaigns.caps.CALL_DAYS}). While the target is not met, use the capacity: plan each week's sends "
        "close to that week's capacity (contacts with them), and every campaign that buys contacts sends to them.",
        f"Numbers add up: weekly_contacts and every weekly_sends have exactly {weeks} numbers; weekly_contacts add up "
        "to contacts; a channel sends at most once per person (sends <= contacts; email: one email, no sequences); "
        f"accounts <= contacts x {campaigns.ACCOUNTS_PER_PERSON}.",
        f"All campaigns' contacts together stay within the lead budget ({facts['lead_budget']}).",
        "The campaign goals add up to at least goal.target. Base expected_rate on the measured rates. If the target "
        "cannot fit the capacity, still plan the best that fits; code judges realism.",
        "1 to 4 campaigns, each one clear segment (industries, size, cities, titles) with messages A and B of clearly "
        "different angles, and a change_rule ('after N sends with 0 interested -> new angle for B').",
        ("Own product: the goal unit is 'signups', counted as interested replies; every message's cta is "
         "'signup_link'; sending starts in week 1. Never forecast revenue or close rates."
         if own else
         "Client project: the goal unit is 'interested leads'; cta is 'reply' or 'book_call'. The client approves "
         "the list and the messages in week 1; hot leads are handed over to the client's sales team."),
        "Prefer segments and angles that worked in the last results; never repeat what clearly failed.",
    ]
    if facts.get("personas"):
        rules.append("Every campaign's titles come ONLY from the buyer personas: " + "; ".join(facts["personas"])
                     + ". These are the people who raise the need for and decide on the customer's product. Who the "
                     "customer's target companies sell to or buy through (e.g. purchase, procurement, sourcing, plant "
                     "roles) is never a contact unless a persona names it.")
    return "Hard rules (code checks every one; a broken rule sends the plan back to you):\n" + "\n".join(
        f"{n}. {rule}" for n, rule in enumerate(rules, start=1))


def plan_month(state: MasterState) -> dict:
    facts = state["facts"]
    own = facts["project_type"] == "own_product"
    parts = [
        "You are the sales manager of "
        + state["understanding"].customer_name + " at MOTM Revenue OS. Plan this month's outbound CAMPAIGNS: who to "
        "contact, how many people, on which channel, week by week, with which two messages, and what each brings.",
        "The business:\n" + state["understanding"].model_dump_json(indent=2)
        + ("" if own else "\n\nRevenue analysis:\n" + state["revenue_analysis"].model_dump_json(indent=2)),
        "FACTS -- measured by code, do not change them:\n" + campaigns.facts_text(facts),
        hard_rules(facts),
    ]
    if earlier_lessons():
        parts.append(earlier_lessons())
    parts.append("Answer in the given schema: month, goal {unit, target, counted_as}, campaigns, reasoning. "
                 "Campaign ids C1, C2, ... in order.")

    plan_fb, analysis_fb = state.get("plan_feedback", ""), state.get("analysis_feedback", "")
    previous = state.get("month_plan")
    errors = state.get("plan_errors", [])
    if previous and (plan_fb or analysis_fb or errors):
        parts.append("Your previous plan:\n" + json.dumps(ai_part(previous), indent=2, ensure_ascii=False))
    if previous and plan_fb:
        parts.append("The user reviewed it and asked for these changes. Apply them fully, while keeping the hard "
                     "rules:\n" + plan_fb)
    elif previous and analysis_fb:
        parts.append("The analysis was just corrected by the user. Keep the previous plan and change it only where "
                     "the new analysis requires it.")
    if errors:
        parts.append("Your last plan failed these checks. Fix all of them:\n" + "\n".join(errors))

    plan = ask_llm(campaigns.CampaignPlan, "\n\n".join(parts), "Month plan", timeout=LLM_TIMEOUT_LONG)
    return {"month_plan": campaigns.normalize(plan.model_dump(mode="json"))}


def validate_plan(state: MasterState) -> dict:
    """
    check_campaigns (code). Problems go back to the AI (up to MAX_PLAN_ROUNDS rounds); after the last round code
    shrinks the numbers to the caps and the budget; anything still broken = an internal failure (log + Sentry),
    the platform shows only "We couldn't finish the plan -- retry". A clean plan is published (code's additions).
    """
    facts, plan = state["facts"], ai_part(state["month_plan"])
    errors = campaigns.check_campaigns(plan, facts)
    attempts = state.get("plan_attempts", 0) + 1
    print(f"Plan check {attempts}: {len(errors)} problem(s)")
    for error in errors:
        print("  -", error)
    if errors and attempts >= MAX_PLAN_ROUNDS:
        plan = campaigns.fill(campaigns.shrink(plan, facts), facts)
        left = campaigns.check_campaigns(plan, facts)
        if left:
            from orch.brain_log import write
            text = f"month plan failed after {attempts} rounds + shrink: " + " | ".join(left)
            write("ERROR", text)
            print("Plan failed after shrink (admin log only):\n  - " + "\n  - ".join(left))
            report_event("plan_failed", text, "error", customer=(os.getenv("CUSTOMER_KEY") or "").strip())
            raise ToolError(PLAN_FAILED)
        print("Numbers fitted by code to the caps and the lead budget (realism below).")
        errors = []
    if errors:
        return {"month_plan": plan, "plan_errors": errors, "plan_attempts": attempts}
    filled = campaigns.fill(plan, facts)             # a clean plan short of its target: unused capacity filled
    plan = plan if campaigns.check_campaigns(filled, facts) else filled
    return {"month_plan": campaigns.publish(plan, facts), "plan_errors": [], "plan_attempts": attempts}


def after_validation(state: MasterState) -> str:
    return "plan_month" if state["plan_errors"] else "human_review"


def split_feedback(text: str) -> tuple[str, str]:
    analysis_match = re.search(r"analysis:(.*?)(?=plan:|$)", text, re.IGNORECASE | re.DOTALL)
    plan_match = re.search(r"plan:(.*?)(?=analysis:|$)", text, re.IGNORECASE | re.DOTALL)
    if not analysis_match and not plan_match:
        return "", text.strip()
    analysis = analysis_match.group(1).strip() if analysis_match else ""
    plan = plan_match.group(1).strip() if plan_match else ""
    return analysis, plan


def human_review(state: MasterState) -> dict:
    decision = interrupt({"question": "Approve this plan or describe the changes you want."})
    if decision.get("approved"):
        return {"plan_approved": True, "user_feedback": "", "analysis_feedback": "", "plan_feedback": ""}
    text = decision.get("feedback", "")
    analysis_fb, plan_fb = split_feedback(text)
    return {"plan_approved": False, "user_feedback": text, "analysis_feedback": analysis_fb,
            "plan_feedback": plan_fb, "plan_attempts": 0}


def after_review(state: MasterState) -> str:
    if state["plan_approved"]:
        return "create_work_orders"
    if state.get("analysis_feedback"):
        return "analyze_revenue"
    return "plan_month"


def create_work_orders(state: MasterState) -> dict:
    """One work order per code-built task: the LLM writes only instructions / inputs / done / escalate."""
    plan, understanding = state["month_plan"], state["understanding"]
    shared = "\n\n".join([
        "You are the sales manager of MOTM Revenue OS. Write the work order for ONE task of the approved campaign plan.",
        motm_block(state),
        "Rules:\n"
        "- The task has a fixed tool and output; write instructions that produce exactly its output fields.\n"
        "- Follow the task's campaign: its audience (segment), messages A and B and their call to action.\n"
        f"- Only these outreach channels exist: {', '.join(campaigns.CHANNEL_WORDS[c] for c in state['facts']['channels'])}.\n"
        "- Escalate to the CAM.\n"
        "- Use only facts from the source document. Never invent names, numbers or claims.\n"
        "- If the task needs something another task produces, name that task_id in inputs_needed.\n"
        "- Never ask MOTM agents to do the customer's responsibilities (proposals, pricing, closing).",
        "Approved plan (for context):\n" + json.dumps(ai_part(plan), indent=2, ensure_ascii=False),
        "Source document:\n" + state["document_text"],
    ])
    tasks = plan["tasks"]
    prompts = [shared + "\n\nWrite the work order for this task only, with task_id exactly '" + task["task_id"]
               + "':\n" + json.dumps(task, indent=2, ensure_ascii=False) for task in tasks]
    results = ask_llm_batch(WorkOrderDetails, prompts, "Work orders", timeout=LLM_TIMEOUT_LONG, max_concurrency=5)
    work_orders = [{
        "work_order_id": f"WO-{task['task_id']}", "task_id": task["task_id"], "customer": understanding.customer_name,
        "agent": task["agent"], "task_type": ", ".join(task["task_types"]), "output_type": task["output_type"],
        "week": task["week"], "depends_on": task["depends_on"],
        **{k: task[k] for k in TASK_KEYS if k in task},
        "instructions": details.instructions, "inputs_needed": details.inputs_needed,
        "expected_output": OUTPUTS[(task["agent"], task["output_type"])],
        "done_when": details.done_when, "escalate_if": details.escalate_if,
    } for task, details in zip(tasks, results)]
    print(f"Work orders written: {len(work_orders)} of {len(tasks)}")
    return {"work_orders": work_orders}


# ================= 6. GRAPH =================

builder = StateGraph(MasterState)
builder.add_node("read_document", read_document)
builder.add_node("understand_document", understand_document)
builder.add_node("analyze_revenue", analyze_revenue)
builder.add_node("plan_month", plan_month)
builder.add_node("validate_plan", validate_plan)
builder.add_node("human_review", human_review)
builder.add_node("create_work_orders", create_work_orders)

builder.add_edge(START, "read_document")
builder.add_edge("read_document", "understand_document")
builder.add_edge("understand_document", "analyze_revenue")
builder.add_edge("analyze_revenue", "plan_month")
builder.add_edge("plan_month", "validate_plan")
builder.add_conditional_edges("validate_plan", after_validation, ["plan_month", "human_review"])
builder.add_conditional_edges("human_review", after_review,
                              ["analyze_revenue", "plan_month", "create_work_orders"])
builder.add_edge("create_work_orders", END)

graph = builder.compile(checkpointer=MemorySaver())


# ================= 7. RUN =================

def inr(value: float | None) -> str:
    if value is None:
        return "not available"
    if value >= 10_000_000:
        return f"₹{value / 10_000_000:.2f} crore"
    return f"₹{value / 100_000:.2f} lakh"


def print_analysis(analysis: RevenueAnalysis) -> None:
    print("\n===== REVENUE ANALYSIS =====")
    print("MOTM objective: maximise the customer's revenue, as fast as possible")
    print("Customer's revenue target:", analysis.revenue_goal)
    print("AOV as written:", analysis.aov_as_written or "not given")
    print(f"AOV: {inr(analysis.aov_low_inr)} – {inr(analysis.aov_high_inr)}")
    print(f"Outbound close rate (%): {analysis.outbound_close_rate_low_pct} – {analysis.outbound_close_rate_high_pct}")
    print("Inbound close rate (%):", analysis.inbound_close_rate_pct)
    print("Capacity:", analysis.capacity_per_month)
    print("Sales cycle (weeks):", analysis.sales_cycle_weeks)
    print(f"Qualified opportunities: {analysis.qualified_opportunities_low}–"
          f"{analysis.qualified_opportunities_high} over {analysis.opportunities_period}")
    print(f"Expected orders: {analysis.expected_orders_low} – {analysis.expected_orders_high}")
    print(f"Expected revenue: {inr(analysis.expected_revenue_low_inr)} – {inr(analysis.expected_revenue_high_inr)}")
    print("Forecast note:", analysis.forecast_note)
    print("Revenue levers:")
    for lever in analysis.revenue_levers:
        print(" -", lever)
    print("Customer resources to use:")
    for resource in analysis.customer_resources_to_use:
        print(" -", resource)
    print("Revenue risks:")
    for risk in analysis.revenue_risks:
        print(" -", risk)
    print("Missing for forecast:")
    for item in analysis.missing_for_revenue_forecast:
        print(" -", item)


def print_plan(plan: dict) -> None:
    goal, real = plan["goal"], plan["realism"]
    print(f"\n===== {plan['month']}: {goal['target']} {goal['unit']} ({goal['counted_as']}) =====")
    print(f"Realism: {real['verdict']} -- {real['why']}")
    for option in real["options"]:
        print("  option:", option)
    for c in plan["campaigns"]:
        seg = c["segment"]
        print(f"\n{c['id']} {c['name']}  goal {c['goal']}  (expected rate {c['expected_rate']})")
        print(f"  who: {', '.join(seg['industries'])}, size {seg['size']}, {', '.join(seg['cities']) or 'anywhere'}; "
              f"{', '.join(seg['titles'])}")
        print(f"  leads: {c['leads']['accounts']} accounts, {c['leads']['contacts']} contacts, per week "
              f"{c['leads']['weekly_contacts']}")
        for ch in c["channels"]:
            print(f"  {ch['channel']}: per week {ch['weekly_sends']}, max {ch['max_per_day']}/day")
        for v in ("A", "B"):
            print(f"  message {v}: {c['messages'][v]['angle']} (cta {c['messages'][v]['cta']})")
        print(f"  change rule: {c['change_rule']}")
    print("\nHuman steps:")
    for step in plan["human_steps"]:
        print(f" - {step['who']}: {step['step']} ({step['when']})")
    print("\nTasks: " + ", ".join(f"{t['task_id']} ({t['target']})" for t in plan["tasks"]))


def choose_document(argv: list[str]) -> str:
    """--intake -> the platform plan document (intake_adapter.py); otherwise the scraped document."""
    return "data/intake_document.txt" if "--intake" in argv else "data/extracted.txt"


def check_document(path: str) -> None:
    """Stop BEFORE planning (and before any file is moved) if the input document is missing."""
    if not os.path.exists(path):
        hint = "python intake_adapter.py" if path.endswith("intake_document.txt") else "python extract_html.py"
        raise ToolError(f"STOPPED: {path} is missing. Run first: {hint}")


def main(document_path: str = "data/extracted.txt") -> None:
    """Plan a month: read the document, plan the campaigns, ask a human to approve, write work orders + proof."""
    # Who approves must be known BEFORE planning, so we never plan for nothing.
    # Started for a platform request (run_for.py sets BRAIN_REQUEST_ID): the plan is approved in the
    # platform, and the approver is whoever approves it there. Otherwise: the typed prompt, as before.
    platform = platform_approval.from_environment()
    approver = platform.PENDING if platform else plan_approver()
    check_document(document_path)

    config = {"configurable": {"thread_id": "month-1-run"}}
    ticked = intake_channels(document_path)
    # "checklist" = the customer ticked an outreach channel; "default" = no answer (all three are planned, but the
    # compulsory check keeps the old rule: email + calls, since a project may have no WhatsApp phone).
    channels_source = "checklist" if any(c in OUTREACH_CHANNELS for c in ticked or ()) else "default"
    state = graph.invoke({"document_path": document_path}, config)

    approval, errors_at_approval = None, []
    errors: list[str] = []                     # a plan reaches a person only once every check passes
    targets = {}
    while "__interrupt__" in state:
        print_analysis(state["revenue_analysis"])
        print_plan(state["month_plan"])
        # Weekly mode: the goal + the lead budget (= the campaigns' contacts) go with the plan as editable numbers.
        targets = campaign_targets(state["month_plan"])
        if platform:
            # plan.channels: the ticked channels, so the platform and compulsory_problems require the same steps.
            shown = {**state, "month_plan": {**state["month_plan"], **targets,
                                             "channels": state["facts"]["channels"],
                                             "channels_source": channels_source}}
            reader = platform.reader(shown, [])
            approval, errors_at_approval = ask_approval([], read=reader), []
            approver = reader.approved_by or approver
        else:
            approval, errors_at_approval = ask_approval(errors), errors
        state = graph.invoke(Command(resume=approval["resume"]), config)

    # Approved and the work orders written: only NOW are the old plan files MOVED (never deleted) to
    # data/archive/<YYYYMMDD-HHMMSS>/, the proof first, so a stale proof never sits next to a new plan.
    # An LLM timeout or a stop before this point leaves the old plan files exactly where they were.
    archived = archive_plan_files()
    if archived:
        print(f"Old plan files moved to {archived}")

    for key, path in [("understanding", "data/understanding.json"),
                      ("revenue_analysis", "data/revenue_analysis.json"),
                      ("month_plan", "data/month_plan.json")]:
        if key in state:
            with open(path, "w", encoding="utf-8") as file:
                if key == "month_plan":
                    file.write(json.dumps({**state[key], **targets}, indent=2, ensure_ascii=False))
                else:
                    file.write(state[key].model_dump_json(indent=2))
            print(f"Saved {key} to {path}")

    work_orders = state.get("work_orders", [])
    if work_orders:
        with open("data/work_orders.json", "w", encoding="utf-8") as file:
            file.write(json.dumps(work_orders, indent=2, ensure_ascii=False))
        print("Saved work orders to data/work_orders.json")

        print("\n===== WORK ORDERS =====")
        for wo in work_orders:
            deps = ", ".join(wo["depends_on"]) if wo["depends_on"] else "none"
            print(f"\n{wo['work_order_id']} -> {wo['agent']} / {wo['output_type']} (week {wo['week']}, after: {deps})")
            print(f"  Target: {wo['target']}")
            print("  Instructions:")
            for i, step in enumerate(wo["instructions"], start=1):
                print(f"    {i}. {step}")
            print("  Needs:", "; ".join(wo["inputs_needed"]))
            print("  Returns:", "; ".join(wo["expected_output"]))
            print("  Done when:", wo["done_when"])
            print("  Escalate if:", wo["escalate_if"])

        # Proof LAST: it fingerprints the work_orders / month_plan / revenue_analysis files just written.
        proof = write_proof(approval, errors_at_approval, approver, len(work_orders))
        print(f"\nApproval proof saved to {APPROVAL_FILE}: {describe(proof)}")
        print("Next: python orchestrator.py load <YYYY-MM>")


if __name__ == "__main__":
    from quickicp import run_cli

    def cli() -> None:
        """The command line; run_cli turns a network drop into one STOPPED line (--debug: traceback)."""
        try:
            main(choose_document(sys.argv))
        except (ToolError, platform_approval.Stop) as error:
            print(error)
            sys.exit(1)
        finally:
            print()
            print(f"{usage_summary()}   (every call: data/llm_usage.jsonl)")

    run_cli(cli)

