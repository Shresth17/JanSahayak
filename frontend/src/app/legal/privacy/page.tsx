import Link from "next/link";
import { Button } from "@/shared/ui/Button";
import { Card, CardContent, CardHeader } from "@/shared/ui/Card";

export default function PrivacyNoticePage() {
  return (
    <main className="mx-auto max-w-2xl px-4 py-8">
      <Card>
        <CardHeader>
          <h1 className="text-xl font-bold text-ink">
            Privacy &amp; Data Protection Notice (DPDP)
          </h1>
        </CardHeader>
        <CardContent className="space-y-4 text-sm leading-relaxed text-ink-secondary">
          <p>
            When you sign in to this citizen portal, your mobile number is stored securely in our
            user registry so you can view past submissions, receive status updates, and resume
            conversations.
          </p>
          <p>
            Your mobile number is never placed in URLs, client storage, analytics events, or public
            logs. Any sensitive numbers inside complaint messages are tokenized server-side.
          </p>
          <p>
            You may export a copy of your account data or permanently delete your account at any
            time from the Profile page.
          </p>
          <Button asChild variant="outline">
            <Link href="/login">Back to login</Link>
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}
