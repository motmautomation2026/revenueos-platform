"""
weekly/manager.py  -  the manager's code rules for the Monday batch (pure: planner.py calls it with what it read,
orch/week.py writes what comes back). No LLM, no writes, never stops or suggests stopping a channel.

    winner    per channel, last week's A vs B (task result numbers from campaign_monitor): by interested only if
              A + B have >= MIN_INTERESTED interested together, else by replies (email / WhatsApp) or answered calls;
              a tie (or no numbers yet) keeps the current winner, A. W{n}-A gets the winner's content (content_from
              = its task row; the runner copies the saved content, so its approval can be reused); W{n}-B is a new
              challenger.
    ladder    per channel (campaign plans: per campaign + channel), stored in the W tasks' work order ('manager'): after NO_SIGNAL_SENDS sends with 0
              interested AND 0 warm since the last change (or clearly weak: WEAK_SENDS with at most WEAK_SIGNALS),
              the next rung: message -> timing (automatic; email only, no timing knob elsewhere) -> audience -> offer
              (a person decides: manager_change) -> shift some volume (automatic; the channel keeps at least
              rates.MIN_WEEK a week). A signal resets the count; the last rung stays.
    forecast  interested so far + every channel's rate x its planned sends for the rest of the month. Below
              WARNING x target: first raise volume inside the caps (catch-up without the +30% limit, within
              capacity and the budget), then ask a person (manager_change: budget, audience, offer, capacity, extend,
              lower_target, keep). Never a stop-channel option.
"""

import math

from weekly import rates as rate_mod

LADDER = ("message", "timing", "audience", "offer", "shift")
ASK = {"audience", "offer"}                       # rungs a person decides (manager_change)
TIMING_CHANNELS = {"email"}                       # only the email tool takes a send window from the brain
NO_SIGNAL_SENDS = 300
WEAK_SENDS, WEAK_SIGNALS = 600, 1                 # shortcut: "clearly weak" guessed; tune once there are real months
MIN_INTERESTED = 5
SHIFT_SHARE = 0.5                                 # shortcut: the shift rung keeps half the volume (>= MIN_WEEK)
WARNING = 0.8
OPTIONS = ("budget", "audience", "offer", "capacity", "extend", "lower_target", "keep")
NUMBER_ANSWERS = ("budget", "lower_target")      # the number comes from its own field (question.answer_number)
MAX_BUDGET_FACTOR = 5                            # a bigger budget is refused: the person is asked again
WARM_LABELS = {"not_now"}
CHALLENGE = {
    None: "Version B is the challenger: same offer and facts, a clearly different opening line and angle from "
          "version A.",
    "message": "Version B tests a NEW MESSAGE: a different value angle, opening and call to action from version A "
               "(nothing in the last weeks got interest).",
    "timing": "Version B tests a different TIME of day (afternoon sending); keep version A's message.",
    "shift": "Version B is the challenger: same offer and facts, a clearly different opening line and angle.",
}
TIMING_B = "afternoon"
MANAGER_KEYS = ("content_from", "manager", "challenge", "approach", "timing", "audience")   # set each week, never copied


def numbers(task: dict | None) -> dict:
    """One outreach task's sent / replied / answered / interested / warm (campaign_monitor's result)."""
    result = (task or {}).get("result") or {}
    n = result.get("results") or {}
    labels = [v.get("label") for v in (result.get("labels") or {}).values() if isinstance(v, dict)]
    return {"sent": n.get("sent") or 0, "replied": n.get("replied") or 0, "answered": n.get("answered") or 0,
            "interested": n.get("interested") or 0, "warm": sum(1 for x in labels if x in WARM_LABELS)}


def pick(channel: str, a: dict, b: dict) -> tuple[str, str]:
    """('A' | 'B', why). A is the current winner: a tie or no numbers keeps it."""
    if not (a["sent"] and b["sent"]):
        return "A", "no numbers for both versions yet: A kept"
    by = "interested" if a["interested"] + b["interested"] >= MIN_INTERESTED else (
        "answered" if channel == "call" else "replied")
    if b[by] > a[by]:
        return "B", f"B won on {by} ({b[by]} vs {a[by]})"
    return "A", f"A kept on {by} ({a[by]} vs {b[by]}{', a tie' if a[by] == b[by] else ''})"


