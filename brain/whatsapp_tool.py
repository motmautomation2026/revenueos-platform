"""
whatsapp_tool.py
================

Client for the RevenueOS WhatsApp tool (WAMarketer) integration API. Same shape as quickhowl.py /
email_tool.py: env-driven host + key, a call_api helper, and build_request for a 'messages' task.

CONTENT MODEL: template + variables (not per-recipient AI rewriting). The Brain writes ONE short
message with {name} / {company} / {city} / {custom}; the WhatsApp tool fills them per recipient. The
approval step shows a few of those filled-in messages (the tool's /samples) before anything is sent.

ENV
---
    WHATSAPP_URL            https://host/api/v1/integrations/revenueos   (the integration base, no trailing /)
    WHATSAPP_KEY            the X-RevenueOS-Key shared secret
    WHATSAPP_TEST_NUMBERS   comma list; in TEST_MODE messages go ONLY to these (safety, like TEST_CALL_NUMBERS)

SAFETY
------
    Nothing is sent until a human approves (whatsapp_send decision) AND the campaign is started. In
    TEST_MODE the recipients are replaced by WHATSAPP_TEST_NUMBERS, so a real prospect is never messaged
    during testing. A missing WHATSAPP_TEST_NUMBERS in TEST_MODE stops the run (never falls back to real).
"""

import json
import os
import re
from datetime import datetime

import httpx
from pydantic import BaseModel, Field

from quickicp import ToolError, ask_llm, ask_llm_batch

MAX_RECIPIENTS = 500
VARIABLE_FIELDS = ("name", "company", "city", "custom")

# Per-recipient generation is one LLM call per contact (batched). WhatsApp volume is low (~50/day), so
# this stays small; the cap keeps a very large list from fanning out into a huge number of calls at once.
MAX_PERSONALIZED = 400


class WhatsAppMessage(BaseModel):
    message: str = Field(
        description=(
            "ONE short WhatsApp opening message for a cold prospect, max 55 words, warm and plain (not salesy). "
            "You MAY use the variables {name} and {company} (they are filled per recipient). Start with "
            "'Hi {name},'. End with ONE short question. No links, no emojis spam, no hype words."
        )
    )


class PersonalWhatsAppMessage(BaseModel):
    message: str = Field(
        description=(
            "ONE short WhatsApp opening message written FOR THIS SPECIFIC prospect, max 45 words, warm and "
            "human. Use their real first name and company by NAME (not variables). Reference something relevant "
            "to their company/role if given. Start with 'Hi <first name>,'. END WITH A CLEAR CALL-TO-ACTION: a "
            "short question proposing a concrete next step (a quick call or a short demo), e.g. 'Would a quick "
            "10-minute call this week work?' — NOT a vague 'how are you managing…' question. No links, no hype, "
            "no emoji spam."
        )
    )


def _base() -> str:
    url = (os.getenv("WHATSAPP_URL") or "").strip()
    if not url:
        raise ToolError("STOPPED: WHATSAPP_URL is not set in the Brain env.")
    return url.rstrip("/")


def _key() -> str:
    key = (os.getenv("WHATSAPP_KEY") or "").strip()
    if not key:
        raise ToolError("STOPPED: WHATSAPP_KEY is not set in the Brain env.")
    return key


def call_api(method: str, path: str, body: dict | None = None, params: dict | None = None, timeout: int = 60) -> dict:
    """One call to the WhatsApp tool. Network failure -> ToolError. HTTP >= 400 -> ToolError with the body."""
    try:
        res = httpx.request(method, _base() + path, json=body, params=params,
                            headers={"X-RevenueOS-Key": _key()}, timeout=timeout)
    except (httpx.TimeoutException, httpx.TransportError) as error:
        raise ToolError(f"WhatsApp tool did not answer ({error}).") from error
    try:
        reply = res.json()
    except ValueError:
        raise ToolError(f"WhatsApp tool returned non-JSON (HTTP {res.status_code}).")
    if res.status_code >= 400:
        raise ToolError(f"WhatsApp tool error (HTTP {res.status_code}): {reply.get('error') or reply}")
    return reply


def test_numbers() -> list[str]:
    return [n.strip() for n in (os.getenv("WHATSAPP_TEST_NUMBERS") or "").split(",") if n.strip()]


def campaign_reference(customer: str) -> str:
    slug = re.sub(r"[^A-Z0-9]+", "-", customer.upper()).strip("-")
    return f"MOTM-{slug}-WA-{datetime.now():%Y%m%d-%H%M%S}"


