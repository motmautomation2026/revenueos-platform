"""
company_match.py
================

Does a person really work at the company we have on record for them?  Pure code: no LLM, no network.

Why: people are found by searching our company record's website domain. When that record holds ANOTHER
firm's website (QuickICP data), everyone found works at that other firm, and an email that uses our record's
name ("M And M Machine Crafts") reaches a Webtel employee. The person's OWN company (QuickICP 'COMPANY NAME'
/ 'COMPANY URL') is the truth.

    decide(our_name, own_name, own_domain, generic) -> (decision, reason)
        MATCH       same name after normalising
        SAME_GROUP  a distinctive word both names share is also in the person's domain
                    ('Escorts Kubota Limited' / 'Kubota Agricultural Machinery India', escortskubota.com),
                    or the person's domain root is inside our name ('MyTVS' / 'Tvs Mobility', tvs.in),
                    or the domain spells our name from its word starts ('JP Minda Group' / jpmgroup.co.in),
                    or, unsure, the names share any distinctive word (only MISMATCH can drop a lead)
        MISMATCH    anything else ('M And M Machine Crafts' / 'Webtel Electrosoft')
        UNVERIFIED  the person's own company is not known
    Generic words (finance, infotech, engineering ...) never count as distinctive. They are not a fixed list:
    generic_words() derives them from our company table: common AND mostly not the first word of a name
    (a brand starts names: 'Tata Steel'; a generic word comes later: 'Sundaram Finance').

Both SAME_GROUP and MISMATCH use the person's OWN company name in every channel (effective_company).
Only MISMATCH also drops our record's industry, and keeps the person only when their own industry is a
positive fit for this customer (mismatch_drop_reason; unrated industries are rated once first).

    python company_match.py selftest
"""

import re
import sys
import unicodedata
from collections import Counter

from quickicp import clean_domain

MATCH, SAME_GROUP, MISMATCH, UNVERIFIED = "MATCH", "SAME_GROUP", "MISMATCH", "UNVERIFIED"

# Legal forms and filler: never part of a company's identity (also used by supabase_store.clean_name).
NAME_STOP_WORDS = {"limited", "ltd", "pvt", "private", "india", "inc", "llp", "the", "co", "company"}
_EXTRA_FILLER = {"and", "of", "corp", "corporation", "plc", "llc", "gmbh", "ag", "pte", "pty"}
# Right-most domain labels that are not the firm's name ('sundaramfinance.co.in' -> 'sundaramfinance').
_DOMAIN_SUFFIXES = {"com", "in", "co", "net", "org", "io", "ai", "biz", "info", "au", "uk", "de", "us", "eu",
                    "asia", "global", "tech", "world"}
# LinkedIn industry labels that say nothing about what a firm does: never a reason to drop alone.
NOT_AN_INDUSTRY = {"", "executive offices", "holding companies"}

MIN_WORD = 3          # shorter shared words ('ss', 'tv') are too weak to prove the same group
MIN_ROOT = 4          # a shorter domain root is too likely to sit inside an unrelated name


def tokens(name: str | None) -> list[str]:
    """'TÜV SÜD South Asia Pvt. Ltd.' -> ['tuv', 'sud', 'south', 'asia'] (accents removed, legal words dropped)."""
    text = unicodedata.normalize("NFKD", name or "")
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).lower()
    words = re.sub(r"[^a-z0-9]+", " ", text).split()
    return [w for w in words if w not in NAME_STOP_WORDS and w not in _EXTRA_FILLER]


def squash(name: str | None) -> str:
    """'M And M Machine Crafts' -> 'mmachinecrafts' (for 'is this inside that' checks)."""
    return "".join(tokens(name))


def domain_root(domain: str | None) -> str:
    """'https://www.escortskubota.com/x' -> 'escortskubota'; 'westpac.com.au' -> 'westpac'."""
    labels = clean_domain(domain).split(".")
    while len(labels) > 1 and labels[-1] in _DOMAIN_SUFFIXES:
        labels.pop()
    return re.sub(r"[^a-z0-9]", "", labels[-1]) if labels and labels[-1] else ""


