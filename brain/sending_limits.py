"""
sending_limits.py  -  the ONE config place for every sending number (sending_limits.json, also read by the platform's
lib/sending-limits.ts) + the project's own Sending limits (Credentials tab, revenueos_projects.sending_limits, 0024).

owner_limits(saved)  the owner's settings over owner_defaults (a missing / invalid value = the default).
env_limits()         the same, from SENDING_LIMITS (JSON) that run_for sets for the customer being run.
"""

import json
import os

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "sending_limits.json"), encoding="utf-8") as _file:
    CONFIG = json.load(_file)

OWNER_DEFAULTS = CONFIG["owner_defaults"]


def owner_limits(saved: dict | None) -> dict:
    out = dict(OWNER_DEFAULTS)
    for key, default in OWNER_DEFAULTS.items():
        value = (saved or {}).get(key) if isinstance(saved, dict) else None
        if isinstance(default, bool):
            out[key] = value if isinstance(value, bool) else default
        elif isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= CONFIG["owner_max"][key]:
            out[key] = value
    return out


def env_limits() -> dict:
    try:
        return owner_limits(json.loads(os.environ.get("SENDING_LIMITS") or "{}"))
    except ValueError:
        return owner_limits(None)


def selftest() -> bool:
    checks = {
        "no setting = the config defaults": owner_limits(None) == OWNER_DEFAULTS,
        "a valid setting wins; invalid / out of range / wrong type = the default":
            owner_limits({"email_per_mailbox_day": 20, "whatsapp_per_phone_day": -1, "skip_warmup": "yes"})
            == {**OWNER_DEFAULTS, "email_per_mailbox_day": 20},
        "skip_warmup must be a real bool": owner_limits({"skip_warmup": True})["skip_warmup"] is True,
        "bool is not a number": owner_limits({"email_per_mailbox_day": True})["email_per_mailbox_day"]
            == OWNER_DEFAULTS["email_per_mailbox_day"],
    }
    os.environ["SENDING_LIMITS"] = "not json"
    checks["unreadable env = defaults"] = env_limits() == OWNER_DEFAULTS
    os.environ["SENDING_LIMITS"] = json.dumps({"whatsapp_per_phone_day": 12})
    checks["env read"] = env_limits()["whatsapp_per_phone_day"] == 12
    import email_tool
    import whatsapp_tool
    test_mode = email_tool.TEST_MODE
    try:
        email_tool.TEST_MODE = False
        os.environ["SENDING_LIMITS"] = json.dumps({"email_per_mailbox_day": 20, "whatsapp_per_phone_day": 12})
        checks["launch: no email campaign daily_limit (each mailbox's own tool cap, the number the plan uses, "
               "whatever the owner's old email number); WhatsApp per campaign = the lower of the config's 30 and "
               "the owner's per phone"] = (
            email_tool.daily_limit(["a", "b"]) is None and email_tool.daily_limit([]) is None
            and whatsapp_tool.campaign_daily_limit() == 12)
        checks["launch: the owner's per-phone limit goes to the WhatsApp tool for the whole number"] = (
            whatsapp_tool.build_request("selftest", [], [])["schedule"]["phone_daily_limit"] == 12)
        os.environ.pop("SENDING_LIMITS")
        checks["launch defaults: no email campaign limit, WhatsApp 30 per campaign"] = (
            email_tool.daily_limit(["a"]) is None and whatsapp_tool.campaign_daily_limit() == 30)
        email_tool.TEST_MODE = True
        checks["test mode: the config's test limit"] = email_tool.daily_limit(["a", "b"]) == CONFIG["email"][
            "test_campaign_daily_limit"]
    finally:
        email_tool.TEST_MODE = test_mode
        os.environ.pop("SENDING_LIMITS", None)
    for label, ok in checks.items():
        print(("PASS " if ok else "FAIL ") + label)
    print(f"\nsending_limits SELFTEST: {'OK' if all(checks.values()) else 'FAILED'}")
    return all(checks.values())


if __name__ == "__main__":
    import sys
    raise SystemExit(0 if len(sys.argv) > 1 and sys.argv[1] == "selftest" and selftest() else 1)
