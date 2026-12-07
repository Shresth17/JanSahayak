import Link from "next/link";
import { Button } from "@/shared/ui/Button";
import { Card, CardContent, CardHeader } from "@/shared/ui/Card";

export default function TermsOfServicePage() {
  return (
    <main className="mx-auto max-w-2xl px-4 py-8">
      <Card>
        <CardHeader>
          <h1 className="text-xl font-bold text-ink">Terms of Service</h1>
        </CardHeader>
        <CardContent className="space-y-4 text-sm leading-relaxed text-ink-secondary">
          <p>
            This portal assists citizens with intake, routing, and tracking of service requests and
            grievances. Please avoid sharing third-party personal identifiers inside free-text
            messages unless required for resolution.
          </p>
          <p>
            Non-grievance queries (such as statutory information requests or sub-judice matters) may
            be redirected to the appropriate official channel.
          </p>
          <Button asChild variant="outline">
            <Link href="/login">Back to login</Link>
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}
