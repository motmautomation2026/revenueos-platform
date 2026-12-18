"""
email_tool.py
=============

Hyper-personalized email campaigns in the RevenueOS email tool.
The tool's AI rewrites our reference emails for every recipient; we supply the objective,
reference emails and rich recipient details.

HOW IT IS USED
--------------
    Campaigns are built, launched (stored as DRAFT, samples) and approved ONLY by the orchestrator's email
    runner (runner_email.py): every launch saved in the ledger first, sending only after the email_approve
    decision. This file is its library (content rules, recipients, request, API calls). The old CLI
    commands preview / launch / approve (they skipped the ledger and the approval) are in
    archive/legacy/email_tool_cli.py.

    A human always approves. Each email is personalized about an hour before it is sent,
    only inside the schedule.

MANUAL TOOL (the campaign comes from the LEDGER of one task, never from a data/ file)
-----------
    python email_tool.py samples --run 2026-10-r5 T5    READ-ONLY: the sample emails of that task's campaign
                                                        (campaign_id + workspace_id from its 'launch' step)

WHERE EACH PART COMES FROM
--------------------------
    objective, emails, campaign   LLM, from the run's understanding + THIS task's work order, facts only
    recipients                    the contacts task's people (Supabase), with company joined. Only rows of
                                  THIS customer (CUSTOMER_KEY); a person linked to another customer's
                                  company stops the run.
    client_reference, user        .env (later: the customer's record in the platform)
    campaign_id, workspace_id     the ledger (the email task's 'launch' step)

TEST MODE
---------
    The tool keeps old saved details for addresses it already knows, so known test addresses would
    get the plain reference email. Test mode therefore gives each test recipient a REAL prospect's
    details but a NEW '+' address of a team inbox (e.g. ramvish023+hp1a@gmail.com).
    Personalization is real; no prospect is emailed.

REFERENCE EMAIL RULES (code, known issue 4)
-------------------------------------------
    - never_say = our fixed phrases ('guaranteed', 'cheapest', '100%', 'last chance') FIRST, then the
      LLM's own (max 10 in total, so ours are never cut). The first prompt names the fixed list and says
      the LLM's own phrases may not appear in its own emails. None may appear in any subject, preheader
      or body, matched as WHOLE phrases in any case (strict: 'free' also hits 'feel free' and
      'hassle-free', not 'freedom'). A hit is printed with email, field and the text around it:
      one LLM rewrite (shown those pieces), then STOPPED with the same lines.
    - The LLM's own list is for hype/claims only: ordinary words (ORDINARY_WORDS: free, help, easy, quick,
      simple) it adds are DROPPED by code (printed), so 'feel free' no longer forces a rewrite. Longer LLM
      phrases ('risk-free', 'free trial') and our fixed phrases stay strict.
    - Cold emails: never imply an earlier conversation, meeting, call or reply (COLD_EMAIL_RULE, prompt).
    - The LLM writes no sign-off. Code adds '<p>Regards,<br>Team <CUSTOMER_DISPLAY_NAME></p>' (an own product:
      the Credentials sender name, EMAIL_SENDER_NAME; a key-like 'quickicp' is never shown, see display_name) and
      replaces every long customer name with the display name (CUSTOMER_DISPLAY_NAME is required):
      CUSTOMER_LONG_NAMES (.env, comma-separated) + the understanding's customer_name, longest first,
      so 'Anvixa AI Product' and 'Anvixa AI' both become 'Anvixa' (never 'Anvixa Product').

TOOL RULES (from the developer)
-------------------------------
    - Always send client_reference for an existing account; a new 'reference' per campaign.
    - 'user' must stay exactly the same for a client_reference (409 otherwise).
    - Max 500 recipients, 10 emails, 10 must_mention and 10 never_say phrases.
    - start_status 'pending' = audience not ready: the SAME request is sent again.
    - No unsubscribe footer is added by the tool yet: fix before emailing real prospects.

REQUIRED IN .env
----------------
    EMAIL_TOOL_URL, EMAIL_TOOL_KEY, EMAIL_TOOL_USER_EMAIL, CLIENT_REFERENCE
    TEST_WORKSPACE_NAME, TEST_RECIPIENTS        test mode
    SUPABASE_URL, SUPABASE_KEY
    CUSTOMER_KEY                  fixed customer key, e.g. anvixa-ai-product (which Supabase rows are ours)
    CUSTOMER_DISPLAY_NAME         the name prospects see, e.g. Anvixa
OPTIONAL IN .env
----------------
    CUSTOMER_LONG_NAMES           long names replaced by the display name, e.g. Anvixa AI Product, Anvixa AI
"""

import html
import json
import os
import re
import sys
import time
from datetime import datetime

import httpx
from dotenv import load_dotenv
from pydantic import BaseModel, Field

from quickicp import TEST_MODE, ToolError, ask_llm, check_settings

load_dotenv()

from sending_limits import CONFIG as SENDING


def daily_limit(mailbox_ids: list | None = None) -> int | None:
    """The campaign's daily_limit: test mode the config's test limit; else None, so each mailbox sends up to its own
    daily cap in the email tool (the one number the brain plans with, weekly/caps.py). A campaign number on top
    would differ from what the plan assumed."""
    if TEST_MODE:
        return SENDING["email"]["test_campaign_daily_limit"]
    return None


TEST_HP_COUNT = 3                      # test mode: how many prospects to mirror onto team inboxes
MAX_PHRASES = 10                       # tool limit for must_mention / never_say
MAX_RECIPIENTS = 500                   # tool limit per request
PENDING_RETRIES = 3                    # resend when the tool says 'pending'
SAMPLE_WAIT_SECONDS = 120              # how long 'samples' waits for samples to be ready
EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

NEVER_SAY_DEFAULTS = ["guaranteed", "cheapest", "100%", "last chance"]
# Email 3 used to pull the LLM towards 'last chance': it is a calm follow-up (prompt guidance, not the guard).
EMAIL3_RULE = ("Email 3 is a polite final follow-up to our earlier emails: calm and helpful (e.g. a last useful "
               "idea, or an easy way to reply later). It must never use urgency or deadline wording ('last chance', "
               "'final chance', 'act now', 'hurry', 'don't miss out', 'limited time') in its subject, preheader or body.")
# Every email is cold: the prospect has never spoken with us. One list, used by the prompt rule below
# AND by the sample check (sample_problems), so the two can never drift apart.
COLD_PHRASES = ["continuing our conversation", "as discussed", "following up on our call",
                "great speaking with you", "as promised"]
COLD_EMAIL_RULE = ("Every email is a cold email to someone who has never spoken with us. Never imply an earlier "
                   "conversation, meeting, call or reply (e.g. " + ", ".join(f"'{p}'" for p in COLD_PHRASES) + ").")
# Ordinary words the LLM may NOT put in its own never_say list: polite writing needs them ('feel free').
# Code drops them from the LLM's list; our fixed NEVER_SAY_DEFAULTS are never dropped.
ORDINARY_WORDS = ["free", "help", "easy", "quick", "simple"]


# ================= WHAT THE LLM WRITES =================

# ================= WHAT THE LLM WRITES =================

class Objective(BaseModel):
    objective: str = Field(description="The goal of each email for the reader, e.g. 'Book a 15-minute demo'")
    offer: str = Field(description="What the customer offers, one plain sentence a prospect would understand")
    cta: str = Field(description="ONE short question, e.g. 'Would a 15-minute demo next week be useful?'")
    target: str = Field(description="Who the emails are for, by role, e.g. 'Procurement and operations leaders'")
    problem_solved: str = Field(description="The prospect's pain point in plain words")
    tone: str = Field(description="Writing style, e.g. 'professional and direct'")
    must_mention: list[str] = Field(description="At most 3 short phrases (max 5 words each) every email must contain")
    never_say: list[str] = Field(description="Up to 10 phrases that must never appear")