def write_message(understanding: dict, work_order: dict, ask=ask_llm) -> str:
    """One short template message (template + variables) written by the LLM from the plan. FREE call."""
    prompt = (
        "You are the Master Agent of MOTM Revenue OS. Write ONE short WhatsApp opening message for a cold "
        "prospect of this customer. It is a TEMPLATE: use {name} and {company}; the tool fills them per person.\n"
        "Rules:\n"
        "- Write for the PROSPECT. Never mention targeting, regions, MOTM, calling, or internal strategy.\n"
        "- Max 55 words. Start with 'Hi {name},'. End with ONE short question. No hype, no links.\n"
        "- Use only facts about the customer's product from the understanding. Never invent claims or numbers.\n\n"
        "Work order:\n" + json.dumps(work_order, ensure_ascii=False)
        + "\n\nCustomer understanding:\n" + json.dumps(understanding, ensure_ascii=False)
    )
    content = ask(WhatsAppMessage, prompt, "WhatsApp message")
    message = (content.message or "").strip()
    if not message:
        raise ToolError("WhatsApp message: the LLM returned nothing.")
    return message


def _personal_rules(understanding: dict, work_order: dict, website: str | None = None) -> str:
    cta = (
        "- END WITH A CLEAR CALL-TO-ACTION that proposes a concrete next step (a quick call or a short demo) AND "
        f"invites them to the website {website} for more, e.g. 'Would a quick 10-minute call this week work? For more, "
        f"see {website}.'. One CTA only. Do NOT end with a vague 'how are you currently managing...' question.\n"
        if website else
        "- END WITH A CLEAR CALL-TO-ACTION: a short question that proposes a concrete next step (a quick call or a "
        "short demo), e.g. 'Would a quick 10-minute call this week work?'. Do NOT end with a vague question.\n"
    )
    return (
        "You are the Master Agent of MOTM Revenue OS. Write ONE short, PERSONALIZED WhatsApp opening message "
        "for the specific prospect given below, for this customer's product.\n"
        "Rules:\n"
        "- Write for THAT prospect. Use their real first name and company by name (no {variables}).\n"
        "- Max 50 words. Start with 'Hi <first name>,'. No hype.\n"
        + cta
        + "- Use only facts about the customer's product from the understanding. Never invent claims or numbers.\n"
        "- If the prospect's role/company/city is given, make the opener feel relevant to them.\n\n"
        "Work order:\n" + json.dumps(work_order, ensure_ascii=False)
        + "\n\nCustomer understanding:\n" + json.dumps(understanding, ensure_ascii=False)
    )


def write_messages(understanding: dict, work_order: dict, recipients: list[dict], website: str | None = None,
                   ask=ask_llm_batch) -> list[str]:
    """A DISTINCT personalized message per recipient (one LLM call each, batched). FREE call.
    recipients carry {name, company, city, custom}; the phone is not sent to the LLM. website (from the
    checklist) is woven into each CTA when present."""
    base = _personal_rules(understanding, work_order, website)
    prompts = [
        base + "\n\nThis prospect:\n" + json.dumps(
            {"first_name": (r.get("name") or "").split()[0] if r.get("name") else "",
             "company": r.get("company") or "", "city": r.get("city") or "", "role": r.get("custom") or ""},
            ensure_ascii=False)
        for r in recipients
    ]
    results = ask(PersonalWhatsAppMessage, prompts, "WhatsApp messages", max_concurrency=5)
    messages = [(c.message or "").strip() for c in results]
    if any(not m for m in messages):
        raise ToolError("WhatsApp messages: the LLM returned an empty message for one or more recipients.")
    return messages


def to_recipient(person: dict) -> dict:
    """A Supabase person (+ joined company) -> the tool's recipient fields. Empty fields are dropped."""
    company = person.get("company") or {}
    full = (person.get("full_name") or "").strip()
    first = full.split()[0] if full else ""
    location = (person.get("location") or "").strip()
    recipient = {
        "phone": (person.get("phone_number") or "").strip(),
        "name": first or full,
        "company": company.get("company_name") or "",
        "city": location.split(",")[0].strip() if location else "",
        "custom": person.get("job_position") or "",
    }
    return {key: value for key, value in recipient.items() if value}


def build_request(customer: str, recipients: list[dict], messages: list[str], device=None) -> dict:
    """The /launch payload (auto_start false: a DRAFT the human approves before anything is sent).
    Each recipient carries its OWN personalized `message` (the tool sends that exact text). A generic
    template is still sent as a fallback the tool requires; the per-recipient message always wins.
    device: the connected device's id/name to send from; required when the account has more than one."""
    recipients = recipients[:MAX_RECIPIENTS]
    out = [{**recipient, "message": message} for recipient, message in zip(recipients, messages)]
    request = {
        "reference": campaign_reference(customer),
        "client_reference": customer,
        "auto_start": False,
        "message": {"template": "Hi {name}, could we connect briefly?"},   # fallback only; per-recipient wins
        "recipients": out,
        "schedule": {
            "timezone": "Asia/Kolkata",
            "weekdays": [1, 2, 3, 4, 5],
            "window_start_local": "09:30:00",
            "window_end_local": "17:30:00",
            "daily_limit": 30,   # ban-safety: at most 30 WhatsApp messages/day for this campaign
        },
    }
    if device is not None and str(device) != "":
        request["device"] = device
    return request