GENERIC_MIN_COUNT = 4        # a word in fewer names than this is never generic ...
GENERIC_MIN_SHARE = 0.004    # ... nor in fewer than 0.4% of them (903 names -> 4)
GENERIC_MAX_FIRST = 0.5      # and it must START at most half of those names


def word_stats(names: list[str]) -> tuple[Counter, Counter]:
    """(in how many names each word is, how many names it starts). 'Tata Steel', 'Tata Motors': tata 2/2 first;
    'Sundaram Finance', 'Bajaj Finance': finance 2/0 first."""
    counts, first = Counter(), Counter()
    for name in names:
        words = tokens(name)
        if words:
            counts.update(set(words))
            first[words[0]] += 1
    return counts, first


def generic_floor(total: int) -> float:
    return max(GENERIC_MIN_COUNT, GENERIC_MIN_SHARE * total)


def generic_words(names: list[str]) -> frozenset[str]:
    """Words too common to prove two names are one group, from our own company table (no fixed list).
    Frequency alone cannot tell a brand from a generic word (live: finance 55, tata 9, mahindra 4), but position
    can: a brand STARTS names ('Tata Steel', 'Mahindra Logistics'), a generic word comes LATER ('Sundaram Finance',
    'Adani Group'). Generic = in at least generic_floor() names AND starting at most GENERIC_MAX_FIRST of them."""
    counts, first = word_stats(names)
    floor = generic_floor(len(names))
    return frozenset(w for w, n in counts.items() if n >= floor and first[w] / n <= GENERIC_MAX_FIRST)


def _spells(root: str, words: list[str]) -> bool:
    """Is the domain root built from the starts of the name's words, in order, beginning with the first word
    ('jpmgroup' <- JP Minda Group: jp + m + group; 'mmcrafts' <- M And M Machine Crafts)? Later words may be
    skipped; the first may not."""
    def go(rest: str, i: int, used: bool) -> bool:
        if not rest:
            return used
        if i == len(words):
            return False
        word = words[i]
        for k in range(min(len(word), len(rest)), 0, -1):
            if rest.startswith(word[:k]) and go(rest[k:], i + 1, True):
                return True
        return used and go(rest, i + 1, used)
    return go(root, 0, False)


def decide(our_name: str | None, own_name: str | None, own_domain: str | None,
           generic: frozenset[str] = frozenset()) -> tuple[str, str]:
    """(decision, reason in plain words). See the module doc. When unsure between SAME_GROUP and MISMATCH this
    prefers SAME_GROUP: both use the person's own name, but only MISMATCH can drop a good lead."""
    if not tokens(own_name):
        return UNVERIFIED, "the person's own company is not known"
    if not tokens(our_name) or squash(our_name) == squash(own_name):
        return MATCH, "same company"
    root = domain_root(own_domain)
    ours, own = tokens(our_name), tokens(own_name)
    shared = sorted(w for w in set(ours) & set(own) if len(w) >= MIN_WORD and w not in generic)
    in_root = [w for w in shared if w in root]
    if in_root:
        return SAME_GROUP, f"'{own_name}' shares '{in_root[0]}' with '{our_name}' and its domain {root}"
    if root and root in squash(our_name) and (len(root) >= MIN_ROOT or root in own):
        return SAME_GROUP, f"'{own_name}''s domain {root} is inside '{our_name}'"
    if len(root) >= MIN_ROOT and _spells(root, ours):
        return SAME_GROUP, f"'{own_name}''s domain {root} spells '{our_name}'"
    if shared:
        return SAME_GROUP, (f"unsure: '{own_name}' shares '{shared[0]}' with '{our_name}' (domain {root or 'none'}); "
                            "kept as same group")
    return MISMATCH, f"works at '{own_name}' ({root or 'no domain'}), not '{our_name}'"


