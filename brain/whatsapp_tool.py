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
            "A STRUCTURED WhatsApp outreach message for this prospect, with emoji section headers, following the "
            "EXACT structure in the prompt (hook, greeting, About Us, Core Solutions, Why Choose Us, Industries). "
            "The contact block (address/phone/email/website) is added separately by code - do NOT include it."
        )
    )


class OwnProductWhatsAppMessage(BaseModel):
    message: str = Field(
        description=(
            "A WhatsApp message for this prospect, written as the product, ~90-110 words, following the EXACT 5-part "
            "structure in the prompt (hook, greeting, What we do, Why teams use <product> with exactly 3 ✔️ points, "
            "Built for). No links, no contact details, no sign-off, no closing question (code adds the sign-up question)."
        )
    )


def campaign_daily_limit() -> int:
    """Ban-safety: one campaign sends at most the config's per-campaign day, never above the owner's per-phone
    Sending limit (sending_limits.json + SENDING_LIMITS from run_for)."""
    from sending_limits import CONFIG, env_limits
    return min(CONFIG["whatsapp"]["per_campaign_day"], env_limits()["whatsapp_per_phone_day"])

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


def _contact_block(profile: dict | None) -> str:
    """The 📍 / 📞 / 📧 / 🌐 contact block from the checklist profile, built in code so the details are exact.
    A line is included only when that detail is present."""
    p = profile or {}
    lines = []
    if p.get("location"):
        lines.append(f"📍 {p['location']}")
    if p.get("phone"):
        lines.append(f"📞 {p['phone']}")
    if p.get("email"):
        lines.append(f"📧 {p['email']}")
    if p.get("website"):
        lines.append(f"🌐 {p['website']}")
    return "\n".join(lines)


def _structured_rules(understanding: dict, work_order: dict, profile: dict | None, feedback: str | None = None) -> str:
    company = (profile or {}).get("company_name") or understanding.get("customer_name") or "us"
    note = (f"\nIMPORTANT - the reviewer asked for these changes; apply ALL of them to every message:\n{feedback}\n"
            if feedback else "")
    return note + (
        "You are the Master Agent of MOTM Revenue OS. Write a STRUCTURED WhatsApp outreach message for the "
        "specific prospect below, promoting this customer's business.\n"
        "Use EXACTLY this structure, keeping the emoji section headers and blank lines between sections:\n\n"
        "🚨 <ONE engaging pain-point hook line, relevant to THIS prospect's industry/role>\n\n"
        f"Hi <first name>, Greetings from {company}\n\n"
        "🏭 About Us\n<1-2 lines on what the company does>\n\n"
        "⚙️ Our Core Solutions\n<the main products/services as short • bullet lines or a | separated list>\n\n"
        "💡 Why Choose Us?\n✔️ <benefit>\n✔️ <benefit>\n✔️ <benefit>\n\n"
        "🏭 Industries We Serve\n<relevant industries, | separated>\n\n"
        "Rules:\n"
        "- Personalize to THIS prospect THROUGHOUT, not just the hook: the 🚨 hook and the 'Hi <first name>' line, "
        "the About Us angle, WHICH Core Solutions you lead with (put the 2-3 most relevant to their industry/role "
        "first), and the Why Choose Us points - frame every section for their industry, role and city so it reads as "
        "written for them. In 'Industries We Serve', list their own industry first if it fits.\n"
        "- Use ONLY facts from the company profile and understanding below. You may CHOOSE which real products and "
        "benefits to emphasize for this prospect, but NEVER invent products, numbers or claims.\n"
        "- Do NOT write any address, phone, email or website - the contact block is appended automatically. Stop "
        "after the 'Industries We Serve' section.\n"
        "- Keep each section tight and scannable. No markdown bold (no **).\n\n"
        "Company profile (facts):\n" + json.dumps(profile or {}, ensure_ascii=False)
        + "\n\nWork order:\n" + json.dumps(work_order, ensure_ascii=False)
        + "\n\nCustomer understanding (product + segments):\n" + json.dumps(understanding, ensure_ascii=False)
    )


def _product_name(understanding: dict) -> str:
    return understanding.get("customer_name") or "our product"


CHECK = "✔️"


