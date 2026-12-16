"""
supabase_store.py
=================

Saves QuickICP results into Supabase, PER CUSTOMER, so they can be checked in real time
and one customer's data never mixes with another's.

FLOW (called by the QuickICP runners, which record every save in the ledger first)
----
    the accounts runner's passed companies
            │
            ▼
    save_companies(companies, customer)  ──► table: quickicp_revenueos_client_company_data
            │
            │  returns lookups for THIS customer: domain / linkedin / name  ->  company_id
            ▼
    the contacts runner's people (+ email + phone)
            │
            ▼
    save_people(people, lookups, customer) ──► table: quickicp_revenueos_client_people_data
                          (each person linked to their company via company_id)

CUSTOMER
--------
Every row has a 'customer' column (e.g. 'anvixa-ai-product'). The value is the FIXED key
CUSTOMER_KEY from .env, read by state_store.current_customer(); it is never derived from the
customer's display name, so a rename never splits one customer's data in two.
    - every new row is saved with the customer
    - duplicate checks only look at rows of the SAME customer
    - people are only linked to companies of the SAME customer
The same company or person may therefore exist once PER customer (the database enforces this:
unique (customer, website) and unique (customer, user_social)).

ORDER MATTERS
-------------
Companies must be saved first, because each person row needs the `id`
of its company row (people.company_id -> company.id).

HOW A PERSON IS LINKED TO A COMPANY
-----------------------------------
find_company_id() tries three ways, in this order, and stops at the first match:
    1. website domain        person "COMPANY URL"          vs company "website"
    2. company LinkedIn page person "COMPANY SOCIAL LINK"  vs company "linkedin"
    3. company name          person "COMPANY NAME"         vs company "company_name"
Why three: the same company can use different websites
(e.g. Maruti Suzuki: maruti.co.in for the company, marutisuzuki.com for its people).
The lookups it searches only contain the current customer's companies.

DUPLICATES
----------
    - companies are matched by cleaned website domain (e.g. "cipla.com") within the customer
    - people are matched by LinkedIn profile URL (USER SOCIAL) within the customer
Running the script twice inserts nothing new the second time. If a duplicate ever slipped
through, the database's unique rules would refuse the insert (an error, never a silent copy).

REPAIR OF EARLIER ROWS
----------------------
If a person was saved earlier with an EMPTY company_id, email or phone_number, and a value is now
known (same customer), only those empty fields are filled. A saved value is NEVER overwritten.

PHONE TYPE
----------
phone_type(number) -> 'mobile' | 'landline' | 'unknown' (Indian mobiles: 10 digits starting 6-9
after +91). Code rule; the calls runner uses it to skip landlines. Not stored in the table.

HOW TO RUN
----------
    Saving happens only inside the runners. The old 'save' command (data/ files -> Supabase, outside
    the ledger) is in archive/legacy/supabase_store_cli.py.
    python supabase_store.py check             READ-ONLY: how many companies/people in the old pipeline files
                                               (companies_passed.json, quickicp_phones_raw.json) are new
                                               vs already saved for this customer. Writes nothing.
    python supabase_store.py separation-test   writes 1 company + 1 person for a 'selftest-<time>' customer,
                                               checks the real customer never sees them (also through
                                               email_tool.py and quickhowl.py), then deletes them by id.

REQUIRED IN .env
----------------
    SUPABASE_URL=https://<project-id>.supabase.co
    SUPABASE_KEY=<service_role key>     # full access: never share or commit
    CUSTOMER_KEY=anvixa-ai-product      # fixed per customer; never change it for an existing customer

COMMON PROBLEMS (debugging guide)
---------------------------------
    "Invalid API key" / 401             -> SUPABASE_KEY wrong or missing in .env
    "relation ... does not exist"       -> table name typo, or table not created yet
    "column ... customer does not exist"-> sql/002_proposal_quickicp_customer.sql not run
    "STOPPED: CUSTOMER_KEY is missing"  -> add CUSTOMER_KEY=<key> to .env
    "duplicate key ... customer_website"-> a company with this website is already saved for this
                                           customer but the code did not see it; compare
                                           clean_domain() of both values
    "null value in column company_name" -> a company record has no COMPANY field
    "No company match for ..." printed  -> none of the three ways matched IN THIS CUSTOMER; compare
                                           the printed domain and company name with the company
                                           table, filtered on this customer
    Wrong company linked to a person    -> two companies share a normalised name; check
                                           clean_name() stop words
    Separation test left rows behind    -> delete rows whose customer starts with 'selftest-'
"""

import os
import re
import sys
from datetime import datetime, timezone

from dotenv import load_dotenv
from supabase import create_client

# clean_domain: turns "https://www.Cipla.com/" into "cipla.com"
# load_json:    reads a JSON file from disk
from quickicp import ToolError, clean_domain, load_json
# check_customer_key / current_customer: the fixed customer key (CUSTOMER_KEY in .env)
from state_store import check_customer_key, current_customer

load_dotenv()

