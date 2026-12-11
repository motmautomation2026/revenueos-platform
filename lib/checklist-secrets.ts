// Some checklist answers are secrets, such as the password of the mailbox emails are sent from.
// They are stored with the checklist so they can be used, but they are never sent to the AI
// and never written into the downloadable Excel file: neither needs them.

const SECRET_QUESTION = /\b(pass\s?word|pass\s?code|app\s?password|secret\s?key|api\s?key|auth(?:entication)?\s?token)\b/i;

/** Items that are secret whatever their wording (an older or edited question may not say "password"). */
export const SECRET_CODES = ["SENDER-SMTP-PASSWORD"];

/** True when the question asks for a secret. Decided from the question's own wording. */
export function isSecretQuestion(question: string): boolean {
  return SECRET_QUESTION.test(question);
}

/** True when the item is a secret: by its code, or by its question's wording. */
export function isSecretItem(code: string, question: string): boolean {
  return SECRET_CODES.includes(code) || isSecretQuestion(question);
}

/** What stands in for a secret answer wherever it must not appear. */
export const SECRET_PROVIDED = "(provided; kept hidden)";

/** The answer as it may be shown to the AI or written to a file. */
export function answerForSharing(code: string, question: string, answer: string | null | undefined): string | null {
  if (!isSecretItem(code, question)) return answer ?? null;
  return answer?.trim() ? SECRET_PROVIDED : null;
}

/** The stored secret values (trimmed, non-empty) of a checklist, to scrub from any text sent to the AI. */
export function secretValues(items: { code: string; question: string; answer: string | null }[]): string[] {
  return items
    .filter((item) => isSecretItem(item.code, item.question))
    .map((item) => item.answer?.trim() ?? "")
    // shortcut: values under 4 characters are not scrubbed (they would erase ordinary text); a real
    // mailbox password is longer.
    .filter((value) => value.length >= 4);
}

/** The text with every secret value replaced by "(hidden)", e.g. a password a customer typed into an uploaded file. */
export function scrubSecrets(text: string, secrets: readonly string[]): string {
  return secrets.reduce((out, secret) => out.split(secret).join("(hidden)"), text);
}
