import type { Metadata } from "next";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata: Metadata = { title: "Accounts are by invitation" };

// Sign-up is by invitation only (2026-12-28): throwaway-email accounts signed up by themselves and used the paid
// AI tools. A project owner adds a person on the project's Access page and sends them a set-a-password link.
export default function SignupPage() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Accounts are by invitation</CardTitle>
        <CardDescription>
          You can&apos;t create an account here. Ask the person who runs your RevenueOS project to give you access.
          They will send you a link to set your password.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Link href="/login" className="text-sm underline-offset-4 hover:underline">
          Back to log in
        </Link>
      </CardContent>
    </Card>
  );
}
