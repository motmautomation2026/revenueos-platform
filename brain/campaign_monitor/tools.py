"""
campaign_monitor/tools.py  -  the reads (and the one stop) of a check, behind one small adapter (the selftest passes
a fake).

    calls_status(c)    Quickhowl GET /campaigns/<ref>                     (quickhowl.campaign_status)
    calls(c)           Quickhowl GET /campaigns/<ref>/calls, every page    (quickhowl.cmd_results, quiet)
    email_status(c)    the email campaign's status now         -> None: no status endpoint in our code yet
    email_results(c)   one row per recipient per step sent     -> None: per-step results are not read (day stalls
                       for email stay unjudged); the real numbers come from crm_results
    whatsapp_status(c) WhatsApp tool GET /campaigns/<ref>: status, pause_reason, messages
    crm_results(c)     (counts, leads) from the CRM views brain_results_campaign / brain_results_lead (027); raises
                       when the CRM cannot be read (the check then waits)
    label(prompt)      ONE LLM call: labels for a batch of replies (results.label_leads)
    stop(c)            only after a person answered 'stop' on campaign_health: Quickhowl pause / WhatsApp cancel;
                       email has no stop the brain may call -> {"stopped": False, "note": ...}
None = not available: the check says so and never calls that a stall.
"""


class RealTools:
    def calls_status(self, campaign: dict) -> dict:
        from quickhowl import campaign_status
        return campaign_status(campaign)

    def calls(self, campaign: dict) -> list[dict]:
        # shortcut: reads every call at each check; pass Quickhowl's 'since' cursor once campaigns get large
        from quickhowl import cmd_results
        return cmd_results(campaign, quiet=True)["calls"]

    def email_status(self, campaign: dict) -> str | None:
        return None

    def email_results(self, campaign: dict) -> list[dict] | None:
        return None

    def whatsapp_status(self, campaign: dict) -> dict:
        import whatsapp_tool
        return whatsapp_tool.call_api("GET", f"/campaigns/{campaign['reference']}",
                                      params={"client_reference": campaign["run"]["customer"]})

    def crm_results(self, campaign: dict) -> tuple[dict | None, list[dict]]:
        from supabase_store import crm_results
        return crm_results(campaign["run"]["customer"], campaign["crm_channel"], campaign["crm_ref"])

    def label(self, prompt: str):
        from campaign_monitor.results import ReplyLabels
        from quickicp import ask_llm
        return ask_llm(ReplyLabels, prompt, "Reply labels")

    def stop(self, campaign: dict) -> dict:
        if campaign["kind"] == "calls":
            from quickhowl import call_api, campaign_params
            return call_api("POST", f"/campaigns/{campaign['reference']}/pause", params=campaign_params(campaign))
        if campaign["kind"] == "whatsapp":
            import whatsapp_tool
            return whatsapp_tool.call_api("POST", f"/campaigns/{campaign['reference']}/cancel",
                                          body={"client_reference": campaign["run"]["customer"]})
        return {"stopped": False, "note": "the email tool has no stop the brain may call: pause it in the email tool"}