def is_company_not_person(full_name: str | None, *company_names: str | None) -> bool:
    """'Premier Seals' as a person's FULL NAME: a company page, not a person."""
    person = squash(full_name)
    return bool(person) and any(person == squash(name) for name in company_names if name)


def unrated(industries, industry_items: dict) -> dict[str, str]:
    """{map key: label} of the industries this customer's industry map has not rated yet (empty and
    'Executive Offices' are never rated: they say nothing about the firm)."""
    found = {}
    for industry in industries:
        key = re.sub(r"\s+", " ", (industry or "").lower()).strip()
        if key not in NOT_AN_INDUSTRY and not isinstance(industry_items.get(key), dict):
            found.setdefault(key, industry.strip())
    return found


def mismatch_drop_reason(industry: str | None, industry_items: dict, pass_score: int) -> str | None:
    """A MISMATCH person is KEPT only when their OWN industry is a positive fit in this customer's industry map
    (score >= pass_score). Empty, 'Executive Offices', unrated or a lower score: dropped, with the reason.
    Unrated industries are rated first (validator.rate_industries), so this sees them."""
    key = re.sub(r"\s+", " ", (industry or "").lower()).strip()
    if key in NOT_AN_INDUSTRY:
        return f"their own company's industry is {repr(industry.strip()) if key else 'empty'}: not a known fit"
    entry = industry_items.get(key)
    score = entry.get("score") if isinstance(entry, dict) else None
    if isinstance(score, bool) or not isinstance(score, (int, float)):
        return f"their own company's industry '{industry}' could not be rated"
    if score >= pass_score:
        return None
    return f"their own company's industry '{industry}' does not fit (score {int(score)})"


def effective_company(person: dict, company: dict) -> dict:
    """The company fields every channel uses for a person: our record, with the person's OWN name when it
    differs (SAME_GROUP / MISMATCH), and for a MISMATCH never our record's industry or website (they are
    another firm's): the person's own domain, or no website."""
    own = (person.get("own_company_name") or "").strip()
    decision = person.get("company_match")
    if not own or decision == MATCH or squash(own) == squash(company.get("company_name")):
        return company
    if decision == SAME_GROUP:
        industry = company.get("industry")
    elif decision == MISMATCH:
        domain = clean_domain(person.get("own_company_domain"))
        return {**company, "company_name": own, "industry": person.get("industry"), "website": domain or None}
    else:                                   # not decided yet: the person's own industry first
        industry = person.get("industry") or company.get("industry")
    return {**company, "company_name": own, "industry": industry}


def other_firms(judged: list[dict], rows_by_key: dict[str, dict]) -> dict[int, str]:
    """{company row id: the other firm's name} for each of our companies whose website gave ONLY people of one
    other firm (every person MISMATCH, same own name): that website belongs to the other firm."""
    found: dict[int, list] = {}
    for person in judged:
        row = rows_by_key.get(clean_domain(person.get("COMPANY URL")))
        if row is not None and person.get("_company_match"):
            found.setdefault(row["id"], []).append((person["_company_match"], person.get("COMPANY NAME") or ""))
    flags = {}
    for company_id, marks in found.items():
        names = {squash(name) for _, name in marks}
        if all(decision == MISMATCH for decision, _ in marks) and len(names) == 1:
            flags[company_id] = marks[0][1]
    return flags


# ================= SELFTEST (pure, no network) =================

# Live counts over 903 company names (2026-12-17), rebuilt with realistic word positions: brands mostly START
# names (a few later: 'Tech Mahindra'), generic words mostly come later (a few first: 'Auto Ignition').
LIVE_COUNTS = {  # word: (names containing it, names it starts)
    "finance": (55, 3), "group": (48, 0), "services": (41, 2), "engineering": (18, 1), "auto": (12, 3),
    "infotech": (6, 0), "bharat": (10, 8), "tata": (9, 9), "bajaj": (9, 9), "hero": (6, 5), "jindal": (5, 5),
    "shriram": (4, 4), "hdfc": (4, 4), "mahindra": (4, 3),
}
GENERIC_EXPECTED = {"finance", "group", "services", "engineering", "auto", "infotech"}
CASE_NAMES = ["M And M Machine Crafts", "KLAUS Multiparking", "Apra Auto", "Paranjape Autocast", "UM Auto Comp",
              "BharatPay", "MyTVS", "Kubota Agricultural Machinery India", "LIEBHERR CMCtec India",
              "Electronica HiTech Engineering", "Premier Seals", "Shriram Housing Finance", "Impact Infotech",
              "Ss Engineers", "Mahindra Engineering", "JP Minda Group", "Tata Motors"]


