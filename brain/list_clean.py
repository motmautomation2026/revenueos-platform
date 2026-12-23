"""
list_clean.py  -  the automatic list clean before every outreach launch (no human step, no LLM, no paid tool).

runner_kit.list_clean() runs it on the people an outreach task picked, before the do-not-contact filter. Every channel:
    duplicate        the same person, email (lowercase) or phone (last 10 digits) already kept     -> dropped
    no_contact       no address on ANY chosen channel (email for email; phone for WhatsApp / calls) -> dropped
                     (the customer's choice from the W task's work order 'channels'; none = all three:
                     no email AND no phone, as before)
    title_mismatch   job title shares no key word with the contacts task's target titles         -> dropped
                     (no target titles, or a title with no key word, cannot be judged: kept)
Email only (the person stays in the batch for calls / WhatsApp, which are their own tasks):
    no_email         no email address
    role_address     a generic role inbox (info@, sales@, contact@ ...)                          -> risky, not emailed
    domain_mismatch  email domain is not the company's website domain (subdomains match)       -> risky, not emailed
    no_mx            the email domain has no MX record (DNS answered NXDOMAIN, no MX or a null MX) -> not emailed
                     Asked through the system's DNS resolver (dnspython). A lookup with no answer (network,
                     timeout, no resolver) blocks nobody, like the CRM's MX check.
Counts per reason go on the task's result (list_clean) for the manager's note.
"""

import re

ROLE_INBOXES = {
    "info", "sales", "contact", "contactus", "hello", "hi", "support", "admin", "office", "enquiry", "enquiries",
    "inquiry", "inquiries", "marketing", "hr", "careers", "jobs", "team", "mail", "noreply", "no-reply", "accounts",
    "billing", "help", "service", "services", "customercare", "care", "feedback", "webmaster", "business", "general",
}
# Words that say how senior a title is, not what it is about: never enough on their own to call a title a fit.
GENERIC = {
    "of", "and", "the", "for", "in", "at", "to", "&", "senior", "sr", "junior", "jr", "assistant", "associate",
    "head", "lead", "chief", "vice", "president", "vp", "svp", "evp", "avp", "manager", "director", "officer",
    "executive", "deputy", "general", "global", "regional", "principal", "team", "group", "co",
}
REASONS = ("duplicate", "no_contact", "title_mismatch", "no_email", "role_address", "domain_mismatch", "no_mx")


def domain_of(value) -> str:
    """'https://www.Cipla.com/about' / 'cipla.com' / 'a@cipla.com' -> 'cipla.com'."""
    text = str(value or "").strip().lower()
    text = text.rsplit("@", 1)[-1]
    text = re.sub(r"^[a-z]+://", "", text).split("/")[0].split("?")[0].split(":")[0]
    return text[4:] if text.startswith("www.") else text


def same_domain(email_domain: str, site: str) -> bool:
    return bool(email_domain) and (email_domain == site or email_domain.endswith("." + site)
                                   or site.endswith("." + email_domain))


def last10(phone) -> str:
    digits = "".join(ch for ch in str(phone or "") if ch.isdigit())
    return digits[-10:] if len(digits) >= 10 else ""


def words(title) -> list[str]:
    return re.findall(r"[a-z0-9]+", str(title or "").lower())


def key_words(title) -> set[str]:
    """What a title is about. 'Chief Executive Officer' (all generic) -> its initials {'ceo'}."""
    all_words = words(title)
    keys = {w for w in all_words if w not in GENERIC and len(w) > 1}
    if not keys and len(all_words) >= 2:
        keys = {"".join(w[0] for w in all_words if w not in {"of", "and", "the", "&"})}
    return keys


STOP = {"of", "and", "the", "for", "in", "at", "to", "&"}


def rank_words(target_titles) -> set[str]:
    """
    The rank words of target titles that are ONLY a rank ('Director', 'Head'): such a title has no key word, so on its
    own it would match nothing and every 'Managing Director' was dropped as a title mismatch (QuickICP Main, Dec 2026).
    A person's title that contains one of these words (as a whole word) fits.
    """
    return {w for t in target_titles or () if not key_words(t) for w in words(t) if w in GENERIC and w not in STOP}


def title_fits(title, targets: set[str], ranks: set[str] = frozenset()) -> bool:
    """No target words or a title with no key word = cannot judge = fits; a rank-only target ('Director') fits any
    title with that word ('Managing Director')."""
    mine = key_words(title)
    if not targets and not ranks:
        return True
    return not mine or bool(mine & targets) or bool(set(words(title)) & ranks)


