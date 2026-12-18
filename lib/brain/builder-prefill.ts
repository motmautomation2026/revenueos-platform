import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

// Pre-fill values for the Landing Page and SEO Pages builders, derived from what the project already
// holds — so the owner doesn't retype the company name, website and a description. Read-only, service
// role (the caller must already have checked ownership). Never throws: on any error it returns blanks,
// so the forms simply start empty as before. New, self-contained file — it touches none of the tool
// integrations' own code; a builder reads these as its input defaults.

export type BuilderPrefill = {
  /** The customer / company name (project.customer_name). */
  companyName: string;
  /** The website to match / build SEO onto (own product: the sign-up URL; else blank). */
  websiteUrl: string;
  /** A ready first-draft description for the landing-page prompt. */
  prompt: string;
};

const EMPTY: BuilderPrefill = { companyName: "", websiteUrl: "", prompt: "" };

export async function loadBuilderPrefill(projectId: string): Promise<BuilderPrefill> {
  try {
    const { data } = await createAdminClient()
      .from("revenueos_projects")
      .select("customer_name, project_type, signup_url, description")
      .eq("id", projectId)
      .maybeSingle<{
        customer_name: string | null;
        project_type: string | null;
        signup_url: string | null;
        description: string | null;
      }>();
    if (!data) return { ...EMPTY };

    const companyName = (data.customer_name ?? "").trim();
    const ownProduct = (data.project_type ?? "") === "own_product";
    const websiteUrl = ownProduct ? (data.signup_url ?? "").trim() : "";
    const description = (data.description ?? "").trim();

    const who = companyName || "our company";
    const goal = ownProduct ? "drive sign-ups" : "capture qualified leads";
    const prompt =
      `A clean, modern landing page for ${who}` +
      `${websiteUrl ? ` (${websiteUrl})` : ""} designed to ${goal}: a clear hero with a strong headline, ` +
      `the key benefits, social proof, and a prominent call to action.` +
      (description ? ` About the business: ${description}` : "");

    return { companyName, websiteUrl, prompt };
  } catch {
    return { ...EMPTY };
  }
}
