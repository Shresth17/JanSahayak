import Link from "next/link";
import { Button } from "@/shared/ui/Button";
import { Card, CardContent, CardHeader } from "@/shared/ui/Card";

export default function NotFoundPage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4 py-12">
      <Card>
        <CardHeader>
          <h1 className="text-xl font-bold text-ink">404</h1>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-ink-secondary">
            The page you requested could not be found.
          </p>
          <Button asChild className="w-full">
            <Link href="/">Return to portal</Link>
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}