def live_like_table() -> list[str]:
    """903 names with LIVE_COUNTS' frequencies and positions (the case names count towards them)."""
    names = list(CASE_NAMES)
    counts, first = word_stats(names)
    for word, (total, starts) in LIVE_COUNTS.items():
        need_first = max(0, starts - first[word])
        need_later = max(0, total - counts[word] - need_first)
        names += [f"{word.title()} Unit{n}" for n in range(need_first)]
        names += [f"Plain{word}{n} {word.title()}" for n in range(need_later)]
    names += [f"Distinct{n} Traders" if n % 50 == 0 else f"Distinct{n}" for n in range(903 - len(names))]
    return names


SAME_GROUP_CASES = [   # (our record, the person's own company, the person's company domain)
    ("Kubota Agricultural Machinery India", "Escorts Kubota Limited", "escortskubota.com"),
    ("Mahindra Engineering", "Mahindra Group", "mahindra.com"),
    ("MyTVS", "Tvs Mobility Private Limited", "tvs.in"),                     # live domain
    ("JP Minda Group", "Jns Instruments Limited", "jpmgroup.co.in"),         # domain spells our name
    ("Tata Motors", "Tata Consultancy Services", "tcs.com"),                 # unsure: shared brand word only
    ("Electronica HiTech Engineering", "Electronica HiTech Machine Tools", "electronicahitech.com"),
    ("LIEBHERR CMCtec India", "Liebherr Group", "liebherr.com"),
]
MISMATCH_CASES = [
    ("M And M Machine Crafts", "Webtel Electrosoft", "webtel.in"),
    ("KLAUS Multiparking", "TÜV SÜD", "tuvsud.com"),
    ("Apra Auto", "Westpac", "westpac.com.au"),
    ("Paranjape Autocast", "Logix Infosecurity", "logix.in"),
    ("Ss Engineers", "ST Engineering", "stengg.com"),
    ("UM Auto Comp", "Optum", "optum.com"),
    ("BharatPay", "Bharat Petroleum", "bharatpetroleum.in"),
    ("Shriram Housing Finance", "Sundaram Finance", "sundaramfinance.in"),
    ("Impact Infotech", "ITC Infotech", "itcinfotech.com"),
]