# Table names exactly as created in Supabase. Change here if the developer renames them.
COMPANY_TABLE = "quickicp_revenueos_client_company_data"
PEOPLE_TABLE = "quickicp_revenueos_client_people_data"

PEOPLE_FILE = "data/quickicp_phones_raw.json"           # read by the read-only 'check' only
PASSED_COMPANIES_FILE = "data/companies_passed.json"   # read by the read-only 'check' only

# Words removed from company names before matching, so
# "Maruti Suzuki India Limited" and "Maruti Suzuki" are treated as the same company.
from company_match import NAME_STOP_WORDS  # noqa: E402 -- one list, shared with the company match

# Separation test rows always use a customer starting with this, and only those are ever deleted.
SELFTEST_PREFIX = "selftest-"

# One connection to the Supabase project, reused by every function below.
db = create_client(os.getenv("SUPABASE_URL"), os.getenv("SUPABASE_KEY"))


# ================= CLEANING HELPERS =================

def clean_linkedin(url: str | None) -> str:
    """
    Normalise a LinkedIn URL so different spellings of the same page match.

    "https://www.linkedin.com/company/Cipla/" -> "linkedin.com/company/cipla"
    Returns "" if the URL is missing.
    """
    if not url:
        return ""
    url = url.strip().lower()
    url = re.sub(r"^https?://", "", url)   # remove http:// or https://
    url = re.sub(r"^www\.", "", url)       # remove leading www.
    return url.rstrip("/")                 # remove trailing slash


def clean_name(name: str | None) -> str:
    """
    Normalise a company name so small differences don't block a match.

    "Maruti Suzuki India Limited" -> "maruti suzuki"
    Lowercases, replaces punctuation with spaces, and removes NAME_STOP_WORDS.
    Returns "" if the name is missing.
    """
    if not name:
        return ""
    name = re.sub(r"[^a-z0-9 ]", " ", name.lower())   # keep only letters, digits, spaces
    return " ".join(word for word in name.split() if word not in NAME_STOP_WORDS)


# ================= COMPANY LOOKUPS =================

def company_lookups(customer: str) -> dict[str, dict[str, int]]:
    """
    Read every saved company OF THIS CUSTOMER and build three lookups to its row id.

    Returns:
        {
            "domain":   {"cipla.com": 12, ...},
            "linkedin": {"linkedin.com/company/cipla": 12, ...},
            "name":     {"cipla": 12, ...},
        }

    Used to:
        1. Skip companies that are already saved for this customer (by domain).
        2. Link each person to their company (by domain, LinkedIn or name), within this customer.
    """
    check_customer_key(customer)
    rows = (db.table(COMPANY_TABLE).select("id, website, linkedin, company_name")
              .eq("customer", customer).execute().data)

    lookups = {"domain": {}, "linkedin": {}, "name": {}}
    for row in rows:
        if row["website"]:
            lookups["domain"][clean_domain(row["website"])] = row["id"]
        if row["linkedin"]:
            lookups["linkedin"][clean_linkedin(row["linkedin"])] = row["id"]
        if row["company_name"]:
            lookups["name"][clean_name(row["company_name"])] = row["id"]
    return lookups


def find_company_id(person: dict, lookups: dict[str, dict[str, int]]) -> int | None:
    """
    Find a person's company row id, trying three ways in order:

        1. company website domain   (person "COMPANY URL")
        2. company LinkedIn page    (person "COMPANY SOCIAL LINK")
        3. normalised company name  (person "COMPANY NAME")

    Returns the company id from the first way that matches, or None if none do.
    The lookups come from company_lookups(customer), so only that customer's companies match.
    """
    domain = clean_domain(person.get("COMPANY URL"))
    if domain in lookups["domain"]:
        return lookups["domain"][domain]

    linkedin = clean_linkedin(person.get("COMPANY SOCIAL LINK"))
    if linkedin in lookups["linkedin"]:
        return lookups["linkedin"][linkedin]

    name = clean_name(person.get("COMPANY NAME"))
    if name in lookups["name"]:
        return lookups["name"][name]

    return None


def saved_people(customer: str) -> dict[str, dict]:
    """Everyone already saved FOR THIS CUSTOMER, keyed by LinkedIn profile URL."""
    check_customer_key(customer)
    rows = (db.table(PEOPLE_TABLE).select("id, user_social, company_id, email, phone_number, own_company_name, "
                                          "own_company_domain, company_match")
              .eq("customer", customer).execute().data)
    return {row["user_social"]: row for row in rows if row["user_social"]}


def phone_type(phone: str | None) -> str:
    """
    'mobile', 'landline' or 'unknown' for an Indian number (code rule, used by the calls runner).
        +91 98113 00501 -> mobile   (10 digits after +91, first digit 6-9)
        +91 11 2614 2451 -> landline (first digit 0-5 after +91, or a number starting with 0)
    """
    digits = re.sub(r"\D", "", phone or "")
    if len(digits) == 12 and digits.startswith("91"):
        national = digits[2:]
    elif len(digits) == 10:
        national = digits
    elif len(digits) == 11 and digits.startswith("0"):
        return "landline"
    else:
        return "unknown"
    return "mobile" if national[0] in "6789" else "landline"