class ReferenceEmail(BaseModel):
    subject: str = Field(description="Short subject; may use {{company}}")
    body_html: str = Field(description="Max 90 words. <p> paragraphs only. First paragraph 'Hi {{first_name}},'. "
                                       "Ends with the exact CTA question.")
    preheader: str = Field(description="One short inbox preview line")
    wait_days_before: int = Field(description="0 for the first email, then days after the previous one")


class CampaignContent(BaseModel):
    campaign_name: str = Field(description="'<Customer> - <Target role> - <Month Year>'")
    campaign_description: str
    objective: Objective
    emails: list[ReferenceEmail] = Field(
        description="3 reference emails: intro, value follow-up, polite final follow-up (calm, no urgency)")


# ================= CONTENT (LLM) =================

MAX_MUST_MENTION = 3
DEFAULT_CTA = "Would a 15-minute demo next week be useful?"
# An own product's CTA: a question (the tool fails an email whose last 3 paragraphs have no '?') with the link
# written out (its CTA check). No offer or number: nothing here comes from the project's data.
SIGNUP_CTA = "Want to try it? Sign up here: {link}"
LINK_MISSING = "the sign-up link is missing"

# Words that show a phrase is internal strategy, never for a prospect's eyes.
INTERNAL_WORDS = ["enquir", "cluster", "users", "calling", "motm", "segment", "target", "month", "lead"]


def is_internal(phrase: str) -> bool:
    """True if a phrase contains numbers or internal-strategy words."""
    text = phrase.lower()
    return any(ch.isdigit() for ch in text) or any(word in text for word in INTERNAL_WORDS)


def write_content(ask=ask_llm, *, understanding: dict, work_order: dict) -> CampaignContent:
    """
    Objective + reference emails from the brain. Code enforces the tool's rules afterwards:
    our own never_say phrases may not appear (one rewrite, then STOPPED), and the signature is
    added by code from CUSTOMER_DISPLAY_NAME.
    understanding / work_order: the run's understanding and THIS task's work order (required; never data/).
    """
    display = display_name(understanding)
    link = (work_order.get("signup_url") or "").strip()     # our own product: every email ends with this link
    cta_rule = (f"- cta: exactly '{SIGNUP_CTA.format(link=link)}' (the link written out in full). Never ask whether "
                "a link would be useful. It ends every email word for word.\n"
                if link else
                "- cta: ONE short question, e.g. 'Would a 15-minute demo next week be useful?'. It ends every email "
                "word for word.\n")
    prompt = (
        "You are the Master Agent of MOTM Revenue OS. Prepare a HYPER-PERSONALIZED email campaign.\n"
        "The email tool's AI rewrites your reference emails for every recipient.\n"
        "Rules:\n"
        "- Write for the PROSPECT. Never mention targeting criteria, regions, user counts, enquiry goals, "
        "calling, MOTM, or any internal strategy.\n"
        "- Use only facts about the customer's product from the understanding. Never invent claims or numbers.\n"
        "- objective: what each email should achieve for the reader, e.g. 'Book a 15-minute demo'.\n"
        + cta_rule +
        "- must_mention: at most 3 short product phrases (max 5 words each), e.g. 'no-code automation'.\n"
        "- never_say: hype words the emails must avoid. These are ALWAYS forbidden (they are added "
        f"automatically): {json.dumps(NEVER_SAY_DEFAULTS)}. Do not use any of them in any subject, "
        "preheader or body. You may add a few more.\n"
        "- Every phrase in YOUR never_say list must not appear in YOUR OWN emails either (whole words, any case).\n"
        "- Your own never_say list is only for hype or claims (e.g. 'revolutionary', 'risk-free'). Never add "
        f"ordinary words you may need for polite writing, such as {', '.join(repr(w) for w in ORDINARY_WORDS)}.\n"
        f"- {COLD_EMAIL_RULE}\n"
        f"- {EMAIL3_RULE}\n"
        "- Each email: max 90 words, <p> paragraphs only, first paragraph 'Hi {{first_name}},'. "
        "Subjects may use {{company}}. No other variables.\n"
        "- Do NOT add any sign-off, name or signature: it is added automatically.\n"
        f"- Today is {datetime.now():%B %Y}; use it in the campaign name.\n\n"
        "Email work order:\n" + json.dumps(work_order, ensure_ascii=False)
        + "\n\nCustomer understanding:\n" + json.dumps(understanding, ensure_ascii=False)
    )
    feedback, hits = "", []
    for _ in range(2):                          # the first answer + at most ONE rewrite
        content = ask(CampaignContent, prompt + feedback, "Campaign content")
        if not content.emails:
            raise ToolError("Campaign content: the LLM returned no emails.")
        content = enforce_rules(content, link)
        hits = never_say_hits(content)
        if not hits:
            return add_signature(content, display, long_names(understanding, display),
                                 sender_name(display) if link else None)
        print(f"  never_say list (ours first, then the LLM's): {content.objective.never_say}")
        print(f"  Reference emails use never_say phrases {hit_phrases(hits)}: asking for one rewrite.")
        for line in hit_lines(hits):
            print(f"    {line}")
        feedback = rewrite_request(hits, content.objective.never_say)
    raise ToolError(f"STOPPED: the reference emails still contain never_say phrases {hit_phrases(hits)} after one "
                    "rewrite:\n  " + "\n  ".join(hit_lines(hits)))


KEY_LIKE = re.compile(r"[a-z0-9]+(-[a-z0-9]+)*")     # run_for.CUSTOMER_KEY: a customer key, never a name to show


def sender_name(display: str = "") -> str | None:
    """The sending mailbox's name from the Credentials tab (EMAIL_SENDER_NAME, else SMTP_DISPLAY_NAME; from run_for);
    an own product's emails are signed with it. None when unset or when it is only the customer key or the raw
    lowercase customer name ('quickicp', 'Team quickicp'): then the signature is 'Team <display name>'."""
    name = (os.getenv("EMAIL_SENDER_NAME") or os.getenv("SMTP_DISPLAY_NAME") or "").strip()
    bare = re.sub(r"^team\s+", "", name, flags=re.IGNORECASE)
    raw = {(os.getenv(v) or "").strip().lower() for v in ("CUSTOMER_KEY", "CUSTOMER_DISPLAY_NAME")} | {display.lower()}
    if KEY_LIKE.fullmatch(bare) and bare in raw:
        return None
    return name or None


def display_name(understanding: dict | None = None) -> str:
    """The name prospects see (CUSTOMER_DISPLAY_NAME, e.g. 'Anvixa'). Required. A lowercase key-like value
    ('quickicp') is never shown: the understanding's customer_name ('QuickICP') is used instead, else STOPPED."""
    name = (os.getenv("CUSTOMER_DISPLAY_NAME") or "").strip()
    if not name:
        raise ToolError("STOPPED: CUSTOMER_DISPLAY_NAME is missing in .env (e.g. CUSTOMER_DISPLAY_NAME=Anvixa).")
    if KEY_LIKE.fullmatch(name):
        proper = ((understanding or {}).get("customer_name") or "").strip()
        if not proper or KEY_LIKE.fullmatch(proper):
            raise ToolError(f"STOPPED: the customer name '{name}' looks like a customer key, not a name for prospects. "
                            "Set the project's customer name in the platform (e.g. QuickICP).")
        name = proper
    return name


def phrase_pattern(phrase: str) -> re.Pattern:
    """
    A never_say phrase as a WHOLE phrase, any case: no letter or digit directly before or after it.
    'free' matches 'free demo', 'Free trial', 'hassle-free' and 'feel free' (strict); not 'freedom' or 'carefree'.
    """
    return re.compile(r"(?<![a-z0-9])" + re.escape(phrase.strip()) + r"(?![a-z0-9])", re.IGNORECASE)


