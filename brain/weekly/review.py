"""
weekly/review.py  -  the Monday review of last week's batch W{n} (orch/week.py runs it when W{n+1} is added).

    numbers   code: per funnel stage (accounts, contacts, sent, interested) last week's target vs what it got, and the
              first stage behind (interested: the month's target / its Mondays). The details the explanation may use:
              per channel and version sent / opened / replied / bounced / answered / interested / warm, reply and call
              labels + objections, the list clean's counts, a few call summaries / reply texts.
    cause     ONE LLM call explains why that stage is behind, using only those numbers. Any number in its text that is
              not in the data -> the text is rejected (the code's numbers are saved alone, with why).
    saved     an answered `weekly_review` decision (decided_by brain, never open): question = numbers + text + the
              manager's note for the platform (month: target, so far, on track; per channel the winner and next
              week's change; the list clean's counts).
"""

import json
import re
from typing import Literal

from pydantic import BaseModel, Field

STAGES = ("accounts", "contacts", "sent", "interested")
KIND = {("QuickICP", "accounts"): "accounts", ("QuickICP", "contacts"): "contacts"}
OUTREACH = {"Email Agent": "email", "Quickhowl": "call", "WhatsApp Agent": "whatsapp"}
COUNTS = ("sent", "delivered", "opened", "replied", "bounced", "opted_out", "answered", "interested")
MAX_TEXTS = 8
ON_TRACK = 0.8                    # on track = at least 80% of the interested expected by now (the early-warning share)
TEXT_CHARS = 200


# Autonomy: the manager makes these changes itself (the ladder: message / timing on B, shift volume); audience and
# offer are only proposed (a person decides, manager_change). Never a stop.
ASK_CHANGES = ("audience", "offer")


class CampaignNote(BaseModel):
    campaign: str = Field(description="A campaign id from DATA.campaigns, e.g. C1")
    explanation: str = Field(description="How this campaign did last week, 1-2 plain sentences, ONLY numbers from DATA.")
    change: Literal["keep", "message", "timing", "audience", "offer", "volume"] = Field(
        description="The one change proposed for this campaign next week")
    why: str = Field(description="Why that change, one sentence, ONLY numbers from DATA.")


class ReviewText(BaseModel):
    cause: str = Field(description="Why the first stage behind its target is behind, in 1-3 plain sentences, "
                                   "using ONLY numbers and facts from DATA ('every stage on target' when none is).")
    next_step: str = Field(description="One concrete change for this week inside the rules (never stop a channel).")
    campaigns: list[CampaignNote] = Field(default_factory=list,
                                          description="One note per campaign in DATA.campaigns; empty when there are none.")


def week_tasks(tasks: list[dict], n: int) -> list[dict]:
    return [t for t in tasks if t["task_id"].startswith(f"W{n}-") and (t.get("work_order") or {}).get("week_start")]


