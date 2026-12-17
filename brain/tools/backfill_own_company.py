"""
tools/backfill_own_company.py
=============================

Fills the person's OWN company (sql/006) for people saved before it existed, from the saved QuickICP people
search replies (brain_tool_calls.response -> items: USER SOCIAL, COMPANY NAME, COMPANY URL), decides the company
match (company_match.py) and flags company rows whose website belongs to another firm.

DRY RUN by default: reads only and prints what it would write. Fills ONLY empty columns; never overwrites.
No LLM, no paid tool. The dry run works before sql/006 is applied; --apply needs it.

It prints the generic-word threshold and words, the decisions per customer, and every distinct SAME_GROUP /
MISMATCH pair (our name | own name | domain | own industry | people | keep or drop + reason). Keep / drop is
what the people judge would do now, by the same code (company_match.mismatch_drop_reason): a MISMATCH is kept
only when its own industry is a positive fit in this customer's industry map. An industry the map has not rated
is shown as RATE FIRST with the AI call and its estimated cost; --rate makes that call (the people judge's own
rating step, cached in the same map file the real run reads), after which keep / DROP is exactly the real run's.
Already-saved people are never deleted by this tool.

    python tools/backfill_own_company.py                                    # dry run, both customers below
    python tools/backfill_own_company.py --customer quickicp-7d996e         # dry run, one customer
    python tools/backfill_own_company.py --customer quickicp-7d996e --rate  # + the AI rating (needs "run it")
    python tools/backfill_own_company.py --apply                            # writes (needs "run it")
    python tools/backfill_own_company.py selftest                           # pure, no database
"""

import os
import sys
from collections import Counter

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

DEFAULT_CUSTOMERS = ("quickicp-7d996e", "quickhowl-3e11e3")
PAGE = 1000
# shortcut: gpt-4.1 list price (USD per 1M tokens, the README default model); update when OPENAI_MODEL changes.
PRICE_IN, PRICE_OUT = 2.00, 8.00
OUT_TOKENS_PER_INDUSTRY = 40        # one {index, score, reason} verdict


def plan(people: list[dict], companies: dict[int, dict], raw: dict[str, dict], generic,
         industries: dict | None = None) -> dict:
    """Pure. people: saved rows; companies: {id: row}; raw: {USER SOCIAL: QuickICP item}; industries: this
    customer's industry map items (keep / drop). -> {'updates': {person id: {column: value}}, 'flags':
    {company id: firm}, 'pairs': {(our, own, domain, industry): {...}}, 'counts': {...}}"""
    from company_match import MISMATCH, decide, mismatch_drop_reason, other_firms, unrated
    from quickicp import clean_domain
    from validator import PASS_SCORE
    updates, judged, pairs, counts, to_rate = {}, [], {}, Counter(), {}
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
            industry = (item.get("INDUSTRY") or "").strip()
            key = (company.get("company_name") or "", own_name, own_domain, industry)
            rate = unrated([industry], industries or {}) if decision == MISMATCH else {}
            to_rate.update(rate)
            drop = (mismatch_drop_reason(industry, industries or {}, PASS_SCORE)
                    if decision == MISMATCH and not rate else None)
            pair = pairs.setdefault(key, {"decision": decision, "why": why, "people": 0, "drop": drop,
                                          "rate": bool(rate)})
            pair["people"] += 1
        if company:
            judged.append({"COMPANY URL": company.get("website"), "COMPANY NAME": own_name, "_company_match": decision})
    rows_by_key = {clean_domain(c.get("website")): c for c in companies.values() if c.get("website")}
    flags = {cid: firm for cid, firm in other_firms(judged, rows_by_key).items()
             if not companies[cid].get("website_other_firm")}
    return {"updates": updates, "flags": flags, "pairs": pairs, "counts": dict(counts), "to_rate": to_rate}