def _own_product_layout(body: str, product: str) -> tuple[str, list[str]]:
    """(the body with ✔ lines normalised to ✔️, the parts it misses). Parts: hook, greeting, What we do, 3 ✔️
    points, Built for (+ its line); an email / phone / link in the text counts as broken too."""
    lines = [line.strip() for line in body.splitlines()]
    lines = [CHECK + " " + line.lstrip("✔️ ").strip() if line.startswith("✔") else line for line in lines]
    text = "\n".join(lines).strip()
    filled = [line for line in lines if line]
    low = [line.lower() for line in filled]
    missing = []
    if not filled or filled[0].lower().startswith("hi ") or "?" not in filled[0]:
        missing.append("the hook question (first line)")
    if not any(line.startswith("hi ") and f"greetings from {product.lower()}" in line for line in low):
        missing.append(f"the 'Hi <first name>, greetings from {product}' line")
    if not any(re.fullmatch(r"\W*what we do\W*", line) for line in low):
        missing.append("the 'What we do' heading")
    if not any(f"why teams use {product.lower()}" in line for line in low):
        missing.append(f"the 'Why teams use {product}' heading")
    points = sum(line.startswith(CHECK) for line in filled)
    if points != 3:
        missing.append(f"exactly 3 ✔️ points (found {points})")
    built = [i for i, line in enumerate(low) if "built for" in line]
    if not built or built[-1] + 1 >= len(filled) or "|" not in filled[built[-1] + 1]:
        missing.append("the 'Built for' heading with its | separated industries")
    if re.search(r"[\w.+-]+@[\w-]+\.[\w.]+|https?://|www\.|\+?\d[\d \-]{8,}\d", text):
        missing.append("no email / phone / link (found one)")
    return text, missing


def _own_product_rules(understanding: dict, work_order: dict, feedback: str | None = None) -> str:
    """Our own product (work order signup_url): a fixed 5-part layout AS the product (understanding's customer_name,
    never the checklist's legal name) with every word of content from the understanding + the person; the link and
    the question are added by code. Nothing product-specific lives here: it must work for any own product."""
    product = _product_name(understanding)
    note = (f"\nIMPORTANT - the reviewer asked for these changes; apply ALL of them to every message:\n{feedback}\n"
            if feedback else "")
    return note + (
        f"Write ONE WhatsApp message from {product} to the specific prospect below, about {product}.\n"
        "Use EXACTLY this structure (5 parts, this order, a blank line between parts, ~90-110 words in all):\n\n"
        "<emoji> <ONE personalised question about the problem this product solves, for THIS prospect's city/industry>\n\n"
        f"Hi <first name>, greetings from {product}\n\n"
        "<emoji> What we do\n<ONE concrete line: what the product does>\n\n"
        f"<emoji> Why teams use {product}\n"
        "✔️ <a benefit tied to this prospect's role>\n"
        "✔️ <the key product benefit>\n"
        "✔️ <how to start: a free trial / free credits ONLY if the understanding says so, else how easy it is to start>\n\n"
        "<emoji> Built for\n<3-4 industries from the understanding, the most relevant to this prospect first, "
        "separated by | >\n\n"
        "Rules:\n"
        "- Every fact (what it does, benefits, offer, industries) comes ONLY from the understanding / work order "
        "below. Never invent claims, numbers, offers or industries.\n"
        "- Emojis: pick ONE emoji for the hook and ONE per heading that fits this product and the prospect's "
        "industry. Max 1 emoji per heading, none inside sentences. The 3 benefit lines always start with ✔️ "
        "(exactly 3).\n"
        "- Write for the PROSPECT. Never mention targeting, regions, MOTM, calling, or internal strategy. No hype, "
        "no markdown bold (no **).\n"
        "- No links, no address / phone / email / website, no sign-off, no 'About Us' or 'Core Solutions' headings "
        "and no closing question: code adds the sign-up question with the link. Stop after the Built for line.\n\n"
        "Work order:\n" + json.dumps(work_order, ensure_ascii=False)
        + "\n\nCustomer understanding:\n" + json.dumps(understanding, ensure_ascii=False)
    )