def never_say_hits(content: CampaignContent) -> list[dict]:
    """
    Every never_say phrase (the fixed ones + the LLM's) found in a subject, preheader or body, with
    where: [{"phrase", "email" (1-based), "field", "snippet" (~40 characters around it)}]. Code decides.
    """
    phrases = list(dict.fromkeys(p.strip().lower() for p in NEVER_SAY_DEFAULTS + content.objective.never_say
                                 if p.strip()))
    hits = []
    for number, email in enumerate(content.emails, start=1):
        fields = {"subject": email.subject, "preheader": email.preheader, "body": plain_text(email.body_html)}
        for field, text in fields.items():
            for phrase in phrases:
                for match in phrase_pattern(phrase).finditer(text):
                    start, end = max(0, match.start() - 40), min(len(text), match.end() + 40)
                    around = " ".join(text[start:end].split())   # one line, also for multi-paragraph bodies
                    snippet = ("…" if start else "") + around + ("…" if end < len(text) else "")
                    hits.append({"phrase": phrase, "email": number, "field": field, "snippet": snippet})
    return hits


def rewrite_request(hits: list[dict], never_say: list[str]) -> str:
    """
    The ONE rewrite request: every field that had a hit (by email and field), then the rule that ALL
    fields of ALL emails must be free of EVERY never_say phrase (moving a phrase to another field still
    fails), then the email 3 rule again.
    """
    fields: dict[tuple[int, str], list[str]] = {}
    for hit in hits:
        fields.setdefault((hit["email"], hit["field"]), []).append(f"'{hit['phrase']}' ('{hit['snippet']}')")
    return ("\n\nYOUR PREVIOUS EMAILS USED FORBIDDEN PHRASES IN THESE FIELDS (whole words, any case):\n"
            + "\n".join(f"- email {email} {field}: {'; '.join(found)}" for (email, field), found in sorted(fields.items()))
            + "\nALL fields of ALL emails (subject, preheader AND body) must be free of EVERY never_say phrase: "
            + json.dumps(never_say, ensure_ascii=False)
            + ". Moving a phrase to another field still fails ('free' also forbids 'feel free' and 'hassle-free')."
            + f"\n{EMAIL3_RULE}")


def hit_phrases(hits: list[dict]) -> list[str]:
    """The distinct phrases found, sorted: ['free', 'guaranteed']."""
    return sorted({hit["phrase"] for hit in hits})


def hit_lines(hits: list[dict]) -> list[str]:
    """One readable line per hit: "'free' in email 2 body: '…Feel free to reply…'"."""
    return [f"'{hit['phrase']}' in email {hit['email']} {hit['field']}: '{hit['snippet']}'" for hit in hits]


def long_names(understanding: dict, display: str) -> list[str]:
    """
    Every long customer name to replace by the display name, LONGEST FIRST:
    CUSTOMER_LONG_NAMES in .env (comma-separated, e.g. 'Anvixa AI Product, Anvixa AI') + the
    understanding's customer_name (the LLM may write it differently from plan to plan).
    Longest first, so 'Anvixa AI Product' becomes 'Anvixa', never 'Anvixa Product'.
    """
    names = [name.strip() for name in (os.getenv("CUSTOMER_LONG_NAMES") or "").split(",")]
    names.append((understanding.get("customer_name") or "").strip())
    unique = {name.lower(): name for name in names if name and name.lower() != display.lower()}
    return sorted(unique.values(), key=len, reverse=True)


def add_signature(content: CampaignContent, display: str, names: list[str], signer: str | None = None) -> CampaignContent:
    """Long customer names -> display name everywhere (one pass, longest first); every body ends with
    'Regards, <signer>' (an own product: the sender's name), else 'Regards, Team <display>'."""
    signature = f"<p>Regards,<br>{signer or 'Team ' + display}</p>"
    ordered = sorted(names, key=len, reverse=True)
    pattern = re.compile("|".join(re.escape(name) for name in ordered), re.IGNORECASE) if ordered else None
    for email in content.emails:
        if pattern:
            email.subject = pattern.sub(display, email.subject)
            email.preheader = pattern.sub(display, email.preheader)
            email.body_html = pattern.sub(display, email.body_html)
        if not email.body_html.rstrip().endswith(signature):
            email.body_html = email.body_html.rstrip() + signature
    return content


def enforce_rules(content: CampaignContent, link: str = "") -> CampaignContent:
    """Guarantee the tool's rules in code, whatever the LLM wrote. link: an own product's sign-up URL."""
    objective = content.objective

    # CTA: an own product's is always SIGNUP_CTA (a question with the link); otherwise one short question.
    cta = objective.cta.strip()
    if link:
        if cta != SIGNUP_CTA.format(link=link):
            print(f"  CTA '{cta}' -> the sign-up question with the link.")
            cta = SIGNUP_CTA.format(link=link)
    elif not cta.endswith("?") or len(cta.split()) > 20:
        print(f"  CTA '{cta}' is not a short question; using default.")
        cta = DEFAULT_CTA
    objective.cta = cta


    # never_say: OUR fixed phrases first, then the LLM's (same phrase once, any case), so the cut to the
    # tool's limit only ever drops the LLM's extras, never ours.
    # An ordinary word the LLM banned for itself (e.g. 'free' -> then 'feel free' = a rewrite every run) is
    # dropped; longer LLM phrases ('risk-free', 'free trial') and all our fixed phrases stay.
    fixed = {phrase.lower() for phrase in NEVER_SAY_DEFAULTS}
    dropped = [p.strip() for p in objective.never_say
               if p.strip().lower() in ORDINARY_WORDS and p.strip().lower() not in fixed]
    if dropped:
        print(f"  never_say: dropped ordinary word(s) the LLM banned for itself: {dropped}")
    merged = {}
    for phrase in NEVER_SAY_DEFAULTS + objective.never_say:
        if phrase.strip() and phrase.strip().lower() not in {d.lower() for d in dropped}:
            merged.setdefault(phrase.strip().lower(), phrase.strip())
    objective.never_say = list(merged.values())[:MAX_PHRASES]

    # Emails: at most 10, sensible waits, greeting in <p>, exact CTA present.
    content.emails = content.emails[:10]
    for index, email in enumerate(content.emails):
        email.wait_days_before = 0 if index == 0 else max(1, email.wait_days_before)
        body = email.body_html.strip()
        if body.startswith("Hi {{first_name}},") and not body.startswith("<p>"):
            body = "<p>Hi {{first_name}},</p>" + body[len("Hi {{first_name}},"):]
        if cta not in body:
            if link:    # the link once: any other paragraph with it goes, the CTA brings it
                body = re.sub(r"<p>(?:(?!</p>).)*?" + re.escape(link) + r".*?</p>", "", body, flags=re.DOTALL)
            body += f"<p>{cta}</p>"
        email.body_html = body

        # must_mention: short, customer-facing, and already present in EVERY reference email body.
    # The tool rejects a rewrite that misses any phrase, so a phrase our own emails lack is dropped.
    bodies = [email.body_html.lower() for email in content.emails]
    kept = []
    for phrase in objective.must_mention:
        if len(phrase.split()) > 5 or is_internal(phrase):
            continue
        if all(phrase.lower() in body for body in bodies):
            kept.append(phrase)
        else:
            print(f"  Dropped must_mention '{phrase}': not in every reference email.")
    objective.must_mention = kept[:MAX_MUST_MENTION]
    

    print(f"  CTA: {objective.cta}")
    print(f"  must_mention: {objective.must_mention}")
    return content


def link_note(link: str) -> str:
    """The rewrite note when samples miss an own product's sign-up link (sent by code, before anyone sees them)."""
    return (f"Every email must end with this question, word for word, the sign-up link {link} written out in full: "
            f"'{SIGNUP_CTA.format(link=link)}'. Never ask whether a link would be useful.")


# ================= RECIPIENTS (SUPABASE) =================

def split_name(full_name: str | None) -> tuple[str, str]:
    """'Rajat Kumar Sharma' -> ('Rajat', 'Kumar Sharma')"""
    parts = (full_name or "").strip().split()
    return (parts[0].title() if parts else ""), " ".join(parts[1:]).title()


def split_location(location: str | None) -> tuple[str, str, str]:
    """'Kurla, Maharashtra, India' -> ('Kurla', 'Maharashtra', 'India'); 'Delhi, India' -> ('Delhi', '', 'India')"""
    parts = [p.strip() for p in (location or "").split(",") if p.strip()]
    if not parts:
        return "", "", ""
    country = parts[-1] if len(parts) >= 2 else ""
    state = parts[-2] if len(parts) >= 3 else ""
    return parts[0], state, country