def select_all(query_factory) -> list[dict]:
    """Every row of a select (a select returns at most 1000)."""
    rows, start = [], 0
    while True:
        page = query_factory().range(start, start + PAGE - 1).execute().data
        rows += page
        if len(page) < PAGE:
            return rows
        start += PAGE


OWN_COLUMNS = "own_company_name, own_company_domain, company_match"


def read(customer: str) -> tuple[list[dict], dict[int, dict], dict[str, dict], bool, dict]:
    """(people, companies, raw replies, sql/006 applied?, the latest run's understanding). Before 006 the new
    columns are simply not read."""
    from supabase_store import COMPANY_TABLE, PEOPLE_TABLE, db
    has_006 = True
    try:
        db.table(PEOPLE_TABLE).select(OWN_COLUMNS).limit(1).execute()
        db.table(COMPANY_TABLE).select("website_other_firm").limit(1).execute()
    except Exception as error:              # postgrest APIError 42703: column does not exist
        if "42703" not in str(error) and "does not exist" not in str(error):
            raise
        has_006 = False
    extra = f", {OWN_COLUMNS}" if has_006 else ""
    people = select_all(lambda: db.table(PEOPLE_TABLE).select(
        f"id, user_social, full_name, company_id{extra}").eq("customer", customer).order("id"))
    companies = {c["id"]: c for c in select_all(lambda: db.table(COMPANY_TABLE).select(
        "id, company_name, website" + (", website_other_firm" if has_006 else ""))
        .eq("customer", customer).order("id"))}
    raw: dict[str, dict] = {}
    runs = db.table("brain_customer_runs").select("run_key, understanding").eq("customer", customer).order("id").execute().data
    for run in runs:
        calls = select_all(lambda r=run: db.table("brain_tool_calls").select("response")
                           .like("idempotency_key", f"{r['run_key']}:%").eq("step", "people")
                           .eq("status", "done").order("id"))
        for call in calls:
            for item in ((call.get("response") or {}).get("items") or []):
                if item.get("USER SOCIAL") and item.get("COMPANY NAME"):
                    raw.setdefault(item["USER SOCIAL"], item)      # the first reply wins (same person, same data)
    understanding = next((r["understanding"] for r in reversed(runs) if r.get("understanding")), {})
    return people, companies, raw, has_006, understanding


def industry_items(customer: str) -> tuple[dict, str]:
    """This customer's industry map items (validator's file; read only) and where it came from."""
    import json
    from validator import MAP_DIR
    name = f"{customer.replace('-', '_')}_industry_map.json"
    for path in (os.path.join(MAP_DIR, name), os.path.join("customers", customer, MAP_DIR, name)):
        if os.path.exists(path):
            with open(path, encoding="utf-8") as file:
                return (json.load(file).get("items") or {}), path
    return {}, "no industry map file found here: every MISMATCH industry needs rating"


