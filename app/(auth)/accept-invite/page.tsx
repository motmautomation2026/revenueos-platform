import type { Metadata } from "next";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { AcceptInvite } from "@/components/accept-invite";

export const metadata: Metadata = { title: "Accept your invitation" };

export default function AcceptInvitePage() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Welcome to RevenueOS</CardTitle>
        <CardDescription>Your email is confirmed. Next you set your password.</CardDescription>
      </CardHeader>
      <CardContent>
        <AcceptInvite />
      </CardContent>
    </Card>
  );
}