def fetch_people(links: list[str]) -> list[dict]:
    """Read those people of THIS customer (CUSTOMER_KEY) from Supabase, each with its company joined."""
    check_settings("SUPABASE_URL", "SUPABASE_KEY")
    from supabase_store import COMPANY_TABLE, PEOPLE_TABLE, db
    from state_store import current_customer
    customer = current_customer()
    rows = (db.table(PEOPLE_TABLE)
              .select(f"*, {COMPANY_TABLE}(customer, company_name, website, location, industry)")
              .eq("customer", customer)
              .in_("user_social", links)
              .execute().data)
    if not rows:
        raise ToolError(f"Validated people of customer '{customer}' are not in Supabase yet. "
                        "They are saved by the QuickICP contacts task.")
    for row in rows:
        row["company"] = row.pop(COMPANY_TABLE, None) or {}
        # Code check: a person must never be linked to another customer's company.
        if row["company"] and row["company"].get("customer") != customer:
            raise ToolError(f"STOPPED: person {row.get('full_name')} is linked to a company of another "
                            f"customer ('{row['company'].get('customer')}'). Check company_id {row.get('company_id')}.")
    decide_missing_matches(rows)
    return rows


def decide_missing_matches(rows: list[dict], generic=None) -> None:
    """Second guard (the first is the people judge): a person with an own company but no saved match decision
    gets one now, so to_recipient never writes our record's name to someone of another firm."""
    from company_match import decide
    todo = [r for r in rows if r.get("own_company_name") and not r.get("company_match")]
    if todo and generic is None:
        from company_match import generic_words
        from supabase_store import company_names
        generic = generic_words(company_names())
    for row in todo:
        row["company_match"] = decide(row["company"].get("company_name"), row["own_company_name"],
                                      row.get("own_company_domain"), generic)[0]


def to_recipient(row: dict, email: str) -> dict:
    """Supabase person + company -> the tool's recipient fields. Empty fields are left out."""
    from company_match import effective_company
    first, last = split_name(row.get("full_name"))
    city, state, country = split_location(row.get("location"))
    company = effective_company(row, row["company"])
    website = company.get("website") or ""
    if website and not website.startswith("http"):
        website = "https://" + website
    recipient = {
        "email": email,
        "first_name": first,
        "last_name": last,
        "company": company.get("company_name"),
        "title": row.get("job_position"),
        "company_industry": company.get("industry") or row.get("industry"),
        "city": city,
        "state": state,
        "country": country or row.get("country"),
        "company_website": website,
    }
    return {key: value for key, value in recipient.items() if value}


def plus_address(base: str, tag: str) -> str:
    """'ramvish023@gmail.com' + 'hp1a' -> 'ramvish023+hp1a@gmail.com' (same inbox, new address)."""
    local, domain = base.split("@", 1)
    return f"{local}+{tag}@{domain}"


def test_inboxes() -> list[str]:
    inboxes = [item.split(":", 1)[0].strip() for item in (os.getenv("TEST_RECIPIENTS") or "").split(",")
               if "@" in item]
    if not inboxes:
        raise ToolError("Test mode needs TEST_RECIPIENTS in .env, e.g. you@motm.tech:YourName")
    return inboxes


def current_match_rows(rows: list[dict], industry_items: dict | None = None) -> list[dict]:
    """The rows a campaign may use, by each person's CURRENT company_match (read with the rows, so a rerun of
    an old contacts list is judged again): a MISMATCH person (works at another firm than our record) is left
    out unless their own industry fits this customer (company_match.mismatch_drop_reason, the people judge's
    rule) AND their own company name is known; a kept one gets their own name and website (effective_company).
    No LLM call: an industry the map has not rated is not a fit."""
    from company_match import MISMATCH, mismatch_drop_reason
    if not any(row.get("company_match") == MISMATCH for row in rows):
        return rows
    if industry_items is None:
        from validator import load_map
        industry_items = load_map("industry")["items"]
    from validator import PASS_SCORE
    kept = []
    for row in rows:
        if row.get("company_match") == MISMATCH:
            why = (mismatch_drop_reason(row.get("industry"), industry_items, PASS_SCORE)
                   or (None if (row.get("own_company_name") or "").strip() else "their own company name is unknown"))
            if why:
                print(f"  Left out {row.get('full_name')}: works at another firm than "
                      f"'{(row.get('company') or {}).get('company_name')}'; {why}.")
                continue
        kept.append(row)
    return kept


def recipients_for(rows: list[dict], run_tag: str) -> list[tuple]:
    """(person row id, recipient) pairs. TEST_MODE: first TEST_HP_COUNT people on '+' team addresses.
    A wrong-company (MISMATCH) person is dropped or named correctly first (current_match_rows)."""
    rows = current_match_rows(rows)
    if TEST_MODE:
        inboxes = test_inboxes()
        return [(row.get("id"), to_recipient(row, plus_address(inboxes[i % len(inboxes)], f"hp{run_tag}{i}")))
                for i, row in enumerate(rows[:TEST_HP_COUNT])]
    from company_match import is_company_not_person
    pairs, seen = [], set()
    for row in rows:
        if is_company_not_person(row.get("full_name"), row.get("own_company_name"), row["company"].get("company_name")):
            print(f"  Left out {row.get('full_name')}: the name is a company name, not a person.")
            continue
        email = (row.get("email") or "").strip().lower()
        if EMAIL_PATTERN.match(email) and email not in seen:
            seen.add(email)
            pairs.append((row.get("id"), to_recipient(row, email)))
    return pairs[:MAX_RECIPIENTS]


# ================= LAUNCH REQUEST =================

def campaign_reference(customer: str) -> tuple[str, str]:
    """A NEW reference per campaign, plus a short tag used for test '+' addresses."""
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    slug = re.sub(r"[^A-Z0-9]+", "-", customer.upper()).strip("-")
    return f"MOTM-{slug}-HYPER-{stamp}", stamp[-6:]


def smtp_settings() -> dict:
    """Mailbox details, only for a brand-new client (no CLIENT_REFERENCE yet)."""
    check_settings("SMTP_HOST", "SMTP_PORT", "SMTP_SECURITY", "SMTP_USERNAME", "SMTP_PASSWORD", "SMTP_DISPLAY_NAME")
    settings = {
        "host": os.getenv("SMTP_HOST"),
        "security_mode": os.getenv("SMTP_SECURITY"),
        "port": int(os.getenv("SMTP_PORT")),
        "username": os.getenv("SMTP_USERNAME"),
        "password": os.getenv("SMTP_PASSWORD"),
        "email_address": os.getenv("SMTP_USERNAME"),
        "sender_display_name": os.getenv("SMTP_DISPLAY_NAME"),
    }
    if os.getenv("SMTP_IMAP_HOST"):
        # Lets the tool read replies. The IMAP login defaults to the SMTP one.
        settings.update({"imap_host": os.getenv("SMTP_IMAP_HOST"), "imap_port": 993, "imap_security_mode": "IMPLICIT_TLS"})
    return settings


def with_sender(body: dict) -> dict:
    """
    The request as it is SENT. Two secrets are added here, at send time only, so the request that is
    saved and resent never holds them:
      - the workspace login password (EMAIL_TOOL_USER_PASSWORD), set when the project was created,
        with which the tool opens the client's account. Sent on every request, unchanged, so the
        tool's 'user must stay the same for a client_reference' rule is met. Empty: not sent.
      - the mailbox details (SMTP_*), for a client whose own mailbox was handed to this process
        (run_for.py, from the platform's checklist): the tool connects it on the first campaign and
        updates it after that.
    """
    result = dict(body)
    password = os.getenv("EMAIL_TOOL_USER_PASSWORD")
    if password and isinstance(result.get("user"), dict):
        result["user"] = {**result["user"], "password": password}
    if "smtp" not in result and os.getenv("SMTP_HOST"):
        result["smtp"] = smtp_settings()
    return result


