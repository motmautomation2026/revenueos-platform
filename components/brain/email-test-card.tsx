"use client";

import { ToolTest } from "@/components/brain/tool-test";
import { testSenderEmail } from "@/app/(app)/projects/[id]/execution/actions";

/**
 * The Email service card's "Test" row: send one real test email from this project's connected mailbox
 * to an address the owner types in. Reuses the same direct-test action the Email page's sender card uses.
 */
export function EmailTestCard({ projectId }: { projectId: string }) {
  return (
    <ToolTest
      title="Send a test email"
      hint="Sends from this project's connected mailbox to an address you type, so you can check it arrives."
      inputLabel="Your email address"
      placeholder="you@example.com"
      buttonLabel="Send a test email"
      inputType="email"
      run={(target) => testSenderEmail({ projectId, target })}
    />
  );
}