def _indian_numbers(raw: str | None) -> list[str]:
    """Every Indian number in a phone field, as +91XXXXXXXXXX, in order. The phone finder can return a comma list
    ('1 203-788-9050, 91 90612 42125, ...'): parts split on , ; / |; a '+1' / '1 ' part is a US number, never Indian."""
    numbers = []
    for part in re.split(r"[,;/|]", raw or ""):
        part = part.strip()
        if part.startswith(("+1", "1 ")):
            continue
        digits = re.sub(r"\D", "", part)
        if len(digits) == 11 and digits.startswith("0"):
            digits = digits[1:]
        if len(digits) == 10:
            digits = "91" + digits
        if len(digits) == 12 and digits.startswith("91"):
            numbers.append("+" + digits)
    return numbers


def indian_mobile(raw: str | None) -> str | None:
    """The first Indian mobile in a phone field ('+91' + 10 digits starting 6-9), else None. WhatsApp sends only to it."""
    return next((n for n in _indian_numbers(raw) if phone_type(n) == "mobile"), None)


def save_phone(raw: str | None) -> str | None:
    """The one number stored for a person: the first Indian mobile, else the first Indian landline (AI calls dial
    landlines), else None."""
    numbers = _indian_numbers(raw)
    return indian_mobile(raw) or (numbers[0] if numbers else None)


# ================= SAVE COMPANIES =================

def save_companies(companies: list[dict], customer: str) -> dict[str, dict[str, int]]:
    """
    Insert new companies for this customer into the company table.

    Args:
        companies: raw company records from QuickICP company search
                   (keys: COMPANY, WEBSITE, LOCATION, INDUSTRY, HEADCOUNT, PHONE, LINKEDIN)
        customer:  the customer key, e.g. current_customer() -> 'anvixa-ai-product'

    Skips a company if:
        - it has no website (we can't de-duplicate it reliably without one)
        - its domain is already saved for this customer (earlier run)
        - its domain appeared earlier in this same list (duplicate inside the batch)

    Returns:
        The fresh lookups for this customer (domain / linkedin / name -> company_id),
        including the companies just inserted.
    """
    existing = company_lookups(customer)["domain"]   # domains already saved for this customer
    new_rows = []
    seen = set()                                     # domains already added in this run

    for company in companies:
        domain = clean_domain(company.get("WEBSITE"))
        if not domain or domain in existing or domain in seen:
            continue
        seen.add(domain)

        # Map QuickICP field names (right) to table column names (left).
        new_rows.append({
            "customer": customer,
            "company_name": company.get("COMPANY"),
            "website": domain,                     # stored cleaned, e.g. "cipla.com"
            "location": company.get("LOCATION"),
            "industry": company.get("INDUSTRY"),
            "headcount": company.get("HEADCOUNT"),
            "phone": company.get("PHONE"),
            "linkedin": company.get("LINKEDIN"),
        })

    # One insert call for all new rows (faster than one call per company).
    if new_rows:
        db.table(COMPANY_TABLE).insert(new_rows).execute()

    print(f"Customer {customer}: companies {len(new_rows)} inserted, "
          f"{len(companies) - len(new_rows)} skipped (already saved for this customer, or no website)")

    # Read again so the lookups include the ids Supabase just created.
    return company_lookups(customer)


# ================= SAVE PEOPLE =================

def own_company(person: dict) -> dict:
    """The person's OWN company as QuickICP gave it, and the judge's match with our record (empty = left out)."""
    values = {"own_company_name": (person.get("COMPANY NAME") or "").strip() or None,
              "own_company_domain": clean_domain(person.get("COMPANY URL")) or None,
              "company_match": person.get("_company_match")}
    return {column: value for column, value in values.items() if value}


def company_names() -> list[str]:
    """Every company name in our company table (all customers: word counts only, for company_match.generic_words).
    Paged: a select returns at most 1000 rows."""
    names, start = [], 0
    while True:
        rows = db.table(COMPANY_TABLE).select("company_name").order("id").range(start, start + 999).execute().data
        names += [r["company_name"] for r in rows if r.get("company_name")]
        if len(rows) < 1000:
            return names
        start += 1000


def flag_website_other_firm(customer: str, flags: dict[int, str]) -> None:
    """Mark our company rows whose website belongs to another firm (never searched again). Fill-empty only."""
    check_customer_key(customer)
    for company_id, firm in flags.items():
        (db.table(COMPANY_TABLE).update({"website_other_firm": firm[:200]})
           .eq("id", company_id).eq("customer", customer).is_("website_other_firm", "null").execute())
        print(f"  Company {company_id}: its website belongs to '{firm}'; it will not be searched again.")