def without_password(text: str) -> str:
    """A tool reply can echo what it was sent: never let a password into a message or a log."""
    for secret in (os.getenv("SMTP_PASSWORD"), os.getenv("EMAIL_TOOL_USER_PASSWORD")):
        if secret:
            text = text.replace(secret, "********")
    return text


# ================= STANDARD OR HYPER-PERSONALIZED (code decides) =================

HYPER, STANDARD = "HYPER_PERSONALIZED", "STANDARD"
THIN_SHARE = 0.5          # more than this share of thin recipients -> the whole campaign goes STANDARD


def is_thin(recipient: dict) -> bool:
    """Too little to write a personal email from: no name or company, or none of title / industry / website."""
    return (not (recipient.get("first_name") and recipient.get("company"))
            or not any(recipient.get(key) for key in ("title", "company_industry", "company_website")))


def choose_campaign_type(recipients: list[dict], wanted: str | None = None) -> tuple[str, str]:
    """
    (campaign type, the reason in plain words). Code decides, never the LLM.
        wanted STANDARD (the customer's email style, EMAIL_CAMPAIGN_TYPE)  -> STANDARD
        more than THIN_SHARE of the recipients are thin                    -> STANDARD (the tool would send
                                                                              them the plain email anyway)
        otherwise                                                          -> HYPER_PERSONALIZED
    """
    wanted = (wanted or os.getenv("EMAIL_CAMPAIGN_TYPE") or HYPER).strip().upper()
    thin = sum(1 for recipient in recipients if is_thin(recipient))
    if wanted == STANDARD:
        return STANDARD, "This customer's email style is: the same email for everyone."
    if recipients and thin > len(recipients) * THIN_SHARE:
        return STANDARD, (f"{thin} of {len(recipients)} recipients have too few details for a personal email, "
                          "so everyone gets the same email.")
    if thin:
        return HYPER, f"{thin} of {len(recipients)} recipients have too few details and get the plain version."
    return HYPER, ""


def campaign_kind(body: dict) -> dict:
    """{'type', 'note'} of a built request. Read from the request itself, so it is the same on every later run."""
    kind = body.get("campaign_type") or STANDARD
    chosen, note = choose_campaign_type(body.get("recipients") or [], kind)
    return {"type": kind, "note": note if chosen == kind else ""}


def fill(text: str, recipient: dict) -> str:
    """A reference text with the recipient's own values in place of {{first_name}} and {{company}}."""
    for name in ("first_name", "last_name", "company", "title"):
        text = text.replace("{{" + name + "}}", str(recipient.get(name) or ""))
    return text


def preview(body: dict) -> list[dict]:
    """A STANDARD campaign's emails as its first recipient will read them (the tool writes no samples for it)."""
    first = (body.get("recipients") or [{}])[0]
    who = f"{first.get('first_name') or 'the first recipient'} at {first.get('company') or 'their company'}"
    return [{"email": number, "for": who, "subject": fill(email.get("subject") or "", first),
             "text": plain_text(fill(email.get("body_html") or "", first))}
            for number, email in enumerate(body.get("emails") or [], start=1)]


SAMPLE_PEOPLE = 3         # how many people the tool writes sample emails for (HYPER only)


def pick_samples(recipients: list[dict], n: int = SAMPLE_PEOPLE) -> list[str]:
    """
    The emails of the people the tool writes samples for. Code only, deterministic (same input, same output).
    People with enough details first (not is_thin); then greedy: each next pick differs most from those
    already picked: a new company first, then a new title, then a new city. Ties keep the input order.
    Fewer than 3 recipients -> all of them.
    """
    if len(recipients) < 3:
        return [r["email"] for r in recipients]
    pool = sorted(recipients, key=is_thin)          # stable: thin people last, input order kept otherwise
    picked: list[dict] = []
    while pool and len(picked) < n:
        def difference(person: dict) -> tuple:
            seen = lambda key: {(p.get(key) or "").strip().lower() for p in picked}
            new = lambda key: (person.get(key) or "").strip().lower() not in seen(key)
            return (not is_thin(person), new("company"), new("title"), new("city"))
        best = max(pool, key=difference)            # max keeps the FIRST of equals: input order breaks ties
        picked.append(best)
        pool.remove(best)
    return [p["email"] for p in picked]


def copied_content(body: dict) -> "CampaignContent | None":
    """A saved launch body -> its content again (W{n}-A reuses last week's winner: same objective + emails = the same
    config_digest, so its approval can be reused). None if it cannot be rebuilt (e.g. a STANDARD body: no objective)."""
    try:
        objective = {k: v for k, v in (body.get("objective") or {}).items() if k != "email_format"}
        return CampaignContent(campaign_name=body["campaign"]["name"].rsplit(" · ", 1)[0],
                               campaign_description=body["campaign"].get("description") or "",
                               objective=objective, emails=body["emails"])
    except (KeyError, TypeError, AttributeError, ValueError):
        return None


TIMING_WINDOWS = {"afternoon": ("13:00:00", "17:30:00")}   # weekly/manager.py's timing rung (version B)


def build_launch_request(rows: list[dict], *, understanding: dict, work_order: dict,
                         write=None) -> tuple[dict, list]:
    """
    (launch request, person row id of each recipient), for the orchestrator's email runner.
    rows: the task's people (Supabase); understanding / work_order: the run's understanding and THIS task's
    work order. All required: nothing is read from data/.
    """
    check_settings("EMAIL_TOOL_USER_EMAIL")
    customer = understanding.get("customer_name", "Customer")
    # EMAIL_WORKSPACE_NAME (run_for.py: the platform's customer name) never changes between months;
    # the understanding's name can, and the tool refuses a different user block for the same account.
    workspace = ((os.getenv("TEST_WORKSPACE_NAME") or customer) if TEST_MODE
                 else (os.getenv("EMAIL_WORKSPACE_NAME") or customer))
    reference, run_tag = campaign_reference(customer)
    content = write() if write else write_content(understanding=understanding, work_order=work_order)
    pairs = recipients_for(rows, run_tag)

    recipients = [recipient for _, recipient in pairs]
    kind, _ = choose_campaign_type(recipients)
    body = {
        "reference": reference,
        "user": {"email": os.getenv("EMAIL_TOOL_USER_EMAIL"), "workspace_name": workspace, "role": "ADMIN"},
        "recipients": recipients,
        # run_tag (the HHMMSS of the campaign stamp) makes the name unique per launch, like `reference`.
        # The LLM's name is month-level ('<Customer> - <role> - <Month Year>'), so a same-month re-run
        # could repeat it; the tool can reject a reused name with different content. Nothing on our side
        # looks a campaign up by name (samples/approve use campaign_id + workspace_id), so this is cosmetic-safe.
        "campaign": {"name": f"{content.campaign_name} · {run_tag}", "description": content.campaign_description},
        "emails": [email.model_dump() for email in content.emails],
        "schedule": {
            "timezone": "Asia/Kolkata",
            "weekdays": [1, 2, 3, 4, 5, 6],   # Mon-Sat (Saturday added 2026-12-18)
            "window_start_local": TIMING_WINDOWS.get(work_order.get("timing"), ("09:30:00",))[0],
            "window_end_local": "17:30:00",
            "daily_limit": daily_limit(mailbox_ids_setting()),
        },
    }
    if kind == HYPER:
        # The emails are then reference emails; the tool rewrites each one for every recipient.
        body["campaign_type"] = HYPER
        body["objective"] = {**content.objective.model_dump(), "email_format": "TEXT"}
        product = email_product()
        if product:     # the project's product data (E2): the tool uses it only in a workspace switched to v2
            body["objective"]["product"] = product
        # Saved once with the request (the runner's free_call 'request'): the picks never change after a crash.
        body["sample_recipients"] = pick_samples(recipients)
    else:
        # Everyone gets these emails as written. Stored as a DRAFT: a person approves before it starts.
        body["auto_start"] = False
    if os.getenv("CLIENT_REFERENCE"):
        body["client_reference"] = os.getenv("CLIENT_REFERENCE")    # existing account: no smtp
    else:
        body["smtp"] = smtp_settings()                              # brand-new client
    mailbox_ids = mailbox_ids_setting()
    if mailbox_ids:                     # the project's connected mailboxes (Credentials tab): the campaign sends from all
        body["mailbox_ids"] = mailbox_ids
    return body, [person_id for person_id, _ in pairs]