def write_messages(understanding: dict, work_order: dict, recipients: list[dict], profile: dict | None = None,
                   feedback: str | None = None, ask=ask_llm_batch) -> list[str]:
    """
    A structured WhatsApp message per recipient (one LLM call each, batched): the LLM writes a personalized
    hook + the company sections; the contact block (📍📞📧🌐, from the checklist profile) is appended in code
    so the details are always exact. FREE call. recipients carry {name, company, city, custom}. feedback, when
    set (the reviewer's 'Improve' note), is applied to every message.
    Own product (work order signup_url): a short message as the product, no contact block; code ends it with
    email_tool.SIGNUP_CTA (the sign-up question with the link), as the own-product emails.
    """
    link = (work_order.get("signup_url") or "").strip()
    base = (_own_product_rules(understanding, work_order, feedback) if link
            else _structured_rules(understanding, work_order, profile, feedback))
    prompts = [
        base + "\n\nThis prospect:\n" + json.dumps(
            {"first_name": (r.get("name") or "").split()[0] if r.get("name") else "",
             "company": r.get("company") or "", "city": r.get("city") or "", "role": r.get("custom") or "",
             **({"industry": r.get("industry") or ""} if link else {})},
            ensure_ascii=False)
        for r in recipients
    ]
    schema = OwnProductWhatsAppMessage if link else PersonalWhatsAppMessage
    results = ask(schema, prompts, "WhatsApp messages", max_concurrency=5)
    if link:
        from email_tool import SIGNUP_CTA
        ending = SIGNUP_CTA.format(link=link)
        product = _product_name(understanding)

        def own_body(content):    # the link once, from code: a line the LLM still wrote with a link goes
            body = "\n".join(line for line in (content.message or "").splitlines()
                             if "http" not in line and link not in line)
            return _own_product_layout(body, product)
        bodies = [own_body(content) for content in results]
        bad = [i for i, (_, missing) in enumerate(bodies) if missing]
        if bad:    # one retry for the broken ones, telling the LLM what it missed; still broken = never sent
            again = ask(schema, [prompts[i] + "\n\nYour last message for this prospect was rejected: it was missing "
                                 + "; ".join(bodies[i][1]) + ". Follow the 5-part structure exactly." for i in bad],
                        "WhatsApp messages (retry)", max_concurrency=5)
            for i, content in zip(bad, again):
                bodies[i] = own_body(content)
            still = [(i, missing) for i, (_, missing) in enumerate(bodies) if missing]
            if still:
                i, missing = still[0]
                raise ToolError(f"WhatsApp messages: {len(still)} message(s) still miss the own-product layout after "
                                f"a retry (recipient {i + 1}: {'; '.join(missing)}). Nothing was sent.")
        results = [body for body, _ in bodies]
    else:
        ending = _contact_block(profile)
    messages = []
    for content in results:
        body = content if link else (content.message or "").strip()
        if not body:
            raise ToolError("WhatsApp messages: the LLM returned an empty message for one or more recipients.")
        messages.append(body + ("\n\n" + ending if ending else ""))
    return messages


def to_recipient(person: dict) -> dict:
    """A Supabase person (+ joined company) -> the tool's recipient fields. Empty fields are dropped."""
    from supabase_store import indian_mobile
    company = person.get("company") or {}
    full = (person.get("full_name") or "").strip()
    first = full.split()[0] if full else ""
    location = (person.get("location") or "").strip()
    recipient = {
        "phone": indian_mobile(person.get("phone_number")) or "",    # one +91 mobile; none = dropped below
        "name": first or full,
        "company": company.get("company_name") or "",
        "city": location.split(",")[0].strip() if location else "",
        "custom": person.get("job_position") or "",
        "industry": company.get("industry") or "",    # prompt only: build_request drops it
    }
    return {key: value for key, value in recipient.items() if value}


def build_request(customer: str, recipients: list[dict], messages: list[str], device=None) -> dict:
    """The /launch payload (auto_start false: a DRAFT the human approves before anything is sent).
    Each recipient carries its OWN personalized `message` (the tool sends that exact text). A generic
    template is still sent as a fallback the tool requires; the per-recipient message always wins.
    device: the connected device's id/name to send from; required when the account has more than one."""
    recipients = recipients[:MAX_RECIPIENTS]
    out = [{**{k: v for k, v in recipient.items() if k != "industry"}, "message": message}
           for recipient, message in zip(recipients, messages)]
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
            "daily_limit": campaign_daily_limit(),
        },
    }
    if device is not None and str(device) != "":
        request["device"] = device
    return request
