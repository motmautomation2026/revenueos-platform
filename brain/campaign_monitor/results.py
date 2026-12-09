"""
campaign_monitor/results.py  -  the REAL results of one campaign, kept on its task (part of every check).

    numbers  the CRM's counts for the campaign (view brain_results_campaign, 027): sent, delivered, opened, replied,
             bounced, opted_out, answered, interested, meetings, deals, won. Saved on the task's result:
             results_by_campaign[<reference>] + results (the sum over the task's campaigns: a relaunch adds up)
             + tracking (true while any campaign of the task is still tracked) + labels + leads (the notable ones).
             The CRM cannot be read -> nothing is changed, the note says so, the next check tries again.
    labels   each reply gets ONE label (config.LABELS) + an objection (config.OBJECTIONS). By code: an opt-out is
             'unsubscribe', a call by its outcome; the rest by the LLM, LABEL_BATCH replies per call, each reply
             only once (keyed by its time). A reply labelled 'interested' counts as interested.
    guards   bounce rate, opt-out rate, calls failing, WhatsApp paused for failures / offline, no result after
             NO_RESULT_DAYS -> ONE open campaign_health decision per campaign and guard (keep | stop). Guards never
             stop a campaign themselves. One open per task at a time (the next check raises the next one).
    stop     a person answered 'stop' -> ONCE (ledger step 'guard_stop:<reference>') Quickhowl pause / WhatsApp
             cancel; email has no stop the brain may call (the result says to pause it in the email tool).
    ended    tracked for config.TRACK_DAYS after the launch; calls and WhatsApp also need the tool to say finished.
"""

import datetime

from pydantic import BaseModel, Field

from campaign_monitor import config
from campaign_monitor.expect import to_ist

COUNTS = ("sent", "delivered", "opened", "replied", "bounced", "opted_out", "answered", "interested",
          "meetings", "deals", "won")
CALL_LABELS = {"interested": "interested", "not_interested": "not_interested", "callback_requested": "not_now",
               "wrong_number": "wrong_person", "do_not_call": "unsubscribe"}


class ReplyLabel(BaseModel):
    index: int = Field(description="The reply's index exactly as given")
    label: str = Field(description="Exactly one label from the allowed list")
    objection: str = Field(default="none", description="Exactly one objection from the allowed list, or none")


class ReplyLabels(BaseModel):
    labels: list[ReplyLabel]


def age_days(campaign: dict, now) -> float:
    return (to_ist(now) - to_ist(campaign["launched_at"])).total_seconds() / 86400


def lead_key(campaign: dict, lead: dict) -> str:
    return f"{campaign['crm_channel']}:{campaign['crm_ref']}:{lead['contact_id']}:{lead.get('replied_at') or ''}"


def label_leads(campaign: dict, leads: list[dict], known: dict, tools) -> tuple[dict, int]:
    """New labels {lead_key: {label, objection}} for leads not labelled before; returns (labels, LLM calls)."""
    new, ask = {}, []
    for lead in leads:
        key = lead_key(campaign, lead)
        if key in known:
            continue
        if lead.get("opted_out"):
            new[key] = {"label": "unsubscribe", "objection": "none"}
        elif lead.get("call_outcome") in CALL_LABELS:
            new[key] = {"label": CALL_LABELS[lead["call_outcome"]], "objection": "none"}
        elif lead.get("replied") and (lead.get("reply_text") or "").strip():
            ask.append((key, lead["reply_text"][:1500]))
    calls = 0
    for start in range(0, len(ask), config.LABEL_BATCH):
        batch = ask[start:start + config.LABEL_BATCH]
        prompt = ("Label each reply to a B2B sales message. For EACH pick exactly ONE label from: "
                  + ", ".join(config.LABELS) + "; and ONE objection from: " + ", ".join(config.OBJECTIONS)
                  + " (none when there is no objection).\n\n"
                  + "\n".join(f"[{i}] {text}" for i, (_, text) in enumerate(batch)))
        answer = tools.label(prompt)
        calls += 1
        got = {item.index: item for item in answer.labels}
        for i, (key, _) in enumerate(batch):
            item = got.get(i)
            new[key] = {"label": item.label if item and item.label in config.LABELS else "not_now",
                        "objection": item.objection if item and item.objection in config.OBJECTIONS else "none"}
    return new, calls