def answered_change(decisions: list[dict], channel: str, step: str, campaign: str | None = None) -> dict | None:
    """The latest answered manager_change for this (campaign's) channel's rung (not 'keep')."""
    found = [d for d in decisions if d["kind"] == "manager_change" and d["status"] == "answered"
             and (d.get("question") or {}).get("channel") == channel and (d.get("question") or {}).get("step") == step
             and (d.get("question") or {}).get("campaign") == campaign and d.get("answer") != "keep"]
    return found[-1] if found else None


def channel_week(channel: str, last: dict, decisions: list[dict], alone: bool = False,
                 campaign: str | None = None) -> dict:
    """
    last: {'A': task, 'B': task} of last week (either may be missing). -> what W{n} does on this channel:
    {winner, why, content_from, state, challenge, timing, share, ask, notes}.
    alone: the customer chose only this channel, so the shift rung (volume to the others) is skipped.
    campaign: a campaign plan's campaign (C{k}): its own ladder (state on its W tasks) and its own answered changes.
    """
    a, b = last.get("A"), last.get("B")
    state = dict(((a or b or {}).get("work_order") or {}).get("manager", {}).get("state")
                 or {"step": -1, "sent": 0, "signal": 0})
    na, nb = numbers(a), numbers(b)
    winner, why = pick(channel, na, nb) if a and b else ("A" if a else "B" if b else None, "one version only")
    out = {"winner": winner, "why": why, "content_from": (last.get(winner) or {}).get("id"), "notes": [],
           "ask": None, "timing": None, "share": 1.0}
    won = (last.get(winner) or {}).get("work_order") or {}
    out["approach"] = won.get("challenge") if winner == "B" else won.get("approach")   # the winning angle, kept on A
    sent, signal = na["sent"] + nb["sent"], na["interested"] + na["warm"] + nb["interested"] + nb["warm"]
    state["sent"], state["signal"] = state["sent"] + sent, state["signal"] + signal
    weak = (state["sent"] >= NO_SIGNAL_SENDS and state["signal"] == 0) or (
        state["sent"] >= WEAK_SENDS and state["signal"] <= WEAK_SIGNALS)
    if weak and alone and state["step"] < len(LADDER) - 1 and LADDER[state["step"] + 1] == "shift":
        out["notes"].append(f"{channel}: shift volume skipped (the only channel chosen); the offer rung stays")
        state["sent"] = state["signal"] = 0
    elif weak and state["step"] < len(LADDER) - 1:
        state["step"] += 1
        if LADDER[state["step"]] == "timing" and channel not in TIMING_CHANNELS:
            out["notes"].append(f"{channel}: timing skipped (the tool takes no send window from the brain)")
            state["step"] += 1
        out["notes"].append(f"{channel}: {state['sent']} sent, {state['signal']} interested or warm since the last "
                            f"change -> next approach: {LADDER[state['step']]}")
        state["sent"] = state["signal"] = 0
        if LADDER[state["step"]] in ASK:
            out["ask"] = LADDER[state["step"]]
    elif state["sent"] >= WEAK_SENDS:                    # it works: a fresh window for the next judgement
        state["sent"] = state["signal"] = 0
    step = LADDER[state["step"]] if state["step"] >= 0 else None
    out["challenge"] = CHALLENGE.get(step)
    if step in ASK:
        answer = answered_change(decisions, channel, step, campaign)
        out["challenge"] = (f"Version B tests a NEW {step.upper()} chosen by the manager (decision #{answer['id']}): "
                            f"{answer['reason']}") if answer else CHALLENGE[None]
    if step == "timing":
        out["timing"] = TIMING_B
    if step == "shift" and not alone:
        out["share"] = SHIFT_SHARE
    out["state"] = state
    return out


def shifted(size: int, share: float) -> int:
    """The shift rung: part of the volume, never below rates.MIN_WEEK (or the size itself when smaller)."""
    return size if share >= 1 else max(min(size, rate_mod.MIN_WEEK), math.ceil(size * share))


def forecast(so_far: int, sizes: dict, base: dict, weeks_left: int, channel_rates: dict) -> float:
    """Interested by the month's end: so far + rate x (this week's size + the base size every later week)."""
    return so_far + sum(channel_rates[ch]["rate"] * (sizes[ch] + base.get(ch, 0) * max(0, weeks_left - 1))
                        for ch in sizes)