def rating_cost(to_rate: dict, context: dict) -> str:
    """The AI rating the real run would make for these industries: calls, tokens, estimated cost (no call)."""
    from validator import BATCH_SIZE, industry_prompt
    keys = list(to_rate)
    batches = [keys[i:i + BATCH_SIZE] for i in range(0, len(keys), BATCH_SIZE)]
    tokens_in = sum(len(industry_prompt(context, [(i, to_rate[k]) for i, k in enumerate(b)])) // 4 for b in batches)
    tokens_out = OUT_TOKENS_PER_INDUSTRY * len(keys)
    cost = (tokens_in * PRICE_IN + tokens_out * PRICE_OUT) / 1_000_000
    return (f"{len(batches)} AI call(s) for {len(keys)} industries, ~{tokens_in} input + ~{tokens_out} output "
            f"tokens, ~${cost:.4f} at gpt-4.1 list price")


def rate(customer: str, to_rate: dict, context: dict, path: str | None) -> dict:
    """PAID (LLM): the people judge's rating step for these industries, saved into this customer's industry map
    file (the cache the real run reads). Returns the map's items."""
    import json
    from validator import MAP_DIR, judge_new_items
    entries = judge_new_items("industry", to_rate, context)
    path = path or os.path.join(MAP_DIR, f"{customer.replace('-', '_')}_industry_map.json")
    data = {"customer": context.get("customer"), "kind": "industry", "items": {}, "company_overrides": {}}
    if os.path.exists(path):
        with open(path, encoding="utf-8") as file:
            data = json.load(file)
    data.setdefault("items", {}).update(entries)
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as file:
        json.dump(data, file, indent=2, ensure_ascii=False)
    print(f"   RATED {len(entries)} of {len(to_rate)} industries into {path}")
    return data["items"]


def print_generic(names: list[str], generic: frozenset[str]) -> None:
    from company_match import GENERIC_MAX_FIRST, generic_floor, word_stats
    counts, first = word_stats(names)
    floor = generic_floor(len(names))
    print(f"Generic words = in >= {floor:g} of {len(names)} company names AND first word in <= "
          f"{GENERIC_MAX_FIRST:.0%} of them (never distinctive):")
    for word in sorted(generic, key=lambda w: -counts[w]):
        print(f"   {word:<16} {counts[word]:>4} names, first in {first[word]:>3}")
    brands = sorted((w for w, n in counts.items() if n >= floor and w not in generic), key=lambda w: -counts[w])
    print("Frequent but mostly first (kept distinctive, likely brands):")
    print("   " + (", ".join(f"{w} {counts[w]}/{first[w]}" for w in brands) or "(none)") + "\n")


def main(argv: list[str]) -> None:
    apply, rating = "--apply" in argv, "--rate" in argv
    customers = [argv[i + 1] for i, a in enumerate(argv) if a == "--customer" and i + 1 < len(argv)] or DEFAULT_CUSTOMERS
    from company_match import generic_words
    from validator import PASS_SCORE, company_context
    from supabase_store import COMPANY_TABLE, PEOPLE_TABLE, company_names, db
    names = company_names()
    generic = generic_words(names)
    print_generic(names, generic)
    for customer in customers:
        people, companies, raw, has_006, understanding = read(customer)
        industries, source = industry_items(customer)
        result = plan(people, companies, raw, generic, industries)
        context = company_context(understanding, {})        # the contacts runner's rating context
        if result["to_rate"] and rating:
            industries = rate(customer, result["to_rate"], context, source if os.path.exists(source) else None)
            result = plan(people, companies, raw, generic, industries)
        counts = result["counts"]
        print(f"== {customer}: {len(people)} people, {len(raw)} in saved search replies"
              f"{'' if has_006 else ' (sql/006 not applied yet: reading without the new columns)'}")
        print("   " + " | ".join(f"{k} {counts.get(k, 0)}" for k in
                                 ("MATCH", "SAME_GROUP", "MISMATCH", "UNVERIFIED", "no saved search reply")))
        print(f"   industry map: {source}")
        print("   decision   | our name | own name | domain | own industry | people | keep or drop: reason")
        order = sorted(result["pairs"].items(), key=lambda kv: (kv[1]["decision"], -kv[1]["people"], kv[0]))
        for (ours, own, domain, industry), pair in order:
            verdict = (f"RATE FIRST (keep only if rated >= {PASS_SCORE})" if pair["rate"]
                       else f"DROP: {pair['drop']}" if pair["drop"] else "keep")
            print(f"   {pair['decision']:<10} | {ours} | {own} | {domain or '-'} | {industry or '(empty)'} | "
                  f"{pair['people']} | {verdict}: {pair['why']}")
        if not result["pairs"]:
            print("   (no SAME_GROUP / MISMATCH)")
        if result["to_rate"]:
            print(f"   AI rating the real run would make first: {rating_cost(result['to_rate'], context)}; "
                  "add --rate to make it now (same cache)")
        print(f"   would fill {len(result['updates'])} people (empty columns only)")
        for cid, firm in result["flags"].items():
            print(f"   would flag company {cid} '{companies[cid].get('company_name')}': website belongs to '{firm}'")
        print()
        if not apply:
            continue
        if not has_006:
            raise SystemExit("--apply needs sql/006 applied first. Nothing was written.")
        for person_id, values in result["updates"].items():
            db.table(PEOPLE_TABLE).update(values).eq("id", person_id).eq("customer", customer).execute()
        for cid, firm in result["flags"].items():
            (db.table(COMPANY_TABLE).update({"website_other_firm": firm[:200]}).eq("id", cid)
               .eq("customer", customer).is_("website_other_firm", "null").execute())
        print(f"   WROTE {len(result['updates'])} people, {len(result['flags'])} company flags")
    if not apply:
        print("DRY RUN: nothing was written. Add --apply to write.")


def selftest() -> None:
    companies = {1: {"id": 1, "company_name": "M And M Machine Crafts", "website": "webtel.in"},
                 2: {"id": 2, "company_name": "Kubota Agricultural Machinery India", "website": "escortskubota.com"}}
    people = [{"id": 10, "user_social": "a", "full_name": "Asha", "company_id": 1},
              {"id": 11, "user_social": "b", "full_name": "Ravi", "company_id": 1, "own_company_name": "Kept"},
              {"id": 12, "user_social": "c", "full_name": "Neha", "company_id": 2},
              {"id": 13, "user_social": "d", "full_name": "Old", "company_id": 2}]
    raw = {"a": {"COMPANY NAME": "Webtel Electrosoft", "COMPANY URL": "https://webtel.in", "INDUSTRY": "Tax Software"},
           "b": {"COMPANY NAME": "Webtel Electrosoft", "COMPANY URL": "webtel.in", "INDUSTRY": "Banking"},
           "c": {"COMPANY NAME": "Escorts Kubota Limited", "COMPANY URL": "escortskubota.com"}}
    result = plan(people, companies, raw, frozenset(), {"tax software": {"score": 10}})
    webtel = result["pairs"][("M And M Machine Crafts", "Webtel Electrosoft", "webtel.in", "Tax Software")]
    banking = result["pairs"][("M And M Machine Crafts", "Webtel Electrosoft", "webtel.in", "Banking")]
    rated = plan(people, companies, raw, frozenset(), {"tax software": {"score": 10}, "banking": {"score": 80}})
    banking_rated = rated["pairs"][("M And M Machine Crafts", "Webtel Electrosoft", "webtel.in", "Banking")]
    checks = [
        ("MISMATCH filled", result["updates"][10] == {"own_company_name": "Webtel Electrosoft",
                                                     "own_company_domain": "webtel.in", "company_match": "MISMATCH"}),
        ("a saved value is never overwritten", "own_company_name" not in result["updates"][11]),
        ("SAME_GROUP filled", result["updates"][12]["company_match"] == "SAME_GROUP"),
        ("no saved reply: untouched", 13 not in result["updates"] and result["counts"]["no saved search reply"] == 1),
        ("website of another firm flagged", result["flags"] == {1: "Webtel Electrosoft"}),
        ("distinct pair: people counted, own industry fails -> drop", webtel["people"] == 1 and webtel["drop"]),
        ("SAME_GROUP pair kept", all(not p["drop"] and not p["rate"] for p in result["pairs"].values()
                                     if p["decision"] == "SAME_GROUP")),
        ("unrated MISMATCH industry -> RATE FIRST, listed once to rate",
         banking["rate"] and not banking["drop"] and result["to_rate"] == {"banking": "Banking"}),
        ("after rating a fit -> keep, nothing left to rate", not banking_rated["drop"] and not rated["to_rate"]),
        ("rating cost shown", "1 AI call(s) for 1 industries" in rating_cost({"banking": "Banking"}, {})),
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