def selftest() -> None:
    failures = []

    def expect(label: str, ok: bool) -> None:
        print(f"  {'ok  ' if ok else 'FAIL'} {label}")
        if not ok:
            failures.append(label)

    table = live_like_table()
    counts, first = word_stats(table)
    generic = generic_words(table)
    print(f"  generic = in >= {generic_floor(len(table)):g} of {len(table)} names and first in <= "
          f"{GENERIC_MAX_FIRST:.0%} of them")
    for word in sorted(LIVE_COUNTS, key=lambda w: -counts[w]):
        print(f"    {word:<12} {counts[word]:>3} names, first in {first[word]:>2} -> "
              f"{'GENERIC' if word in generic else 'brand (distinctive)'}")
    expect("generic words on the live-like table", generic & set(LIVE_COUNTS) == GENERIC_EXPECTED)
    for ours, own, domain in SAME_GROUP_CASES:
        decision, why = decide(ours, own, domain, generic)
        expect(f"SAME_GROUP {ours} / {own} ({why})", decision == SAME_GROUP)
    for ours, own, domain in MISMATCH_CASES:
        decision, why = decide(ours, own, domain, generic)
        expect(f"MISMATCH {ours} / {own} ({why})", decision == MISMATCH)
    expect("JNS (SAME_GROUP) with an EMPTY industry is never dropped (only a MISMATCH is industry-checked)",
           decide("JP Minda Group", "Jns Instruments Limited", "jpmgroup.co.in", generic)[0] == SAME_GROUP)
    expect("domain spelling needs the first word", not _spells("mgroup", ["jp", "minda", "group"]))
    expect("MATCH ignores legal words", decide("Cipla", "Cipla Ltd.", "cipla.com", generic)[0] == MATCH)
    expect("UNVERIFIED without own company", decide("Cipla", "", "cipla.com", generic)[0] == UNVERIFIED)
    expect("company name as a person's name", is_company_not_person("Premier Seals", "Premier Seals Pvt Ltd"))
    expect("a real person is a person", not is_company_not_person("Rahul Shah", "Premier Seals"))

    items = {"tax software": {"score": 10}, "machinery manufacturing": {"score": 90}, "auto parts": {"score": 65}}
    for industry in ("Tax Software", "", None, "Executive Offices", "Something unrated"):
        expect(f"MISMATCH, industry {industry!r} -> drop", mismatch_drop_reason(industry, items, 65) is not None)
    for industry in ("Machinery  Manufacturing", "Auto Parts"):
        expect(f"MISMATCH, industry {industry!r} (a fit) -> kept", mismatch_drop_reason(industry, items, 65) is None)
    expect("only real, unrated industries are rated, once each",
           unrated(["Banking", "banking ", "", None, "Executive Offices", "Tax Software"], items) == {"banking": "Banking"})

    record = {"company_name": "M And M Machine Crafts", "industry": "Machinery Manufacturing", "website": "webtel.in"}
    webtel = effective_company({"own_company_name": "Webtel Electrosoft", "company_match": MISMATCH,
                                "industry": "Software Development"}, record)
    expect("MISMATCH: own name and own industry", webtel["company_name"] == "Webtel Electrosoft"
           and webtel["industry"] == "Software Development")
    own_site = effective_company({"own_company_name": "TUV SUD", "company_match": MISMATCH,
                                  "own_company_domain": "https://www.tuvsud.com/in"}, record)
    expect("MISMATCH: never our record's website (their own domain, or none)",
           own_site["website"] == "tuvsud.com" and webtel["website"] is None)
    expect("SAME_GROUP / MATCH keep our record's website",
           effective_company({"own_company_name": "Escorts Kubota Limited", "company_match": SAME_GROUP}, record)
           ["website"] == "webtel.in")
    kubota = effective_company({"own_company_name": "Escorts Kubota Limited", "company_match": SAME_GROUP,
                                "industry": "Executive Offices"}, record)
    expect("SAME_GROUP: own name, our industry", kubota["company_name"] == "Escorts Kubota Limited"
           and kubota["industry"] == "Machinery Manufacturing")
    expect("no own company: our record unchanged", effective_company({}, record) is record)

    rows = {"webtel.in": {"id": 7}, "cipla.com": {"id": 8}}
    judged = [{"COMPANY URL": "webtel.in", "COMPANY NAME": "Webtel Electrosoft", "_company_match": MISMATCH},
              {"COMPANY URL": "https://webtel.in", "COMPANY NAME": "Webtel Electrosoft Pvt Ltd", "_company_match": MISMATCH},
              {"COMPANY URL": "cipla.com", "COMPANY NAME": "Elsewhere", "_company_match": MISMATCH},
              {"COMPANY URL": "cipla.com", "COMPANY NAME": "Cipla", "_company_match": MATCH}]
    expect("website of another firm is flagged, a mixed one is not", other_firms(judged, rows) == {7: "Webtel Electrosoft"})

    print(f"\ncompany_match selftest: {'ALL PASSED' if not failures else f'{len(failures)} FAILED'}")
    if failures:
        raise SystemExit(1)


if __name__ == "__main__":
    if sys.argv[1:] == ["selftest"]:
        selftest()
    else:
        print("usage: python company_match.py selftest")