def numbers(tasks: list[dict], n: int, target_interested: int, mondays: int) -> dict:
    """Code only: W{n}'s funnel, the first stage behind, and the details (all from the task rows)."""
    mine = week_tasks(tasks, n)
    stage = {s: {"target": 0, "got": 0} for s in STAGES}
    channels, campaigns, labels, objections, cleaned, texts = {}, {}, {}, {}, {}, []
    for t in mine:
        kind = KIND.get((t["agent"], t["output_type"]))
        if kind:
            stage[kind]["target"] += t.get("target_number") or 0
            stage[kind]["got"] += t.get("achieved_number") or 0
            continue
        channel = OUTREACH.get(t["agent"])
        if not channel:
            continue
        result = t.get("result") or {}
        got = result.get("results") or {}
        if (t.get("work_order") or {}).get("retry"):                       # a call retry: people the first call counted
            got = {**got, "sent": 0}
        stage["sent"]["target"] += t.get("target_number") or 0
        stage["sent"]["got"] += got.get("sent") or 0
        stage["interested"]["got"] += got.get("interested") or 0
        wo = t.get("work_order") or {}
        variant = wo.get("variant") or t["task_id"].rsplit("-", 1)[-1]       # old rows: the id's last part
        versions = [channels.setdefault(channel, {}).setdefault(variant, {})]
        if (wo.get("campaign") or {}).get("id"):                               # W{n}-C{k}-…: per campaign too
            versions.append(campaigns.setdefault(wo["campaign"]["id"], {}).setdefault(channel, {}).setdefault(variant, {}))
        for version in versions:
            for key in COUNTS:
                version[key] = version.get(key, 0) + (got.get(key) or 0)
        for value in (result.get("labels") or {}).values():
            if isinstance(value, dict) and value.get("label"):
                labels[value["label"]] = labels.get(value["label"], 0) + 1
                if value.get("objection"):
                    objections[value["objection"]] = objections.get(value["objection"], 0) + 1
        for reason, count in ((result.get("list_clean") or {}).get("dropped") or {}).items():
            cleaned[reason] = cleaned.get(reason, 0) + count
        texts += [{"channel": lead.get("channel") or channel, "outcome": lead.get("outcome") or lead.get("label"),
                   "text": (lead.get("text") or "")[:TEXT_CHARS]} for lead in result.get("leads") or [] if lead.get("text")]
    stage["interested"]["target"] = round(target_interested / mondays, 1) if mondays else 0
    behind = next((s for s in STAGES if stage[s]["target"] and stage[s]["got"] < stage[s]["target"]), None)
    so_far = sum(((t.get("result") or {}).get("results") or {}).get("interested") or 0
                 for t in tasks if OUTREACH.get(t["agent"]))
    expected = round(target_interested * min(n, mondays) / mondays, 1) if mondays else 0
    month = {"target": target_interested, "so_far": so_far, "expected_by_now": expected,
             "on_track": so_far >= ON_TRACK * expected}
    return {"week": n, "stages": stage, "first_behind": behind, "channels": channels, "campaigns": campaigns,
            "labels": labels,
            "objections": objections, "list_clean_dropped": cleaned, "texts": texts[:MAX_TEXTS], "month": month}


def manager_summary(add: list[dict], notes: list[str]) -> dict:
    """The new week's manager decisions (planner work orders): per channel (campaign plans: per 'C{k} channel') the
    winner kept on A and B's change."""
    channels = {}
    for wo in add:
        channel = OUTREACH.get(wo.get("agent"))
        if not channel:
            continue
        campaign = (wo.get("campaign") or {}).get("id")
        mine = channels.setdefault(f"{campaign} {channel}" if campaign else channel, {})
        if wo.get("variant") == "A" and wo.get("manager"):
            mine.update(winner=wo["manager"].get("winner"), why=wo["manager"].get("why"))
        if wo.get("variant") == "B" and wo.get("challenge"):
            mine["next_change"] = wo["challenge"]
    return {"channels": channels, "ladder": [x for x in notes if "next approach" in x or "shifted" in x]}


def numbers_in(text: str) -> set[str]:
    """Every number in a text, '12.0' = '12'."""
    return {n.rstrip("0").rstrip(".") if "." in n else n for n in re.findall(r"\d+(?:\.\d+)?", text or "")}


def prompt(data: dict) -> str:
    return ("You are the sales manager of an outbound team. Last week's numbers are below (DATA, JSON). "
            f"The first funnel stage behind its weekly target is: {data['first_behind']}. Explain the most likely "
            "cause using ONLY DATA (stage numbers, channel counts, reply / call labels and objections, the list "
            "clean's drops, the texts). Never use a number that is not written in DATA (no percentages you work out "
            "yourself, no estimates). Never suggest stopping or pausing a channel; changes are: message, timing, "
            "audience, offer, volume. For EACH campaign in DATA.campaigns (per channel and version A / B) write one "
            "note: how it did and the one change you propose (keep when it works). message / timing / volume the "
            "manager does itself; audience / offer are proposals a person approves.\n\nDATA:\n" + json.dumps(data, ensure_ascii=False, sort_keys=True))


def review(data: dict, ask) -> dict:
    """{text, cause, next_step, rejected}: one LLM call (ask = quickicp.ask_llm or a fake), invented numbers rejected."""
    stage = data["first_behind"]
    s = data["stages"]
    head = (f"W{data['week']} review: " + ", ".join(f"{k} {s[k]['got']}/{s[k]['target']}" for k in STAGES)
            + (f"; first behind: {stage}" if stage else "; every stage on target"))
    if not stage and not data.get("campaigns"):
        return {"text": head, "cause": None, "next_step": None, "rejected": None, "campaigns": []}
    text = ask(ReviewText, prompt(data), "Weekly review")
    notes = [c for c in text.campaigns if c.campaign in (data.get("campaigns") or {})]
    words = " ".join([text.cause, text.next_step] + [f"{c.explanation} {c.why}" for c in notes])
    invented = sorted(numbers_in(words) - numbers_in(json.dumps(data)))
    if invented:
        return {"text": head + f". (The explanation was rejected: numbers not in the data {invented}.)",
                "cause": None, "next_step": None, "rejected": invented, "campaigns": []}
    return {"text": f"{head}. Cause: {text.cause} Next: {text.next_step}", "cause": text.cause,
            "next_step": text.next_step, "rejected": None,
            "campaigns": [{**c.model_dump(), "needs_person": c.change in ASK_CHANGES} for c in notes]}