def mx_lookup(domain: str) -> bool | None:
    """True = MX found, False = NXDOMAIN / no MX (or a null MX), None = no answer (blocks nobody)."""
    try:
        import dns.resolver
        answer = dns.resolver.resolve(domain, "MX", lifetime=5)          # the system's resolver (resolv.conf)
    except Exception as error:                                   # noqa: BLE001 -- a DNS problem never drops anyone
        return False if {c.__name__ for c in type(error).__mro__} & {"NXDOMAIN", "NoAnswer"} else None
    return any(str(r.exchange) not in (".", "") for r in answer)


def reachable(email: str, phone: str, channels=None) -> bool:
    """An address on at least one chosen channel. channels None = email + whatsapp + call."""
    chosen = set(channels or ("email", "whatsapp", "call"))
    return bool(email and "email" in chosen) or bool(phone and chosen & {"whatsapp", "call"})


def clean(people: list[dict], channel: str, target_titles=(), mx=None, channels=None) -> tuple[list[dict], dict]:
    """people (QuickICP rows: email, phone_number, job_position, company.website) -> (kept, counts per reason).
    channels: the customer's chosen channels (None = all three)."""
    mx = mx or mx_lookup
    targets = set().union(*(key_words(t) for t in target_titles)) if target_titles else set()
    ranks = rank_words(target_titles)
    seen_ids, seen_emails, seen_phones, cache = set(), set(), set(), {}
    kept, counts = [], dict.fromkeys(REASONS, 0)

    def drop(reason):
        counts[reason] += 1

    for p in people:
        email = str(p.get("email") or "").strip().lower()
        phone = last10(p.get("phone_number") or p.get("phone"))
        if p.get("id") in seen_ids or (email and email in seen_emails) or (phone and phone in seen_phones):
            drop("duplicate")
            continue
        seen_ids.add(p.get("id"))
        seen_emails.add(email) if email else None
        seen_phones.add(phone) if phone else None
        if not reachable(email, phone, channels):
            drop("no_contact")
            continue
        if not title_fits(p.get("job_position") or p.get("title"), targets, ranks):
            drop("title_mismatch")
            continue
        if channel == "email":
            site = domain_of((p.get("company") or {}).get("website"))
            box, _, dom = email.rpartition("@")
            if not email or not box:
                drop("no_email")
                continue
            if box in ROLE_INBOXES:
                drop("role_address")
                continue
            if site and not same_domain(dom, site):
                drop("domain_mismatch")
                continue
            if dom not in cache:
                cache[dom] = mx(dom)
            if cache[dom] is False:
                drop("no_mx")
                continue
        kept.append(p)
    return kept, {"checked": len(people), "kept": len(kept), "dropped": {k: v for k, v in counts.items() if v}}