PRODUCT_KEYS = ("name", "facts", "approved_claims", "forbidden_claims", "offer", "deliverables", "signup_url",
                "link_policy", "sample_list_offer", "tone", "style_examples", "link_text", "thin_emails",
                "sign_off", "first_emails", "buyer_roles", "not_business_buyers")


def email_product() -> dict:
    """EMAIL_PRODUCT (run_for, from revenueos_projects.email_product, platform 0026): the project's approved product
    data for the email tool's engine v2, with only the keys the tool accepts. The sign-up link falls back to the
    project's SIGNUP_URL and the name to CUSTOMER_DISPLAY_NAME. {} = no product data (the tool stays on v1)."""
    try:
        raw = json.loads(os.getenv("EMAIL_PRODUCT") or "{}")
    except ValueError:
        return {}
    if not isinstance(raw, dict) or not raw:
        return {}
    product = {key: raw[key] for key in PRODUCT_KEYS if raw.get(key) not in (None, "", [])}
    product.setdefault("signup_url", (os.getenv("SIGNUP_URL") or "").strip() or None)
    product.setdefault("name", (os.getenv("CUSTOMER_DISPLAY_NAME") or "").strip() or None)
    product = {key: value for key, value in product.items() if value is not None}
    return product if product.get("name") else {}


def mailbox_ids_setting() -> list[str]:
    """EMAIL_MAILBOX_IDS (run_for, from the Credentials tab) as a list; empty = the tool uses every connected one."""
    return [part.strip() for part in (os.getenv("EMAIL_MAILBOX_IDS") or "").split(",") if part.strip()]


# ================= TOOL CALLS =================

def tool_base() -> str:
    """'https://host/api/v1/integrations/revenueos/launch' -> 'https://host'"""
    check_settings("EMAIL_TOOL_URL", "EMAIL_TOOL_KEY")
    return os.getenv("EMAIL_TOOL_URL").split("/api/")[0]


def call_tool(method: str, url: str, body: dict | None = None) -> tuple[int, dict]:
    """One call to the email tool. Network failures become a clear ToolError."""
    headers = {"X-RevenueOS-Key": os.getenv("EMAIL_TOOL_KEY")}
    try:
        response = httpx.request(method, url, json=body, headers=headers, timeout=120)
    except (httpx.TimeoutException, httpx.TransportError) as error:
        raise ToolError(f"Email tool did not answer ({error}).") from error
    try:
        reply = response.json()
    except ValueError:
        reply = {"raw": response.text[:1000]}
    return response.status_code, reply


def campaign_url(state: dict, action: str) -> str:
    return (f"{tool_base()}/api/v1/workspaces/{state['workspace_id']}/integrations/revenueos/"
            f"campaigns/{state['campaign_id']}/{action}")


# ---- The samples / feedback / approve contract: every field name and path in ONE place ----
# (agreed with the email tool's developer; a rename there is a one-line edit here)

FEEDBACK_ACTION, SAMPLES_ACTION, APPROVE_ACTION = "feedback", "samples", "approve"
CHANGED = "SAMPLES CHANGED: "             # error prefix, so the ledger row shows a 409 (never resent)
REFUSED = "FEEDBACK REFUSED: "            # error prefix: the tool did not take the note (never counted as a round)

# The tool's error codes ({"error": {"code", "message", "request_id", "details"}}) -> what the Brain does.
CHANGED_CODES = {"approve": {"batch_not_latest", "approval_stale"},          # read samples again, ask again
                 "feedback": {"batch_not_latest", "conflict"}}
FEEDBACK_REFUSALS = {                                                         # ask again; NOT a round
    "feedback_too_long": "The feedback is too long for the email tool (all notes together must stay under "
                         "4000 characters). Give a shorter note, or answer yes or no.",
    "validation_error": "The email tool did not accept that note (empty or over 1000 characters). "
                        "Give a valid note, or answer yes or no.",
    "preview_budget_exhausted": "The daily sample limit of the email tool is reached: try feedback again "
                                "tomorrow, or answer yes or no.",
}
FEEDBACK_STOPS = {"state_conflict": "STOPPED: the campaign is no longer a DRAFT in the email tool, so feedback "
                                    "cannot be sent (state_conflict). Check the campaign in the app."}


class SamplesChanged(ToolError):
    """The samples the person saw are no longer the latest (409). Never approve them; never resend the call."""

    def __init__(self, message: str):
        super().__init__(CHANGED + message)


class FeedbackRefused(ToolError):
    """The tool did not take the note (422 / 429). The person is asked again; it is not a feedback round."""

    def __init__(self, message: str):
        super().__init__(REFUSED + message)


def error_code(reply: dict) -> str | None:
    """The tool's error code: reply['error']['code'] (None when there is none)."""
    error = reply.get("error") if isinstance(reply, dict) else None
    return error.get("code") if isinstance(error, dict) else None


def refusal(call: str, status: int, reply: dict) -> ToolError:
    """
    The exception for a refused 'feedback' or 'approve' (status >= 400). ONE mapping, used by the real
    tools and the selftest fakes alike:
        SamplesChanged    batch_not_latest, approval_stale (approve) / batch_not_latest, conflict (feedback)
        FeedbackRefused   feedback_too_long, validation_error, preview_budget_exhausted (feedback)
        ToolError         anything else, e.g. state_conflict, previews_incomplete: the task fails (retry/skip/stop)
    """
    code = error_code(reply)
    if code in CHANGED_CODES.get(call, set()):
        return SamplesChanged(f"{call} refused ({status} {code}): the samples changed. Read them again.")
    if call == "feedback" and code in FEEDBACK_REFUSALS:
        return FeedbackRefused(FEEDBACK_REFUSALS[code])
    if call == "feedback" and code in FEEDBACK_STOPS:
        return ToolError(FEEDBACK_STOPS[code])
    text = APPROVE_MESSAGES.get(code) if call == "approve" else None
    return ToolError(f"{call.capitalize()} rejected ({status} {code or ''}). " + (text or str(reply)[:300]))


def samples_shape(reply: dict) -> str:
    """'new' (sample batches: feedback rounds possible) or 'old' (a flat samples list, no batch)."""
    # shortcut: old samples shape still supported, remove once the email tool ships batch_id.
    # The KEY counts, not its value: status 'none' has batch_id null and is still the new shape.
    return "new" if "batch_id" in reply or "recipients" in reply else "old"


def batch_of(reply: dict) -> dict:
    """{'batch_id', 'config_digest'} of a samples reply (None for the old shape)."""
    return {"batch_id": reply.get("batch_id"), "config_digest": reply.get("config_digest")}


def feedback_body(batch_id: str, text: str) -> dict:
    return {"batch_id": batch_id, "feedback": text}


def approve_body(batch_id: str | None, config_digest: str | None) -> dict | None:
    """The approve body: the exact version the person saw; None (no body) for the old shape."""
    return {"batch_id": batch_id, "config_digest": config_digest} if batch_id else None


def new_batch_id(reply: dict) -> str | None:
    """The batch the tool is writing after feedback (a duplicate reply names the same one)."""
    return reply.get("batch_id")


# The tool puts the preheader as the FIRST element of body_html (their rendering.py inject_preheader):
# <div style="display:none;...">TEXT&zwnj;&nbsp;&zwnj;&nbsp;...</div><p>Hi Name,</p>...
PREHEADER_DIV = re.compile(r'^\s*<div\s+style="display:\s*none[^"]*"\s*>(.*?)</div>', re.IGNORECASE | re.DOTALL)


