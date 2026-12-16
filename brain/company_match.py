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
                    or the person's domain root is inside our name ('MyTVS', mytvs.com)
        MISMATCH    anything else ('M And M Machine Crafts' / 'Webtel Electrosoft')
        UNVERIFIED  the person's own company is not known
    Generic words (finance, infotech, engineering ...) never count as distinctive. They are not a fixed list:
    generic_words() derives them from how common they are in our company table.

Both SAME_GROUP and MISMATCH use the person's OWN company name in every channel (effective_company).
Only MISMATCH also drops our record's industry, and drops the person when their own industry clearly
does not fit the customer (mismatch_drop_reason).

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


def generic_words(names: list[str], min_count: int = 3, min_share: float = 0.01) -> frozenset[str]:
    """Words in at least max(min_count, min_share of all names) of our company names: too common to prove
    two names are one group ('finance', 'engineering', 'infotech' in an Indian B2B table)."""
    counts = Counter(word for name in names for word in set(tokens(name)))
    floor = max(min_count, min_share * len(names))
    return frozenset(word for word, n in counts.items() if n >= floor)


def decide(our_name: str | None, own_name: str | None, own_domain: str | None,
           generic: frozenset[str] = frozenset()) -> tuple[str, str]:
    """(decision, reason in plain words). See the module doc."""
    if not tokens(own_name):
        return UNVERIFIED, "the person's own company is not known"
    if not tokens(our_name) or squash(our_name) == squash(own_name):
        return MATCH, "same company"
    root = domain_root(own_domain)
    shared = [w for w in set(tokens(our_name)) & set(tokens(own_name))
              if len(w) >= MIN_WORD and w not in generic and w in root]
    if shared:
        return SAME_GROUP, f"'{own_name}' shares '{sorted(shared)[0]}' with '{our_name}' and its domain {root}"
    if len(root) >= MIN_ROOT and root in squash(our_name):
        return SAME_GROUP, f"'{own_name}''s domain {root} is inside '{our_name}'"
    return MISMATCH, f"works at '{own_name}' ({root or 'no domain'}), not '{our_name}'"


def is_company_not_person(full_name: str | None, *company_names: str | None) -> bool:
    """'Premier Seals' as a person's FULL NAME: a company page, not a person."""
    person = squash(full_name)
    return bool(person) and any(person == squash(name) for name in company_names if name)


def mismatch_drop_reason(industry: str | None, industry_items: dict, pass_score: int) -> str | None:
    """A MISMATCH person is dropped only when their OWN industry is known to this customer's industry map
    and fails it. Empty, 'Executive Offices' or an industry the map has not judged: kept (never dropped alone)."""
    key = re.sub(r"\s+", " ", (industry or "").lower()).strip()
    entry = industry_items.get(key) if key not in NOT_AN_INDUSTRY else None
    score = entry.get("score") if isinstance(entry, dict) else None
    if isinstance(score, bool) or not isinstance(score, (int, float)) or score >= pass_score:
        return None
    return f"their own company's industry '{industry}' does not fit (score {int(score)})"


def effective_company(person: dict, company: dict) -> dict:
    """The company fields every channel uses for a person: our record, with the person's OWN name when it
    differs (SAME_GROUP / MISMATCH), and for a MISMATCH never our record's industry (it is another firm's)."""
    own = (person.get("own_company_name") or "").strip()
    decision = person.get("company_match")
    if not own or decision == MATCH or squash(own) == squash(company.get("company_name")):
        return company
    if decision == SAME_GROUP:
        industry = company.get("industry")
    elif decision == MISMATCH:
        industry = person.get("industry")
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

# A stand-in for our company table: the generic words are found by frequency, as in the real table.
SAMPLE_TABLE = (
    ["Sundaram Finance", "Shriram Housing Finance", "Bajaj Finance", "Cholamandalam Finance", "Muthoot Finance",
     "Impact Infotech", "ITC Infotech", "Sify Infotech", "Zen Infotech", "Mahindra Engineering", "Ss Engineers",
     "Larsen Engineering", "Precision Engineering", "Kirloskar Engineering", "Tata Services", "Allied Services",
     "Blue Star Services", "Quess Services", "Adani Group", "Hinduja Group", "Murugappa Group", "Liebherr Group",
     "M And M Machine Crafts", "KLAUS Multiparking", "Apra Auto", "Paranjape Autocast", "UM Auto Comp",
     "BharatPay", "MyTVS", "Kubota Agricultural Machinery India", "LIEBHERR CMCtec India",
     "Electronica HiTech Engineering", "Premier Seals"]
    + [f"Filler Firm {n}" for n in range(1, 70)]
)

SAME_GROUP_CASES = [   # (our record, the person's own company, the person's company domain)
    ("Kubota Agricultural Machinery India", "Escorts Kubota Limited", "escortskubota.com"),
    ("Mahindra Engineering", "Mahindra Group", "mahindra.com"),
    ("MyTVS", "Tvs Mobility", "mytvs.com"),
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

    generic = generic_words(SAMPLE_TABLE)
    for word in ("finance", "infotech", "engineering", "services", "group"):
        expect(f"'{word}' is generic by frequency", word in generic)
    for word in ("kubota", "liebherr", "electronica", "mahindra", "bharat"):
        expect(f"'{word}' is not generic", word not in generic)
    for ours, own, domain in SAME_GROUP_CASES:
        decision, why = decide(ours, own, domain, generic)
        expect(f"SAME_GROUP {ours} / {own} ({why})", decision == SAME_GROUP)
    for ours, own, domain in MISMATCH_CASES:
        decision, why = decide(ours, own, domain, generic)
        expect(f"MISMATCH {ours} / {own} ({why})", decision == MISMATCH)
    expect("MATCH ignores legal words", decide("Cipla", "Cipla Ltd.", "cipla.com", generic)[0] == MATCH)
    expect("UNVERIFIED without own company", decide("Cipla", "", "cipla.com", generic)[0] == UNVERIFIED)
    expect("company name as a person's name", is_company_not_person("Premier Seals", "Premier Seals Pvt Ltd"))
    expect("a real person is a person", not is_company_not_person("Rahul Shah", "Premier Seals"))

    items = {"tax software": {"score": 10}, "machinery manufacturing": {"score": 90}}
    expect("MISMATCH, own industry fails the map -> drop",
           mismatch_drop_reason("Tax Software", items, 65) is not None)
    for industry in ("", None, "Executive Offices", "Something unjudged", "Machinery Manufacturing"):
        expect(f"MISMATCH, industry {industry!r} -> kept", mismatch_drop_reason(industry, items, 65) is None)
    expect("'Executive Offices' is never a drop, even with a low map score",
           mismatch_drop_reason("Executive Offices", {"executive offices": {"score": 5}}, 65) is None)

    record = {"company_name": "M And M Machine Crafts", "industry": "Machinery Manufacturing", "website": "webtel.in"}
    webtel = effective_company({"own_company_name": "Webtel Electrosoft", "company_match": MISMATCH,
                                "industry": "Software Development"}, record)
    expect("MISMATCH: own name and own industry", webtel["company_name"] == "Webtel Electrosoft"
           and webtel["industry"] == "Software Development")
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