def numbers(counts: dict | None, leads: list[dict], campaign: dict, labels: dict) -> dict:
    out = {k: int((counts or {}).get(k) or 0) for k in COUNTS}
    out["interested"] += sum(1 for lead in leads if not lead.get("interested")
                             and (labels.get(lead_key(campaign, lead)) or {}).get("label") == "interested")
    return out


def guards(campaign: dict, n: dict, status: dict | None, now) -> list[tuple[str, str]]:
    """[(guard, why)]: code only."""
    found, sent, kind = [], n["sent"], campaign["kind"]
    if kind == "email" and sent >= config.MIN_SENT and n["bounced"] / sent > config.BOUNCE_MAX:
        found.append(("bounce", f"{n['bounced']} of {sent} emails bounced ({100 * n['bounced'] / sent:.0f}%, "
                                f"limit {100 * config.BOUNCE_MAX:.0f}%)"))
    if sent >= config.MIN_SENT and n["opted_out"] / sent > config.OPT_OUT_MAX:
        found.append(("opt_out", f"{n['opted_out']} of {sent} opted out ({100 * n['opted_out'] / sent:.0f}%, "
                                 f"limit {100 * config.OPT_OUT_MAX:.0f}%)"))
    if kind == "calls":
        state = str((status or {}).get("status") or "").lower()
        if state in ("failed", "draft"):
            found.append(("calls_failing", f"the calls campaign is '{state}'"))
        elif sent >= config.CALLS_MIN_FOR_FAILING and not n["answered"]:
            found.append(("calls_failing", f"{sent} calls made and none answered"))
    if kind == "whatsapp" and (status or {}).get("pause_reason") in config.WHATSAPP_BAD_PAUSES:
        found.append(("whatsapp_paused", f"the WhatsApp tool paused the campaign: {status['pause_reason']}"))
    if (age_days(campaign, now) >= config.NO_RESULT_DAYS and sent >= config.MIN_SENT
            and not (n["replied"] or n["answered"] or n["interested"] or n["deals"])):
        found.append(("no_results", f"{sent} sent {config.NO_RESULT_DAYS}+ days ago and no reply, answer, "
                                    "interest or deal yet"))
    return found


def raise_health(campaign: dict, found: list, n: dict, writes) -> list[int]:
    """ONE open campaign_health per campaign and guard; one open per task at a time. Returns the new ids."""
    run, task = campaign["run"], campaign["task"]
    mine = [d for d in writes.get_decisions(run["id"]) if d.get("kind") == config.HEALTH_KIND]
    asked = {(d.get("question") or {}).get("guard") for d in mine
             if (d.get("question") or {}).get("campaign") == campaign["reference"]}
    if any(d.get("status") == "open" and d.get("task_row_id") == task["id"] for d in mine):
        return []
    for guard, why in found:
        if guard not in asked:
            return [writes.open_decision(run["id"], config.HEALTH_KIND, {
                "text": f"{task['task_id']} {campaign['kind']} campaign {campaign['reference']}: {why}. "
                        + ("keep = let it run | stop = pause it in the email tool: Campaigns → "
                           f"{campaign['reference']} → Review tab → Pause." if campaign["kind"] == "email"
                           else "keep = let it run | stop = stop the campaign."),
                "campaign": campaign["reference"], "kind": campaign["kind"], "task_id": task["task_id"],
                "guard": guard, "numbers": n}, task["id"])["id"]]
    return []


def stop_if_asked(campaign: dict, tools, writes) -> str | None:
    """A person answered 'stop' on this campaign's health decision -> stop it ONCE. Returns what happened."""
    answers = [d for d in writes.get_decisions(campaign["run"]["id"]) if d.get("kind") == config.HEALTH_KIND
               and d.get("status") == "answered" and (d.get("question") or {}).get("campaign") == campaign["reference"]]
    if not answers or answers[-1].get("answer") != "stop":
        return None
    tool = {"calls": "quickhowl", "email": "email_tool", "whatsapp": "whatsapp"}[campaign["kind"]]
    row, new = writes.start_step(campaign["task"]["id"], "guard_stop", f"guard_stop:{campaign['reference']}", tool,
                                 False, {"reference": campaign["reference"], "decision_id": answers[-1]["id"]})
    if not new:
        return None
    try:
        reply = tools.stop(campaign)
    except Exception as error:
        writes.finish_step(row["id"], "failed", error=f"{type(error).__name__}: {error}"[:500])
        return f"stop failed ({type(error).__name__}): stop it in the tool"
    writes.finish_step(row["id"], "done", response=reply)
    return reply.get("note") or f"stopped (decision #{answers[-1]['id']})"