def save_people(people: list[dict], lookups: dict[str, dict[str, int]], customer: str) -> None:
    """
    Insert new people for this customer into the people table, each linked to their company.

    Args:
        people:   records from QuickICP people + email + phone search
                  (keys: FULL NAME, USER SOCIAL, JOB POSITION, COUNTRY, LOCATION,
                   INDUSTRY, COMPANY URL, COMPANY SOCIAL LINK, COMPANY NAME, email, phone)
        lookups:  company lookups returned by save_companies() for the SAME customer
        customer: the customer key, e.g. 'anvixa-ai-product'

    For each person:
        - Not saved yet for this customer -> insert, with company_id from find_company_id()
        - Saved, some fields empty        -> fill ONLY the empty company_id / email / phone_number
        - Saved, nothing to fill          -> skip (a saved value is never overwritten)

    People whose company still can't be found are saved with company_id = None
    and printed, so the mismatch can be checked.
    """
    existing = saved_people(customer)

    new_rows = []
    fixed = 0        # existing people whose missing company_id was filled in
    no_company = 0   # new people saved without a company

    for person in people:
        social = person.get("USER SOCIAL")
        company_id = find_company_id(person, lookups)

        if social in existing:
            saved = existing[social]
            # Repair: fill ONLY empty fields (company link, email, phone); never overwrite a saved value.
            updates = {}
            if saved["company_id"] is None and company_id is not None:
                updates["company_id"] = company_id
            if not saved.get("email") and person.get("email"):
                updates["email"] = person["email"]
            if not saved.get("phone_number") and save_phone(person.get("phone")):
                updates["phone_number"] = save_phone(person.get("phone"))
            for column, value in own_company(person).items():
                if not saved.get(column) and value:
                    updates[column] = value
            if updates:
                (db.table(PEOPLE_TABLE).update(updates)
                   .eq("id", saved["id"]).eq("customer", customer).execute())
                fixed += 1
            continue

        if company_id is None:
            no_company += 1
            # Debug line: shows exactly what failed to match.
            print(f"  No company match for {person.get('FULL NAME')} "
                  f"(domain: '{clean_domain(person.get('COMPANY URL'))}', "
                  f"company: '{person.get('COMPANY NAME')}')")

        # Map QuickICP field names (right) to table column names (left).
        new_rows.append({
            "customer": customer,
            "full_name": person.get("FULL NAME"),
            "user_social": social,
            "job_position": person.get("JOB POSITION"),
            "country": person.get("COUNTRY"),
            "location": person.get("LOCATION"),
            "industry": person.get("INDUSTRY"),
            "company_id": company_id,
            "email": person.get("email"),          # added by the email finder
            "phone_number": save_phone(person.get("phone")),   # from the phone finder: one Indian number or None
            **own_company(person),
        })

    # One insert call for all new rows.
    if new_rows:
        db.table(PEOPLE_TABLE).insert(new_rows).execute()

    print(f"Customer {customer}: people {len(new_rows)} inserted, {fixed} existing filled in (empty fields only), "
          f"{no_company} without a matching company")


# ================= READ-ONLY CHECK =================

def check_save(customer: str) -> None:
    """
    READ-ONLY. For the pipeline's files, show what a save would do for this customer.
    Writes nothing.
    """
    companies = load_json(PASSED_COMPANIES_FILE)
    people = load_json(PEOPLE_FILE)
    lookups = company_lookups(customer)
    saved = saved_people(customer)

    domains = {clean_domain(c.get("WEBSITE")) for c in companies if c.get("WEBSITE")}
    new_domains = domains - set(lookups["domain"])
    new_people = [p for p in people if p.get("USER SOCIAL") not in saved]
    no_link = [p for p in new_people
               if find_company_id(p, lookups) is None and clean_domain(p.get("COMPANY URL")) not in new_domains]

    print(f"Customer: {customer} (from CUSTOMER_KEY)")
    print(f"Already saved for this customer: {len(lookups['domain'])} companies, {len(saved)} people")
    print(f"{PASSED_COMPANIES_FILE}: {len(domains)} companies -> {len(new_domains)} new, "
          f"{len(domains) - len(new_domains)} already saved, "
          f"{len(companies) - len([c for c in companies if c.get('WEBSITE')])} without website (skipped)")
    print(f"{PEOPLE_FILE}: {len(people)} people -> {len(new_people)} new, "
          f"{len(people) - len(new_people)} already saved, {len(no_link)} new without a company match")
    print("Nothing was written.")


# ================= CRM FEEDBACK (what humans did in the CRM) =================
#
# The CRM exposes its own working progress back to us through read-only views
# public.crm_feed_contacts and public.crm_feed_deals (CRM migration 020_crm_feed_views.sql), the
# reverse of the brain_feed_* views the CRM reads from us. They are keyed by the same `customer`
# key and carry each contact's quickicp person id, and only the service_role key may read them --
# so we read them with db (the service_role client) exactly like our own tables.
#
# A contact is "already handled by the CRM / a human" -- so the brain must NOT cold-call or email
# it again -- when:
#   - it is in an OPEN or WON deal (someone is actively working it, or it is already won), or
#   - its lifecycle has moved past cold (engaged / qualified / customer).
# A lost / nurture / discarded deal is NOT a reason to skip (the brain may still nurture it), and a
# do_not_contact status is already handled by the suppression feed, so neither is read here.
#
# Fail-open: ANY error reading the feed returns an empty set, so a feed problem never blocks or
# changes a run -- the worst case is the brain's existing behaviour (it may re-contact a handled lead).