def selftest(expect) -> None:
    """Pure checks with a fake LLM (no network)."""
    wo = {"week_start": "2026-12-14"}
    tasks = [{"task_id": "W1-ACC", "agent": "QuickICP", "output_type": "accounts", "target_number": 30,
              "achieved_number": 30, "work_order": wo},
             {"task_id": "W1-CON", "agent": "QuickICP", "output_type": "contacts", "target_number": 60,
              "achieved_number": 60, "work_order": wo},
             {"task_id": "W1-EMAIL-A", "agent": "Email Agent", "output_type": "emails", "target_number": 30,
              "achieved_number": 30, "work_order": wo,
              "result": {"results": {"sent": 30, "opened": 9, "bounced": 4, "interested": 0},
                         "labels": {"k1": {"label": "not_interested", "objection": "price"}},
                         "list_clean": {"dropped": {"no_mx": 2}},
                         "leads": [{"channel": "email", "label": "not_interested", "text": "too costly for us"}]}},
             {"task_id": "W1-EMAIL-B", "agent": "Email Agent", "output_type": "emails", "target_number": 30,
              "achieved_number": 30, "work_order": wo, "result": {"results": {"sent": 25, "interested": 1}}},
             {"task_id": "T3", "agent": "Email Agent", "output_type": "emails", "target_number": 99, "work_order": {}}]
    data = numbers(tasks, 1, 8, 4)
    expect("review: the first stage behind is found by code (sent 55 of 60; the old T3 not counted)",
           data["first_behind"] == "sent" and data["stages"]["sent"] == {"target": 60, "got": 55}
           and data["stages"]["interested"] == {"target": 2.0, "got": 1})
    expect("review: labels, objections, list-clean drops and texts are in the data",
           data["labels"] == {"not_interested": 1} and data["objections"] == {"price": 1}
           and data["list_clean_dropped"] == {"no_mx": 2} and data["texts"][0]["text"] == "too costly for us"
           and data["channels"]["email"]["A"]["bounced"] == 4)
    calls = []

    def fake(cause):
        def ask(schema, text, name):
            calls.append(name)
            return schema(cause=cause, next_step="Try a new opening line on version B.")
        return ask
    ok = review(data, fake("4 bounced of 30 sent on version A, and 2 were dropped for no MX."))
    expect("review: one LLM call; a text with only the data's numbers is kept",
           calls == ["Weekly review"] and ok["cause"].startswith("4 bounced") and "first behind: sent" in ok["text"])
    bad = review(data, fake("Bounces were 13% of sends."))
    expect("review: a number not in the data (13) -> the explanation is rejected, the code's numbers kept",
           bad["rejected"] == ["13"] and bad["cause"] is None and "sent 55/60" in bad["text"])
    on = numbers([{**t, "achieved_number": t.get("target_number"),
                   "result": {"results": {"sent": t.get("target_number"), "interested": 3}}} for t in tasks], 1, 8, 4)
    calls.clear()
    expect("review: every stage on target -> no LLM call", review(on, fake("x"))["cause"] is None and not calls)
    expect("review: the month so far (every outreach task of the run) vs the interested expected by week 1 of 4",
           data["month"] == {"target": 8, "so_far": 1, "expected_by_now": 2.0, "on_track": False}
           and on["month"]["so_far"] == 9 and on["month"]["on_track"])
    summary = manager_summary([{"agent": "Email Agent", "variant": "A", "manager": {"winner": "B", "why": "B won"}},
                               {"agent": "Email Agent", "variant": "B", "challenge": "new angle"},
                               {"agent": "QuickICP", "variant": None}], ["email: 320 sent ... next approach: timing", "x"])
    expect("review: the manager's note = winner + next change per channel, the ladder notes",
           summary == {"channels": {"email": {"winner": "B", "why": "B won", "next_change": "new angle"}},
                       "ladder": ["email: 320 sent ... next approach: timing"]})