def notable(campaign: dict, lead: dict, labels: dict) -> dict | None:
    if not (lead.get("reply_text") or lead.get("answered") or lead.get("interested") or lead.get("deal")):
        return None
    label = labels.get(lead_key(campaign, lead)) or {}
    return {"campaign": campaign["reference"], "channel": campaign["crm_channel"], "contact_id": lead["contact_id"],
            "person_id": lead.get("quickicp_person_id"), "outcome": lead.get("call_outcome"),
            "interested": bool(lead.get("interested")) or label.get("label") == "interested",
            "meeting": bool(lead.get("meeting")), "deal": bool(lead.get("deal")), "label": label.get("label"),
            "objection": label.get("objection"), "text": (lead.get("reply_text") or "")[:300]}


def save(campaign: dict, n: dict, leads: list[dict], labels: dict, ended: bool, now, writes) -> dict:
    """Merge this campaign's numbers into its task's result (read fresh: other campaigns of the task add up)."""
    task = next(t for t in writes.get_tasks(campaign["run"]["id"]) if t["id"] == campaign["task"]["id"])
    result = dict(task.get("result") or {})
    by = dict(result.get("results_by_campaign") or {})
    by[campaign["reference"]] = {**n, "checked_at": now.isoformat(), "ended": ended}
    kept = [x for x in result.get("leads") or [] if x.get("campaign") != campaign["reference"]]
    result.update(results_by_campaign=by, results={k: sum(c.get(k, 0) for c in by.values()) for k in COUNTS},
                  tracking=not all(c.get("ended") for c in by.values()), labels={**(result.get("labels") or {}), **labels},
                  leads=kept + [x for x in (notable(campaign, lead, {**(result.get("labels") or {}), **labels})
                                            for lead in leads) if x],
                  results_checked_at=now.isoformat())
    writes.update_task(task["id"], result=result)
    return result


def track(campaign: dict, verdict: dict, tools, writes, now) -> dict:
    """Numbers + labels + guards + stop for one campaign. Returns what the check adds to its output."""
    status = verdict.get("status")
    if campaign["run"].get("test_mode") or not campaign.get("crm_ref"):
        # The CRM never copies test runs (027); no CRM reference = nothing to match. Zeros here would raise
        # false guards, so: no numbers, no guards, tracking by the tool as before.
        return {"results": None, "ended": bool(verdict.get("finished")) or (campaign["kind"] != "calls" and age_days(
                    campaign, now) >= config.TRACK_DAYS[campaign["kind"]]),
                "results_note": "test run: the CRM keeps no results" if campaign["run"].get("test_mode")
                else "no CRM reference for this campaign: no results"}
    try:
        counts, leads = tools.crm_results(campaign)
    except Exception as error:                                    # CRM down = wait, never a failed check
        return {"results": None, "ended": False,
                "results_note": f"CRM results not readable now ({type(error).__name__}): waiting"}
    known = (campaign["task"].get("result") or {}).get("labels") or {}
    labels, llm_calls = label_leads(campaign, leads, known, tools)
    n = numbers(counts, leads, campaign, {**known, **labels})
    tool_done = (verdict.get("finished") if campaign["kind"] == "calls" else
                 str((status or {}).get("status") or "").lower() in ("completed", "cancelled")
                 if campaign["kind"] == "whatsapp" else True)
    gone = bool(verdict.get("gone"))                                # the tool answered 404: nothing left to watch
    ended = gone or (bool(tool_done) and age_days(campaign, now) >= config.TRACK_DAYS[campaign["kind"]])
    # The worker writes the same run's rows: hold its run lock (never wait for it) only while writing.
    run_id, holder = campaign["run"]["id"], config.LOCK_HOLDER
    if not writes.lock(run_id, holder):
        return {"results": None, "ended": False, "llm_calls": llm_calls,
                "results_note": "run busy (a step is running): results saved on the next check"}
    try:
        health = [] if gone else raise_health(campaign, guards(campaign, n, status, now), n, writes)
        save(campaign, n, leads, labels, ended, now, writes)
    finally:
        writes.unlock(run_id, holder)
    stopped = None if gone else stop_if_asked(campaign, tools, writes)   # ledger rows only, outside the lock
    return {"results": n, "ended": ended, "health": health, "labelled": len(labels), "llm_calls": llm_calls,
            **({"stopped": stopped} if stopped else {})}
