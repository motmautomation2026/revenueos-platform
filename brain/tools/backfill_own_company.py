"""
tools/backfill_own_company.py
=============================

Fills the person's OWN company (sql/006) for people saved before it existed, from the saved QuickICP people
search replies (brain_tool_calls.response -> items: USER SOCIAL, COMPANY NAME, COMPANY URL), decides the company
match (company_match.py) and flags company rows whose website belongs to another firm.

DRY RUN by default: reads only and prints what it would write. Fills ONLY empty columns; never overwrites.
No LLM, no paid tool. Needs sql/006 applied.

    python tools/backfill_own_company.py                                    # dry run, both customers below
    python tools/backfill_own_company.py --customer quickicp-7d996e         # dry run, one customer
    python tools/backfill_own_company.py --apply                            # writes (needs "run it")
    python tools/backfill_own_company.py selftest                           # pure, no database
"""

import os
import sys
from collections import Counter

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

DEFAULT_CUSTOMERS = ("quickicp-7d996e", "quickhowl-3e11e3")
PAGE = 1000


def plan(people: list[dict], companies: dict[int, dict], raw: dict[str, dict], generic) -> dict:
    """Pure. people: saved rows; companies: {id: row}; raw: {USER SOCIAL: QuickICP item}.
    -> {'updates': {person id: {column: value}}, 'flags': {company id: firm}, 'lines': [...], 'counts': {...}}"""
    from company_match import decide, other_firms
    from quickicp import clean_domain
    updates, judged, lines, counts = {}, [], [], Counter()
    for person in people:
        item = raw.get(person.get("user_social") or "")
        if not item:
            counts["no saved search reply"] += 1
            continue
        own_name = (item.get("COMPANY NAME") or "").strip()
        own_domain = clean_domain(item.get("COMPANY URL"))
        company = companies.get(person.get("company_id")) or {}
        decision, why = decide(company.get("company_name"), own_name, own_domain, generic)
        counts[decision] += 1
        values = {"own_company_name": own_name or None, "own_company_domain": own_domain or None,
                  "company_match": decision}
        fill = {column: value for column, value in values.items() if value and not person.get(column)}
        if fill:
            updates[person["id"]] = fill
        if decision in ("SAME_GROUP", "MISMATCH"):
            lines.append(f"  {decision:<10} person {person['id']} {person.get('full_name')}: {why}")
        if company:
            judged.append({"COMPANY URL": company.get("website"), "COMPANY NAME": own_name, "_company_match": decision})
    rows_by_key = {clean_domain(c.get("website")): c for c in companies.values() if c.get("website")}
    flags = {cid: firm for cid, firm in other_firms(judged, rows_by_key).items()
             if not companies[cid].get("website_other_firm")}
    return {"updates": updates, "flags": flags, "lines": lines, "counts": dict(counts)}


def select_all(query_factory) -> list[dict]:
    """Every row of a select (a select returns at most 1000)."""
    rows, start = [], 0
    while True:
        page = query_factory().range(start, start + PAGE - 1).execute().data
        rows += page
        if len(page) < PAGE:
            return rows
        start += PAGE


def read(customer: str) -> tuple[list[dict], dict[int, dict], dict[str, dict]]:
    from supabase_store import COMPANY_TABLE, PEOPLE_TABLE, db
    people = select_all(lambda: db.table(PEOPLE_TABLE).select(
        "id, user_social, full_name, company_id, own_company_name, own_company_domain, company_match")
        .eq("customer", customer).order("id"))
    companies = {c["id"]: c for c in select_all(lambda: db.table(COMPANY_TABLE).select(
        "id, company_name, website, website_other_firm").eq("customer", customer).order("id"))}
    raw: dict[str, dict] = {}
    runs = db.table("brain_customer_runs").select("run_key").eq("customer", customer).execute().data
    for run in runs:
        calls = select_all(lambda r=run: db.table("brain_tool_calls").select("response")
                           .like("idempotency_key", f"{r['run_key']}:%").eq("step", "people")
                           .eq("status", "done").order("id"))
        for call in calls:
            for item in ((call.get("response") or {}).get("items") or []):
                if item.get("USER SOCIAL") and item.get("COMPANY NAME"):
                    raw.setdefault(item["USER SOCIAL"], item)      # the first reply wins (same person, same data)
    return people, companies, raw