def selftest() -> bool:
    ok = True

    def expect(label, got, want):
        nonlocal ok
        good = got == want
        ok &= good
        print(f"  {'PASS' if good else 'FAIL'}  {label}" + ("" if good else f": got {got!r}, want {want!r}"))

    site = {"website": "https://www.acme.com/"}
    people = [
        {"id": 1, "email": "ravi@acme.com", "phone_number": "+919811300501", "job_position": "Head of Sales", "company": site},
        {"id": 2, "email": "Ravi@ACME.com", "job_position": "Sales Manager", "company": site},          # same email
        {"id": 3, "email": "", "phone_number": "09811300501", "job_position": "Sales Lead", "company": site},  # same phone
        {"id": 4, "email": "", "phone_number": "", "job_position": "VP Sales", "company": site},
        {"id": 5, "email": "info@acme.com", "phone_number": "+919000000005", "job_position": "Sales Director", "company": site},
        {"id": 6, "email": "a@gmail.com", "phone_number": "+919000000006", "job_position": "Sales Head", "company": site},
        {"id": 7, "email": "b@mail.acme.com", "job_position": "Chief Executive Officer", "company": site},
        {"id": 8, "email": "c@deadacme.com", "job_position": "Sales VP", "company": {}},
        {"id": 9, "email": "d@acme.com", "job_position": "Finance Manager", "company": site},
        {"id": 10, "email": "e@acme.com", "job_position": "Director", "company": site},
        {"id": 11, "email": "f@flaky.com", "job_position": "CEO", "company": {}},
        {"id": 12, "phone_number": "+919000000012", "job_position": "Sales Manager", "company": site},
    ]
    mx = {"acme.com": True, "mail.acme.com": True, "deadacme.com": False, "flaky.com": None}.get
    targets = ["Head of Sales", "Chief Executive Officer"]
    kept, counts = clean(people, "email", targets, mx)
    expect("email: kept", [p["id"] for p in kept], [1, 7, 10, 11])
    expect("email: counts", counts["dropped"], {"duplicate": 2, "no_contact": 1, "title_mismatch": 1, "no_email": 1,
                                                "role_address": 1, "domain_mismatch": 1, "no_mx": 1})
    kept, counts = clean(people, "call", targets, mx)
    expect("call: risky emails stay for calls", [p["id"] for p in kept], [1, 5, 6, 7, 8, 10, 11, 12])
    expect("call: counts", counts["dropped"], {"duplicate": 2, "no_contact": 1, "title_mismatch": 1})
    kept, _ = clean(people[:1] + people[8:9], "call", (), mx)
    expect("no target titles = every title kept", [p["id"] for p in kept], [1, 9])
    expect("domain_of", [domain_of(x) for x in ("https://www.Cipla.com/a?b", "x@Sub.Cipla.com", "cipla.com:443")],
           ["cipla.com", "sub.cipla.com", "cipla.com"])
    expect("CEO fits 'Chief Executive Officer'", title_fits("CEO", key_words("Chief Executive Officer")), True)

    # A rank-only target ('Director') used to add no key word, so every Managing Director was dropped (QuickICP Main).
    plan = ["Director", "Owner", "Sales Head", "Head of Marketing", "Business Development Manager", "Territory Manager"]
    keys = set().union(*(key_words(t) for t in plan))
    expect("rank words: only the rank-only targets", (rank_words(plan), rank_words(["Head of Sales"])), ({"director"}, set()))
    fits = lambda title: title_fits(title, keys, rank_words(plan))                    # noqa: E731
    expect("'Director' target: Managing / Executive Director and founders who are directors fit",
           [fits(t) for t in ("Managing Director", "Chairman and Managing Director", "Co-Founder and Director",
                              "Group CEO & Managing Director", "Executive Director & COO")], [True] * 5)
    expect("the other targets still decide: Owner, Head of Marketing fit; Finance Manager, Accountant do not",
           [fits(t) for t in ("Business Owner", "Head of Marketing", "Finance Manager", "Accountant")],
           [True, True, False, False])
    expect("a rank word is a whole word: 'Directorate Clerk' does not fit", fits("Directorate Clerk"), False)
    expect("no 'Director' target: a Managing Director is judged as before (dropped)",
           title_fits("Managing Director", key_words("Head of Sales")), False)

    import dns.exception
    import dns.resolver
    real_resolve = dns.resolver.resolve
    mx = lambda host: type("MX", (), {"exchange": host})()                          # noqa: E731

    def fake(domain, kind, lifetime=None):
        answers = {"ok.test": [mx("mail.ok.test.")], "null.test": [mx(".")]}
        if domain in answers:
            return answers[domain]
        raise {"gone.test": dns.resolver.NXDOMAIN, "bare.test": dns.resolver.NoAnswer,
               "slow.test": dns.exception.Timeout, "none.test": dns.resolver.NoNameservers}[domain]
    try:
        dns.resolver.resolve = fake                              # the system resolver is never asked here
        got = [mx_lookup(d) for d in ("ok.test", "null.test", "gone.test", "bare.test", "slow.test", "none.test")]
    finally:
        dns.resolver.resolve = real_resolve
    expect("mx_lookup (system resolver): MX -> True; null MX, NXDOMAIN, no MX -> False; timeout / no resolver -> None",
           got, [True, False, False, False, None, None])

    # The customer's chosen channels: no address on ANY chosen channel = dropped (email for email; phone for WhatsApp /
    # calls). None = all three = the old rule (no email AND no phone).
    folks = [{"id": 1, "email": "a@acme.com"}, {"id": 2, "phone_number": "+919811300501"},
             {"id": 3, "email": "b@acme.com", "phone_number": "+919811300502"}, {"id": 4}]
    ids = lambda chosen: [p["id"] for p in clean(folks, "whatsapp", channels=chosen)[0]]
    expect("only WhatsApp chosen: people without a phone dropped (no_contact)", ids(["whatsapp"]), [2, 3])
    expect("only email chosen: people without an email dropped", ids(["email"]), [1, 3])
    expect("no choice (None) or all three: only people with neither are dropped, as before",
           (ids(None), ids(["email", "whatsapp", "call"])), ([1, 2, 3], [1, 2, 3]))
    expect("reachable: counts per reason say how many were left out",
           clean(folks, "whatsapp", channels=["whatsapp"])[1]["dropped"], {"no_contact": 2})
    return ok


if __name__ == "__main__":
    import sys
    sys.exit(0 if selftest() else 1)