CRM_HANDLED_LIFECYCLE = {"engaged", "qualified", "customer"}
CRM_HANDLED_DEAL_OUTCOMES = {"open", "won"}


def quickicp_ids_of(external_ids) -> list[int]:
    """The quickicp person ids inside a crm_feed external_ids array (other sources are ignored)."""
    ids = []
    for ref in external_ids or []:
        if isinstance(ref, dict) and ref.get("source") == "quickicp":
            value = str(ref.get("externalId") or "").strip()
            if value.isdigit():
                ids.append(int(value))
    return ids


def people_industries(person_ids: list[int]) -> dict[int, str]:
    """QuickICP people -> their company's industry ('unknown' when empty). Read-only; brain_memory's rates."""
    out = {}
    for i in range(0, len(person_ids), 500):
        rows = (db.table(PEOPLE_TABLE).select(f"id, {COMPANY_TABLE}(industry)")
                .in_("id", person_ids[i:i + 500]).execute().data)
        out.update({r["id"]: ((r.get(COMPANY_TABLE) or {}).get("industry") or "unknown") for r in rows})
    return out


def run_customers() -> list[str]:
    """Every customer with a brain run, selftest customers left out. Read-only."""
    rows = db.table("brain_customer_runs").select("customer").execute().data or []
    return sorted({r["customer"] for r in rows if not r["customer"].startswith("selftest-")})


def crm_handled_quickicp_ids(customer: str) -> set[int]:
    """
    The quickicp people ids a human / the CRM has already handled for THIS customer, read from the
    CRM feedback views (crm_feed_contacts + crm_feed_deals). The calls and email runners drop these
    from their target list, so the brain never re-contacts a lead someone is already working.
    Empty set on ANY error (fail-open: a feed problem never changes a run).
    """
    # Selftest customers have no CRM side; skip the read so the offline selftest stays offline.
    if not customer or customer.startswith(SELFTEST_PREFIX):
        return set()
    handled: set[int] = set()
    try:
        contacts = (db.table("crm_feed_contacts")
                      .select("lifecycle_stage, external_ids")
                      .eq("customer", customer).execute().data) or []
        for row in contacts:
            if row.get("lifecycle_stage") in CRM_HANDLED_LIFECYCLE:
                handled.update(quickicp_ids_of(row.get("external_ids")))
        deals = (db.table("crm_feed_deals")
                   .select("outcome, contact_external_ids")
                   .eq("customer", customer).execute().data) or []
        for row in deals:
            if row.get("outcome") in CRM_HANDLED_DEAL_OUTCOMES:
                handled.update(quickicp_ids_of(row.get("contact_external_ids")))
    except Exception as error:   # noqa: BLE001 -- optional feed; must never break a run
        from orch import brain_log
        brain_log.write("WARNING", f"crm feedback: could not read the CRM feed for {customer}", error=error)
        return set()
    return handled


def crm_dnc(customer: str) -> list[dict]:
    """
    The CRM's do-not-contact list for THIS customer (view brain_dnc, CRM migration 027): one row per block,
    {quickicp_person_id, email, phone_e164, scope: all | email | phone | whatsapp, reason}.
    FAIL-CLOSED, unlike crm_handled_quickicp_ids: any read error RAISES, so the caller waits instead of launching
    blind. Selftest customers have no CRM side: an empty list.
    """
    if not customer or customer.startswith(SELFTEST_PREFIX):
        return []
    return (db.table("brain_dnc").select("quickicp_person_id, email, phone_e164, scope, reason")
              .eq("customer", customer).execute().data) or []


def crm_recent_contacts(customer: str, since: str) -> list[dict]:
    """
    Every lead the brain's campaigns reached for THIS customer since `since` (ISO), any channel (view brain_results_lead,
    migration 027): {run_key, task_id, quickicp_person_id}. For the 90-day cooldown (runner_kit.recently_contacted).
    FAIL-CLOSED like crm_dnc: any read error RAISES. Selftest customers have no CRM side: an empty list.
    """
    if not customer or customer.startswith(SELFTEST_PREFIX):
        return []
    return (db.table("brain_results_lead").select("run_key, task_id, quickicp_person_id")
              .eq("customer", customer).gte("first_at", since).execute().data) or []


def people_contact_points(customer: str, ids: list[int]) -> dict[int, dict]:
    """
    {person id: {email, phone}} of THIS customer's QuickICP people (for the cooldown's email / phone match).
    Any read error RAISES (the caller waits). Selftest customers: {} (offline).
    """
    if not customer or customer.startswith(SELFTEST_PREFIX) or not ids:
        return {}
    out = {}
    for start in range(0, len(ids), 200):                         # keep each request URL short
        rows = (db.table(PEOPLE_TABLE).select("id, email, phone_number").eq("customer", customer)
                  .in_("id", ids[start:start + 200]).execute().data) or []
        out.update({int(r["id"]): {"email": r.get("email"), "phone": r.get("phone_number")} for r in rows})
    return out