def split_preheader(body_html: str) -> tuple[str, str]:
    """
    (preheader text, the rest of body_html). The preheader is the content of a LEADING hidden
    <div style="display:none...">; without one it is "" and body_html is returned as it is.
    The &zwnj; / &nbsp; padding is removed from the preheader text.
    """
    match = PREHEADER_DIV.match(body_html or "")
    if not match:
        return "", body_html or ""
    text = plain_text(match.group(1)).replace("\u200c", "").replace("\u00a0", " ")
    return " ".join(text.split()), body_html[match.end():]


def sample_people(reply: dict) -> list[dict]:
    """
    The samples as [{'name', 'company', 'title', 'emails': [{number, state, subject, preheader, body_html,
    failure_codes}]}], one entry per person, in the tool's order. The old flat list is grouped the same way.
    'preheader' is taken out of body_html (split_preheader); a separate preheader field wins if one appears.
    """
    def email(e: dict, number: int | None) -> dict:
        preheader, rest = split_preheader(e.get("body_html") or "")
        return {"number": number, "state": e.get("state"), "subject": e.get("subject"),
                "preheader": e.get("preheader") or preheader, "body_html": rest,
                "fallback_used": e.get("fallback_used"), "failure_codes": e.get("failure_codes") or [],
                # engine v2 only: an approved email was sent (and why), the AI draft it replaced
                "score": e.get("score"), "approved_email_used": bool(e.get("approved_email_used")),
                "approved_why": e.get("approved_why"), "rejected_draft_codes": e.get("rejected_draft_codes") or [],
                # engine v2 e2-6: the approved first-email template the blanks filled
                "template_key": e.get("template_key")}
    if samples_shape(reply) == "new":
        return [{"name": r.get("first_name") or "", "company": r.get("company") or "", "title": r.get("title") or "",
                 "emails": [email(e, e.get("email_number")) for e in r.get("emails") or []]}
                for r in reply.get("recipients") or []]
    return [{"name": s.get("recipient_first_name") or "", "company": s.get("recipient_company") or "", "title": "",
             "emails": [email(s, s.get("email_number"))]}
            for s in reply.get("samples") or []]


def who(person: dict) -> str:
    """'Rahul, CTO at Acme' (or 'Rahul at Acme' with no title)."""
    return f"{person['name']}{', ' + person['title'] if person['title'] else ''} at {person['company']}"


APPROVED_WHY = {"thin": "no usable website fact", "follow_up": "follow-ups are approved emails",
                "draft_rejected": "the AI draft failed the checks",
                "blanks_rejected": "the AI blanks failed the checks", "no_first_emails": "no first-email templates",
                "company_name_mismatch": "the website names another company"}


def approved_note(e: dict) -> str:
    """' (template 1B)' when an approved first-email template was filled; ' (approved email: <why>[; rejected
    draft/blanks: codes])' when the tool sent one of the project's approved
    emails, else ''. Shown after the person's name on the card (the card shows 'for' as it is)."""
    if not e.get("approved_email_used"):
        return f" (template {e['template_key']})" if e.get("template_key") else ""
    why = APPROVED_WHY.get(e.get("approved_why"), e.get("approved_why") or "")
    rejected = e.get("rejected_draft_codes") or []
    label = "rejected blanks" if e.get("approved_why") == "blanks_rejected" else "rejected AI draft"
    return (f" (approved email{': ' + why if why else ''}"
            + (f"; {label}: {', '.join(rejected)}" if rejected else "") + ")")


def flat_samples(reply: dict) -> list[dict]:
    """What the person is shown, for both shapes: [{'for', 'email', 'subject', 'preheader', 'text'}], per person.
    v2: 'for' says when an approved email was used, and the same facts come as fields."""
    return [{"for": who(person) + approved_note(e), "email": e["number"], "subject": e["subject"],
             "preheader": e["preheader"], "text": plain_text(e["body_html"]),
             **({"approved_email_used": True, "approved_why": e["approved_why"],
                 "rejected_draft_codes": e["rejected_draft_codes"]} if e["approved_email_used"] else {}),
             **({"template_key": e["template_key"]} if e["template_key"] else {})}
            for person in sample_people(reply) for e in person["emails"]]


def compact(text: str) -> str:
    return " ".join((text or "").split()).lower()


def sign_off_of(product: dict) -> str:
    """The sign-off the tool's engine v2 ends every email with: the product data's sign_off, else 'Regards,' +
    the product name (the tool's engine_v2.sign_off_text, from config only)."""
    own = (product.get("sign_off") or "").strip()
    name = (product.get("name") or "").strip()
    return own or (f"Regards,\n{name}" if name else "Regards,")


def v2_sample_problems(reply: dict, body: dict) -> list[str]:
    """
    Our checks on engine v2 samples (no CTA or must_mention: v2 writes neither). All from the request's
    config (objective + product), one readable line per problem:
        empty        subject and body are not empty
        link         the product's signup_url is in the email exactly when link_policy says so
                     (all: every email; follow_ups: email 2+; none: never)
        sign-off     the body ends with the configured sign_off
        never_say    NEVER_SAY_DEFAULTS + the request's never_say: subject, preheader and body
        tool state   the FINAL email's state is 'OK' with no failure_codes (a rejected AI draft replaced by an
                     approved email is information, never a failure)
    """
    objective = body.get("objective") or {}
    product = objective.get("product") or {}
    url = (product.get("signup_url") or "").strip()
    policy = product.get("link_policy") or "none"
    sign_off = compact(sign_off_of(product))
    never_say = list(dict.fromkeys(p.strip().lower() for p in NEVER_SAY_DEFAULTS + (objective.get("never_say") or [])
                                   if p.strip()))
    problems = []
    for person in sample_people(reply):
        for e in person["emails"]:
            where = f"{person['name'] or person['company'] or 'a recipient'} (email {e['number']})"
            if e["state"] != "OK" or e["failure_codes"]:
                problems.append(f"{where}: the tool reports state '{e['state']}', issues {e['failure_codes']}")
                continue
            text = plain_text(e["body_html"])
            if not (e["subject"] or "").strip():
                problems.append(f"{where}: the subject is empty")
            if not text.strip():
                problems.append(f"{where}: the body is empty")
                continue
            if url:
                wanted = policy == "all" or (policy == "follow_ups" and (e["number"] or 1) > 1)
                there = url in text or url in (e["body_html"] or "")
                if wanted and not there:
                    problems.append(f"{where}: {LINK_MISSING} ({url}, link_policy {policy})")
                elif there and not wanted:
                    problems.append(f"{where}: the sign-up link should not be in this email (link_policy {policy})")
            if not compact(text).endswith(sign_off):
                problems.append(f"{where}: does not end with the sign-off '{sign_off_of(product)}'")
            fields = {"subject": e["subject"] or "", "preheader": e["preheader"] or "", "body": text}
            for field, value in fields.items():
                for phrase in never_say:
                    if phrase_pattern(phrase).search(value):
                        problems.append(f"{where}: never_say '{phrase}' in {field}")
    return problems