def interested_so_far(tasks: list[dict], outreach: dict) -> int:
    return sum(numbers(t)["interested"] for t in tasks if (t["agent"], t["output_type"]) in outreach)


def forecast_question(target: int, so_far: int, before: float, after: float, monday, budget: int = 0) -> dict:
    return {"text": f"Early warning: the month's forecast is {after:.1f} interested of the target {target} "
                    f"(below {WARNING:.0%}) even after raising this week's volume inside the caps (from {before:.1f}). "
                    f"{so_far} interested so far. Choose one: budget = a bigger lead budget (the new number, now "
                    f"{budget}), lower_target = a lower target (the new number); with a note: audience = try a "
                    "different audience (who), offer = try a different offer (what), capacity = more mailboxes / "
                    "phones / calling hours, extend = carry on next month; keep = change nothing.",
            "reason": "forecast", "week": monday.isoformat(), "target": target, "lead_budget": budget, "so_far": so_far,
            "forecast_before": round(before, 2), "forecast": round(after, 2), "allowed_answers": list(OPTIONS)}


def ladder_question(channel: str, step: str, monday, task_id: str, campaign: str | None = None) -> dict:
    what = "audience (who to contact instead)" if step == "audience" else "offer (what to propose instead)"
    return {"text": f"{campaign + ' ' if campaign else ''}{channel}: about {NO_SIGNAL_SENDS} sends with no interested or warm reply after the message "
                    f"{'and timing ' if channel in TIMING_CHANNELS else ''}changes. Version B should next try a "
                    f"different {what}. {step} = write it in the note (it goes to version B from next week), "
                    "keep = change nothing. The channel keeps running either way.",
            "reason": "ladder", "channel": channel, "step": step, "week": monday.isoformat(), "task": task_id,
            **({"campaign": campaign} if campaign else {}), "allowed_answers": [step, "keep"]}


def number_problem(question: dict, answer: str, number) -> str | None:
    """budget / lower_target need a whole number > 0 in its own field; a budget over 5x the current one is refused."""
    if answer not in NUMBER_ANSWERS:
        return None
    if isinstance(number, bool) or not isinstance(number, int) or number <= 0:
        return f"'{answer}' needs a whole number above 0 (the new {'lead budget' if answer == 'budget' else 'target'})."
    current = (question or {}).get("lead_budget") or 0
    if answer == "budget" and current and number > MAX_BUDGET_FACTOR * current:
        return (f"a lead budget of {number} is more than {MAX_BUDGET_FACTOR}x the current {current}; "
                f"answer again with at most {MAX_BUDGET_FACTOR * current}.")
    return None


def target_updates(decisions: list[dict], targets: dict) -> tuple[dict, list[str]]:
    """Answered forecast manager_changes not applied yet: budget / lower_target set the number from the note."""
    done, out, notes = set(targets.get("applied") or []), dict(targets), []
    for d in decisions:
        q = d.get("question") or {}
        if d["kind"] != "manager_change" or d["status"] != "answered" or q.get("reason") != "forecast" or d["id"] in done:
            continue
        number = q.get("answer_number")                  # its own field, never parsed from the note
        problem = number_problem(q, d["answer"], number)
        if problem:
            notes.append(f"manager_change #{d['id']}: nothing changed: {problem}")
        elif d["answer"] == "budget":
            out["lead_budget"] = number
            notes.append(f"manager_change #{d['id']}: lead budget -> {number}")
        elif d["answer"] == "lower_target":
            out["target_interested"] = number
            notes.append(f"manager_change #{d['id']}: target -> {number} interested")
        out["applied"] = sorted(done | {d["id"]})
        done.add(d["id"])
    return out, notes


def audience_offer(decisions: list[dict]) -> dict:
    """The latest answered forecast 'audience' / 'offer' notes: {'audience': text, 'offer': text}."""
    out = {}
    for d in decisions:
        q = d.get("question") or {}
        if d["kind"] == "manager_change" and d["status"] == "answered" and q.get("reason") == "forecast" \
                and d["answer"] in ("audience", "offer") and (d.get("reason") or "").strip():
            out[d["answer"]] = f"{d['reason'].strip()} (manager_change #{d['id']})"
    return out
