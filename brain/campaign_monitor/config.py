"""
campaign_monitor/config.py  -  the settings, in one place.
"""

# False (now): a stall is RECORDED as an answered decision (kind campaign_stalled, answer 'raised', decided_by brain):
#   it shows in the platform's activity feed, the log and 'status', and blocks nothing.
# True (later): a stall is OPENED as a decision for a person. Only switch it on when (1) the platform knows the kind
#   (lib/brain/answers.ts + the People's tasks screen) and (2) state_store lets the kind be opened, with an answer
#   'close' can use (e.g. {"seen", "stop"}). Until then state_store refuses to open it (STOPPED, nothing written).
OPEN_ALERTS = False

ALERT_KIND = "campaign_stalled"

# Quickhowl's calling window when the tool does not say (its server default).
CALL_WINDOW = "09:00-19:00 Mon-Sat"
# The launch day only counts if at least this much of the window was left after the launch.
LAUNCH_DAY_MIN_HOURS = 1

# ----- Real results (CRM views, migration 027), guards and labels -----
# A campaign is tracked this many days after its launch (replies and deals keep coming after the sends end).
# Calls and WhatsApp also need the tool to say finished; email has no status endpoint, so age alone ends it.
TRACK_DAYS = {"calls": 7, "email": 30, "whatsapp": 14}

HEALTH_KIND = "campaign_health"          # an OPEN decision: keep | stop. Guards never stop a campaign by themselves.
MIN_SENT = 20                            # rates are judged from this many sends
BOUNCE_MAX = 0.05                        # email bounces / sent above this -> campaign_health
OPT_OUT_MAX = 0.02                       # opt-outs (unsubscribe, STOP, do-not-call) / sent above this -> campaign_health
CALLS_MIN_FOR_FAILING = 10               # this many calls and none answered -> campaign_health
WHATSAPP_BAD_PAUSES = {"failures", "offline"}   # the tool's pause_reason values that need a person
                                                # ('hours', 'daily_limit', 'restart' are normal pacing)
NO_RESULT_DAYS = 7                       # launched this long ago with no reply / answer / interest / deal
# Not a guard: the email tool's mailbox safety hold. Its integration API (what the brain's key can call) does not
# return it (only the app's /mailboxes/{id}/safety-holds, behind a user login). Add a guard when it does.

LABELS = ("interested", "not_now", "not_interested", "wrong_person", "out_of_office", "unsubscribe")
OBJECTIONS = ("commission_only", "internal_hiring", "existing_team", "budget_price", "internal_approval",
              "wrong_fit", "none")       # as the CRM's crm_objection_type, + none
LABEL_BATCH = 20

# Run lock the monitor takes (state_store.take_run_lock, never waiting) while it writes a task's results.
import os as _os
import socket as _socket
LOCK_HOLDER = f"campaign_monitor@{_socket.gethostname()}:{_os.getpid()}"
LOCK_MINUTES = 2                # a killed check frees the run this fast