def sample_problems(reply: dict, body: dict, link: str = "") -> list[str]:
    """
    v2 samples (the reply says engine 'v2') -> v2_sample_problems. No engine field = v1, these checks:
    Our checks on every sample of a NEW-shape batch (code, no LLM). One readable line per problem, e.g.
    "Rahul (email 2): never_say 'guaranteed' in body". Empty = nothing found.
        never_say    NEVER_SAY_DEFAULTS + the request's never_say, whole phrases: subject, preheader AND body
        cold         no earlier-conversation wording (COLD_PHRASES): subject, preheader AND body
        CTA          the request's exact CTA question is in the BODY (case and spacing ignored)
        must_mention every phrase is in the BODY (case ignored)
        greeting     the BODY starts with 'Hi <first_name>,' (skipped only when the tool gave no first name)
        tool state   state exactly 'OK' (not PENDING / FAILED) and no failure_codes
        link         an own product's sign-up link (link) is in the body, written out or as a link
    """
    if reply.get("engine") == "v2":
        return v2_sample_problems(reply, body)
    objective = body.get("objective") or {}
    never_say = list(dict.fromkeys(p.strip().lower() for p in NEVER_SAY_DEFAULTS + (objective.get("never_say") or [])
                                   if p.strip()))
    problems = []
    for person in sample_people(reply):
        for e in person["emails"]:
            where = f"{person['name'] or person['company'] or 'a recipient'} (email {e['number']})"
            text = plain_text(e["body_html"])
            fields = {"subject": e["subject"] or "", "preheader": e["preheader"] or "", "body": text}
            for field, value in fields.items():
                for phrase in never_say:
                    if phrase_pattern(phrase).search(value):
                        problems.append(f"{where}: never_say '{phrase}' in {field}")
                for phrase in COLD_PHRASES:
                    if phrase_pattern(phrase).search(value):
                        problems.append(f"{where}: implies an earlier conversation ('{phrase}') in {field}")
            if link and link not in text and link not in (e["body_html"] or ""):
                problems.append(f"{where}: {LINK_MISSING} ({link})")
            if objective.get("cta") and compact(objective["cta"]) not in compact(text):
                problems.append(f"{where}: the call to action '{objective['cta']}' is missing")
            for phrase in objective.get("must_mention") or []:
                if phrase.strip() and phrase.strip().lower() not in text.lower():
                    problems.append(f"{where}: must mention '{phrase}'")
            if "{{" in text or "{{" in (e["subject"] or "") or "{{" in (e["preheader"] or ""):
                problems.append(f"{where}: a placeholder like '{{{{first_name}}}}' was left in")
            if person["name"] and not text.startswith(f"Hi {person['name']},"):
                problems.append(f"{where}: does not start with 'Hi {person['name']},'")
            if e["state"] != "OK" or e["failure_codes"]:
                problems.append(f"{where}: the tool reports state '{e['state']}', issues {e['failure_codes']}")
    return problems


# ================= STEP 1: LAUNCH =================

def send_launch(body: dict, wait_seconds: int = 20) -> tuple[int, dict]:
    """
    POST the launch request. 'pending' (audience not ready) -> the SAME request again, up to
    PENDING_RETRIES times. Same reference + same content is safe to resend (duplicate: true).
    """
    url = os.getenv("EMAIL_TOOL_URL")
    payload = with_sender(body)
    for attempt in range(1, PENDING_RETRIES + 1):
        status, reply = call_tool("POST", url, payload)
        if status >= 400:
            raise ToolError(f"Launch rejected ({status}): {without_password(json.dumps(reply))[:500]}")
        if reply.get("start_status") != "pending":
            break
        print(f"  Audience not ready yet (pending), sending the same request again in {wait_seconds}s "
              f"({attempt}/{PENDING_RETRIES})")
        time.sleep(wait_seconds)
    start = reply.get("start_status")
    if start in ("blocked", "failed", "pending") or not reply.get("campaign_id"):
        raise ToolError("Launch did not complete: "
                        + without_password(f"start_status={start}, error={reply.get('start_error')}"))
    if reply.get("mailbox_status") == "failed":
        # The account's earlier mailbox is used instead; the reason is kept with the reply.
        print("  WARNING: the mailbox could not be connected or updated: "
              + without_password(str(reply.get("mailbox_error"))))
    return status, reply


# ================= STEP 2: SAMPLES =================

def plain_text(body_html: str) -> str:
    """Readable text from HTML for printing."""
    text = re.sub(r"<br\s*/?>", "\n", body_html or "")
    text = re.sub(r"</p>", "\n\n", text)
    return html.unescape(re.sub(r"<[^>]+>", "", text)).strip()


# ================= STEP 3: APPROVE =================

APPROVE_MESSAGES = {
    "previews_incomplete": "Samples are still being written. Run 'samples' again, then approve.",
    "previews_failed": "The sample failed and cannot be approved. Check the campaign in the app.",
    "approval_stale": "The campaign settings changed after these samples were made. Review the new samples.",
    "preflight_failed": "Something blocks the start; see the reason above.",
    "samples_not_ready": "Samples are not ready yet. Run 'samples' again, then approve.",
    # 409s handled by asking again (email_tool.refusal -> SamplesChanged), named here for the messages
    "batch_not_latest": "These samples are no longer the latest version. Review the new samples.",
}


# ================= MANUAL TOOL: samples, the campaign from the LEDGER (--run <month> <task>) =================

def ledger_email_campaign(month: str, task_id: str) -> dict:
    """
    The email campaign of ONE task of THIS customer's run, from the ledger (never a data/ file): the task's
    finished 'launch' step (key = our reference; reply = campaign_id + workspace_id).
    Returns {"run_key", "task_id", "reference", "campaign_id", "workspace_id"}.
    """
    from orchestrator import check_month, find_run
    from state_store import current_customer, get_steps, get_tasks
    run = find_run(current_customer(), check_month(month))
    task = next((t for t in get_tasks(run["id"]) if t["task_id"] == task_id), None)
    if not task:
        raise ToolError(f"STOPPED: no task {task_id} in run {run['run_key']}.")
    if (task["agent"], task["output_type"]) != ("Email Agent", "emails"):
        raise ToolError(f"STOPPED: {task_id} is a {task['agent']} / {task['output_type']} task, not an email task.")
    launched = [s for s in get_steps(task["id"]) if s["step"] == "launch" and s["status"] == "done"
                and (s["response"] or {}).get("campaign_id")]
    if not launched:
        raise ToolError(f"STOPPED: {task_id} in run {run['run_key']} has no launched email campaign in the ledger yet.")
    row = launched[-1]
    return {"run_key": run["run_key"], "task_id": task_id, "reference": row["idempotency_key"],
            "campaign_id": row["response"]["campaign_id"], "workspace_id": row["response"]["workspace_id"]}


def run_samples(campaign: dict, sleep=time.sleep) -> dict:
    """READ-ONLY: wait up to SAMPLE_WAIT_SECONDS for the sample emails, then print them. Writes nothing."""
    print(f"Campaign {campaign['reference']} ({campaign['run_key']} {campaign['task_id']})")
    deadline = time.time() + SAMPLE_WAIT_SECONDS
    while True:
        status, reply = call_tool("GET", campaign_url(campaign, "samples"))
        if status >= 400:
            raise ToolError(f"Samples request rejected ({status}): {json.dumps(reply)[:500]}")
        samples_status = reply.get("samples_status")
        if samples_status != "generating" or time.time() > deadline:
            break
        print("  Samples still generating, checking again in 5s...")
        sleep(5)
    print(f"\nSamples status: {samples_status} | approval: {reply.get('approval_status')}"
          + (f" | batch {reply.get('batch_id')}" if samples_shape(reply) == "new" else "") + "\n")
    for person in sample_people(reply):
        for sample in person["emails"]:
            print(f"--- Email {sample['number']} | state {sample['state']} | for {who(person)} | "
                  f"fallback: {sample['fallback_used']} | issues: {sample['failure_codes']}")
            print(f"Subject: {sample['subject']}" + (f"\nPreheader: {sample['preheader']}" if sample["preheader"] else "") + "\n")
            print(plain_text(sample["body_html"]) + "\n")
    print("Approving happens only through the orchestrator: python orchestrator.py decisions, then answer "
          "the email_approve decision.")
    return reply


USAGE = ("Usage: python email_tool.py samples --run <YYYY-MM[-rN]> <task id>\n"
         "  e.g. python email_tool.py samples --run 2026-10-r5 T5\n"
         "  Campaigns are launched and approved only through the orchestrator (ledger + email_approve).")
MODES = {"samples": run_samples}


if __name__ == "__main__":
    from quickicp import run_cli

    def cli() -> None:
        """The command line; run_cli turns a network drop into one STOPPED line (--debug: traceback)."""
        args = sys.argv[1:]
        try:
            if len(args) != 4 or args[0] not in MODES or args[1] != "--run":
                raise ToolError(USAGE)
            MODES[args[0]](ledger_email_campaign(args[2], args[3]))
        except ToolError as error:
            print(error)
            sys.exit(1)

    run_cli(cli)