def crm_results(customer: str, channel: str, campaign_ref: str) -> tuple[dict | None, list[dict]]:
    """
    One campaign's real results from the CRM (views brain_results_campaign / brain_results_lead, migration 027):
    (counts or None when the CRM has no row yet, the leads). Any read error RAISES (the monitor then waits).
    """
    counts = (db.table("brain_results_campaign").select("*").eq("customer", customer).eq("channel", channel)
                .eq("campaign_ref", campaign_ref).execute().data) or []
    leads = (db.table("brain_results_lead")
               .select("contact_id, quickicp_person_id, delivered, opened, replied, bounced, opted_out, answered, "
                       "interested, meeting, deal, won, replied_at, reply_text, call_outcome")
               .eq("customer", customer).eq("channel", channel).eq("campaign_ref", campaign_ref).execute().data) or []
    return (counts[0] if counts else None), leads


def auto_approve_seconds(customer: str):
    """
    This project's "auto-approve gates after N seconds" (revenueos_projects.auto_approve_seconds,
    set in the platform), or None when it is off / unknown. When set to a positive number, the run loop
    auto-answers routine gate decisions older than that (orch/run.py, auto_resolve_overdue).
    Fail-open: ANY error, or a selftest customer, returns None, so the default behaviour (always ask a
    person) is never changed by a read problem.
    """
    if not customer or customer.startswith(SELFTEST_PREFIX):
        return None
    try:
        rows = (db.table("revenueos_projects").select("auto_approve_seconds")
                  .eq("brain_customer_key", customer).limit(1).execute().data) or []
        value = rows[0].get("auto_approve_seconds") if rows else None
        return int(value) if isinstance(value, (int, float)) and int(value) > 0 else None
    except Exception as error:   # noqa: BLE001 -- optional setting; must never break a run
        from orch import brain_log
        brain_log.write("WARNING", f"auto-approve: could not read the setting for {customer}", error=error)
        return None


def _looks_like_url(value: str) -> bool:
    s = (value or "").lower()
    return "http" in s or "www." in s or any(tld in s for tld in (".com", ".in", ".ai", ".io", ".net", ".org", ".co"))


def customer_website(customer: str) -> str | None:
    """
    The customer's own website, from their Discovery checklist ("What is your official company website URL?",
    revenueos_checklist_items). Used for the WhatsApp message CTA. Returns the URL answer, or None when it is
    not filled in. Fail-open: ANY error, or a selftest customer, returns None (no website in the CTA).
    """
    if not customer or customer.startswith(SELFTEST_PREFIX):
        return None
    try:
        projects = (db.table("revenueos_projects").select("id")
                      .eq("brain_customer_key", customer).limit(1).execute().data) or []
        project_id = projects[0].get("id") if projects else None
        if not project_id:
            return None
        checklists = (db.table("revenueos_checklists").select("id")
                        .eq("project_id", project_id).limit(1).execute().data) or []
        checklist_id = checklists[0].get("id") if checklists else None
        if not checklist_id:
            return None
        items = (db.table("revenueos_checklist_items").select("question, answer")
                   .eq("checklist_id", checklist_id).execute().data) or []
        for item in items:
            question = (item.get("question") or "").lower()
            answer = (item.get("answer") or "").strip()
            if "website" in question and answer and _looks_like_url(answer):
                return answer
        return None
    except Exception as error:   # noqa: BLE001 -- optional; must never break a run
        from orch import brain_log
        brain_log.write("WARNING", f"whatsapp: could not read the website for {customer}", error=error)
        return None


def customer_profile(customer: str) -> dict:
    """
    The customer's business profile from their Discovery checklist, for the structured WhatsApp message:
    company_name, products, location, phone, email, website. Missing fields are simply absent. Fail-open:
    ANY error, or a selftest customer, returns {} (the message is then built from whatever is present).
    """
    if not customer or customer.startswith(SELFTEST_PREFIX):
        return {}
    try:
        projects = (db.table("revenueos_projects").select("id, customer_name, customer_email")
                      .eq("brain_customer_key", customer).limit(1).execute().data) or []
        if not projects:
            return {}
        project = projects[0]
        profile = {"company_name": project.get("customer_name"), "email": project.get("customer_email")}
        checklists = (db.table("revenueos_checklists").select("id")
                        .eq("project_id", project["id"]).limit(1).execute().data) or []
        if checklists:
            items = (db.table("revenueos_checklist_items").select("question, answer")
                       .eq("checklist_id", checklists[0]["id"]).execute().data) or []

            def find(*keywords, url=False, email=False):
                for item in items:
                    question = (item.get("question") or "").lower()
                    answer = (item.get("answer") or "").strip()
                    if answer and all(k in question for k in keywords):
                        if url and not _looks_like_url(answer):
                            continue
                        if email and "@" not in answer:
                            continue
                        return answer
                return None

            profile["company_name"] = find("legal name") or profile.get("company_name")
            profile["products"] = find("products")
            profile["location"] = find("head office") or find("location")
            profile["website"] = find("website", url=True)
            profile["phone"] = find("phone") or find("contact number") or find("mobile")
            email = find("email", email=True)
            if email:
                profile["email"] = email
        return {key: value for key, value in profile.items() if value}
    except Exception as error:   # noqa: BLE001 -- optional; must never break a run
        from orch import brain_log
        brain_log.write("WARNING", f"whatsapp: could not read the profile for {customer}", error=error)
        return {}


