import type { Metadata } from "next";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { AcceptInvite } from "@/components/accept-invite";

export const metadata: Metadata = { title: "Set your password" };

export default function AcceptInvitePage() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Set your password</CardTitle>
        <CardDescription>Your email is confirmed. One moment, then you choose a password.</CardDescription>
      </CardHeader>
      <CardContent>
        <AcceptInvite />
      </CardContent>
    </Card>
  );
}