def main(argv: list[str]) -> None:
    apply = "--apply" in argv
    customers = [argv[i + 1] for i, a in enumerate(argv) if a == "--customer" and i + 1 < len(argv)] or DEFAULT_CUSTOMERS
    from company_match import generic_words
    from supabase_store import COMPANY_TABLE, PEOPLE_TABLE, company_names, db
    generic = generic_words(company_names())
    print(f"Generic words (from our company table, never distinctive): {', '.join(sorted(generic)) or '(none)'}\n")
    for customer in customers:
        people, companies, raw = read(customer)
        result = plan(people, companies, raw, generic)
        print(f"== {customer}: {len(people)} people, {len(raw)} people in saved search replies")
        print(f"   decisions: {result['counts']}")
        print("\n".join(result["lines"]) or "   no SAME_GROUP / MISMATCH")
        print(f"   would fill {len(result['updates'])} people (empty columns only)")
        for cid, firm in result["flags"].items():
            print(f"   would flag company {cid} '{companies[cid].get('company_name')}': website belongs to '{firm}'")
        if not apply:
            continue
        for person_id, values in result["updates"].items():
            db.table(PEOPLE_TABLE).update(values).eq("id", person_id).eq("customer", customer).execute()
        for cid, firm in result["flags"].items():
            (db.table(COMPANY_TABLE).update({"website_other_firm": firm[:200]}).eq("id", cid)
               .eq("customer", customer).is_("website_other_firm", "null").execute())
        print(f"   WROTE {len(result['updates'])} people, {len(result['flags'])} company flags")
    if not apply:
        print("\nDRY RUN: nothing was written. Add --apply to write.")


def selftest() -> None:
    companies = {1: {"id": 1, "company_name": "M And M Machine Crafts", "website": "webtel.in"},
                 2: {"id": 2, "company_name": "Kubota Agricultural Machinery India", "website": "escortskubota.com"}}
    people = [{"id": 10, "user_social": "a", "full_name": "Asha", "company_id": 1},
              {"id": 11, "user_social": "b", "full_name": "Ravi", "company_id": 1, "own_company_name": "Kept"},
              {"id": 12, "user_social": "c", "full_name": "Neha", "company_id": 2},
              {"id": 13, "user_social": "d", "full_name": "Old", "company_id": 2}]
    raw = {"a": {"COMPANY NAME": "Webtel Electrosoft", "COMPANY URL": "https://webtel.in"},
           "b": {"COMPANY NAME": "Webtel Electrosoft", "COMPANY URL": "webtel.in"},
           "c": {"COMPANY NAME": "Escorts Kubota Limited", "COMPANY URL": "escortskubota.com"}}
    result = plan(people, companies, raw, frozenset())
    checks = [
        ("MISMATCH filled", result["updates"][10] == {"own_company_name": "Webtel Electrosoft",
                                                     "own_company_domain": "webtel.in", "company_match": "MISMATCH"}),
        ("a saved value is never overwritten", "own_company_name" not in result["updates"][11]),
        ("SAME_GROUP filled", result["updates"][12]["company_match"] == "SAME_GROUP"),
        ("no saved reply: untouched", 13 not in result["updates"] and result["counts"]["no saved search reply"] == 1),
        ("website of another firm flagged", result["flags"] == {1: "Webtel Electrosoft"}),
    ]
    failures = 0
    for label, ok in checks:
        failures += not ok
        print(f"  {'PASS' if ok else 'FAIL'}  {label}")
    print("BACKFILL SELFTEST OK" if not failures else f"BACKFILL SELFTEST FAILED ({failures})")
    if failures:
        raise SystemExit(1)


if __name__ == "__main__":
    if sys.argv[1:] == ["selftest"]:
        selftest()
    else:
        main(sys.argv[1:])