def whatsapp_draft_references(customer: str) -> list[str]:
    """
    References of this customer's DRAFT WhatsApp campaigns (synced whatsapp_campaigns). The WhatsApp runner
    cancels the drafts it is superseding so unapproved drafts do not pile up. Fail-open: [] on any error or
    a selftest customer.
    """
    if not customer or customer.startswith(SELFTEST_PREFIX):
        return []
    try:
        rows = (db.table("whatsapp_campaigns").select("reference")
                  .eq("client_reference", customer).eq("status", "draft").execute().data) or []
        return [row["reference"] for row in rows if row.get("reference")]
    except Exception as error:   # noqa: BLE001 -- cleanup helper; must never break a run
        from orch import brain_log
        brain_log.write("WARNING", f"whatsapp: could not list drafts for {customer}", error=error)
        return []


def agent_voice(customer: str):
    """
    This project's chosen AI calling voice (revenueos_brain_accounts, set in the platform), or None when
    it is unset / unknown. Returns {"voice_id", "language", "name", "gender"} when set; quickhowl.build_request
    then uses it instead of the default agent voice (the name, gender and language make the agent's script
    match the voice's persona). Fail-open: ANY error, or a selftest customer, returns None, so the default
    voice is kept on a read problem.
    """
    if not customer or customer.startswith(SELFTEST_PREFIX):
        return None
    try:
        projects = (db.table("revenueos_projects").select("id")
                      .eq("brain_customer_key", customer).limit(1).execute().data) or []
        project_id = projects[0].get("id") if projects else None
        if not project_id:
            return None
        rows = (db.table("revenueos_brain_accounts")
                  .select("calls_voice_id, calls_language, calls_voice_name, calls_voice_gender")
                  .eq("project_id", project_id).limit(1).execute().data) or []
        row = rows[0] if rows else {}
        voice_id = (row.get("calls_voice_id") or "").strip()
        if not voice_id:
            return None
        return {"voice_id": voice_id,
                "language": (row.get("calls_language") or "").strip(),
                "name": (row.get("calls_voice_name") or "").strip(),
                "gender": (row.get("calls_voice_gender") or "").strip()}
    except Exception as error:   # noqa: BLE001 -- optional setting; must never break a run
        from orch import brain_log
        brain_log.write("WARNING", f"agent voice: could not read the setting for {customer}", error=error)
        return None


def agent_script(customer: str):
    """
    This project's EDITED call script (revenueos_brain_accounts.calls_welcome_message / calls_system_prompt,
    set in the platform), or None when it is unset / unknown. Returns {"welcome_message", "system_prompt",
    "language"} when both texts are set; quickhowl.build_request then uses them instead of writing the script
    with the LLM (after the same "no internal words" safety check). "language" is the language the edit was
    written for, so the caller can ignore it if the project's voice language has since changed. Fail-open:
    ANY error, or a selftest customer, returns None, so the auto-written script is kept on a read problem.
    """
    if not customer or customer.startswith(SELFTEST_PREFIX):
        return None
    try:
        projects = (db.table("revenueos_projects").select("id")
                      .eq("brain_customer_key", customer).limit(1).execute().data) or []
        project_id = projects[0].get("id") if projects else None
        if not project_id:
            return None
        rows = (db.table("revenueos_brain_accounts")
                  .select("calls_welcome_message, calls_system_prompt, calls_script_language")
                  .eq("project_id", project_id).limit(1).execute().data) or []
        row = rows[0] if rows else {}
        welcome = (row.get("calls_welcome_message") or "").strip()
        system = (row.get("calls_system_prompt") or "").strip()
        if not welcome or not system:
            return None
        return {"welcome_message": welcome, "system_prompt": system,
                "language": (row.get("calls_script_language") or "").strip()}
    except Exception as error:   # noqa: BLE001 -- optional setting; must never break a run
        from orch import brain_log
        brain_log.write("WARNING", f"agent script: could not read the setting for {customer}", error=error)
        return None


# ================= SEPARATION TEST (selftest-* customer only) =================

def expect(label: str, condition: bool) -> None:
    """Print PASS, or stop the test with the label."""
    if not condition:
        raise AssertionError(label)
    print(f"  PASS  {label}")


def delete_selftest_rows(customer: str) -> int:
    """
    Delete every row of a selftest-* customer, by id (people first, then companies).
    Refuses any customer that does not start with 'selftest-'. Returns how many rows were deleted.
    """
    if not customer.startswith(SELFTEST_PREFIX):
        raise ToolError(f"STOPPED: refusing to delete rows of customer '{customer}': only {SELFTEST_PREFIX}*.")
    deleted = 0
    for table in (PEOPLE_TABLE, COMPANY_TABLE):
        for row in db.table(table).select("id").eq("customer", customer).execute().data:
            deleted += len(db.table(table).delete().eq("id", row["id"]).eq("customer", customer).execute().data)
    return deleted


def separation_test() -> bool:
    """
    Save 1 company + 1 person for a 'selftest-<time>' customer, using a website and LinkedIn URL that
    the real customer already has, then check the two customers never see each other's rows
    (here and in email_tool.py / quickhowl.py). The test rows are deleted at the end, even on failure.
    """
    real = current_customer()
    test = SELFTEST_PREFIX + datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-%f")
    print(f"Separation test: real customer '{real}', test customer '{test}'")

    real_company = (db.table(COMPANY_TABLE).select("id, website, company_name")
                      .eq("customer", real).neq("website", "").order("id").limit(1).execute().data)
    real_person = (db.table(PEOPLE_TABLE).select("id, user_social, full_name")
                     .eq("customer", real).order("id").limit(1).execute().data)
    if not real_company or not real_person:
        print(f"STOPPED: customer '{real}' needs at least 1 saved company and 1 person for this test.")
        return False
    real_company, real_person = real_company[0], real_person[0]
    website, social = real_company["website"], real_person["user_social"]
    real_before = (len(company_lookups(real)["domain"]), len(saved_people(real)))

    ok = False
    try:
        lookups = save_companies([{"COMPANY": "Selftest Company", "WEBSITE": website}], test)
        test_company_id = lookups["domain"].get(website)
        expect("same website saved once more, for the test customer only",
               test_company_id is not None and test_company_id != real_company["id"])

        save_people([{"FULL NAME": "Selftest Person", "USER SOCIAL": social, "COMPANY URL": website}], lookups, test)
        test_person = saved_people(test).get(social)
        expect("same person saved once more, for the test customer only",
               test_person is not None and test_person["id"] != real_person["id"])
        expect("test person linked to the TEST customer's company", test_person["company_id"] == test_company_id)

        expect("saving again inserts nothing (duplicates checked within the customer)",
               save_companies([{"COMPANY": "Selftest Company", "WEBSITE": website}], test)["domain"] == lookups["domain"]
               and len(saved_people(test)) == 1)
        save_people([{"FULL NAME": "Selftest Person", "USER SOCIAL": social, "COMPANY URL": website}], lookups, test)
        expect("people count for test customer still 1", len(saved_people(test)) == 1)

        expect("real customer still links the website to its OWN company",
               company_lookups(real)["domain"].get(website) == real_company["id"])
        expect("real customer's counts unchanged",
               (len(company_lookups(real)["domain"]), len(saved_people(real))) == real_before)
        expect("test customer sees only its own rows",
               len(company_lookups(test)["domain"]) == 1 and len(saved_people(test)) == 1)

        # The two readers used by the tools (no tool is called, only their Supabase reads).
        from email_tool import fetch_people
        from quickhowl import supabase_people
        email_rows = fetch_people([social])
        expect("email_tool.fetch_people returns only the real customer's person",
               len(email_rows) == 1 and email_rows[0]["id"] == real_person["id"]
               and email_rows[0]["company"].get("customer") in (None, real))
        call_rows = supabase_people([social])
        expect("quickhowl.supabase_people returns only the real customer's person",
               len(call_rows) == 1 and call_rows[0]["id"] == real_person["id"]
               and call_rows[0]["company"].get("customer") in (None, real))
        ok = True
    except AssertionError as error:
        print(f"  FAIL  {error}")
    finally:
        deleted = delete_selftest_rows(test)
        left = (len(db.table(COMPANY_TABLE).select("id").eq("customer", test).execute().data)
                + len(db.table(PEOPLE_TABLE).select("id").eq("customer", test).execute().data))
        print(f"  {'PASS' if left == 0 else 'FAIL'}  cleanup: {deleted} test rows deleted by id, {left} left")

    passed = ok and left == 0
    print("SEPARATION TEST OK" if passed else "SEPARATION TEST FAILED")
    return passed


# ================= RUN =================

if __name__ == "__main__":
    from quickicp import run_cli

    def cli() -> None:
        """The command line; run_cli turns a network drop into one STOPPED line (--debug: traceback)."""
        command = sys.argv[1] if len(sys.argv) > 1 else ""
        try:
            customer = current_customer()
            if command == "check":
                check_save(customer)
            elif command == "separation-test":
                sys.exit(0 if separation_test() else 1)
            else:
                print("Usage: python supabase_store.py check | separation-test\n"
                      "  Companies and people are saved only by the QuickICP runners (ledger first).")
                sys.exit(1)
        except ToolError as error:
            print(error)
            sys.exit(1)

    run_cli(cli)
