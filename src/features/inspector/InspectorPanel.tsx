"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, Database, Eye, EyeOff, Play, RefreshCw, Terminal } from "lucide-react";
import { apiFetch } from "@/core/api/http";
import { InspectorSnapshotSchema, PortalConfigSchema } from "@/core/api/schemas";
import { useChatStore } from "@/features/chat";
import { PORTAL_CONFIG_QUERY_KEY } from "@/shared/hooks/usePortalConfig";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";

const SCENARIOS = [
  {
    id: "happy_path",
    label: "Submit (Happy Path)",
    sampleText: "Water supply has been disrupted in Ward 4 since yesterday.",
  },
  {
    id: "fake_closure",
    label: "Test Fake-Closure",
    sampleText: "My earlier complaint was marked closed without fixing the pump.",
  },
  {
    id: "rti_exclusion",
    label: "Test RTI Exclusion",
    sampleText: "Please share RTI details on last year's contractor tender.",
  },
  {
    id: "missing_location",
    label: "Test Missing Location",
    sampleText: "Streetlight not working",
  },
  {
    id: "duplicate_fold",
    label: "Test Duplicate Fold",
    sampleText: "Main road drainage overflow near market area.",
  },
  {
    id: "review_pending",
    label: "Test Officer Review",
    sampleText: "Mixed jurisdiction issue across highway and municipal boundary.",
  },
  {
    id: "upload_failure",
    label: "Test Upload Failure",
    sampleText: "Testing retry on transient 503 upload failure.",
  },
] as const;

export function InspectorPanel({
  activeConversationId,
  onRunSamplePrompt,
}: {
  activeConversationId?: string;
  onRunSamplePrompt: (text: string, scenario?: string) => Promise<void>;
}): React.ReactElement {
  const queryClient = useQueryClient();
  const [revealPhone, setRevealPhone] = React.useState(false);
  const [tab, setTab] = React.useState<"trace" | "scenarios" | "users">("scenarios");

  const mockScenario = useChatStore((s) => s.mockScenario);
  const setMockScenario = useChatStore((s) => s.setMockScenario);
  const tracesByConv = useChatStore((s) => s.tracesByConv);
  const traces = activeConversationId ? (tracesByConv[activeConversationId] ?? []) : [];

  const {
    data: snapshot,
    refetch: refetchSnapshot,
    isFetching: fetchingUsers,
  } = useQuery({
    queryKey: ["mock-inspector", revealPhone],
    queryFn: () =>
      apiFetch(`/api/mock/inspector?reveal=${revealPhone ? "1" : "0"}`, InspectorSnapshotSchema),
    staleTime: 5_000,
  });

  const handleSwitchCartridge = async (cartridgeId: string) => {
    await apiFetch("/api/mock/cartridge", PortalConfigSchema, {
      method: "POST",
      body: { cartridgeId },
    });
    await queryClient.invalidateQueries({ queryKey: PORTAL_CONFIG_QUERY_KEY });
    await queryClient.invalidateQueries({ queryKey: ["geo"] });
    await refetchSnapshot();
  };

  return (
    <aside
      aria-label="Developer Inspector"
      className="hidden xl:flex w-88 shrink-0 flex-col overflow-hidden rounded-2xl border border-border-subtle bg-surface shadow-xs"
    >
      <div className="flex items-center justify-between border-b border-border-subtle px-3 py-2.5">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-primary" aria-hidden="true" />
          <h2 className="text-sm font-bold text-ink">Pipeline Inspector</h2>
        </div>
        <Badge variant="info">{snapshot?.activeCartridgeId ?? "mock"}</Badge>
      </div>

      <div className="flex border-b border-border-subtle text-xs font-semibold">
        {(
          [
            { id: "scenarios", label: "Scenarios", icon: Play },
            { id: "trace", label: `Trace (${traces.length})`, icon: Activity },
            { id: "users", label: "Users DB", icon: Database },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`flex flex-1 items-center justify-center gap-1 py-2.5 cursor-pointer ${
                active
                  ? "border-b-2 border-primary text-primary bg-primary/5"
                  : "text-ink-secondary hover:bg-surface-muted"
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
        {tab === "scenarios" ? (
          <>
            <div className="space-y-1.5">
              <p className="font-semibold text-ink-secondary">Active Mock Scenario Header</p>
              <div className="flex flex-wrap gap-1.5">
                <Button
                  size="sm"
                  variant={!mockScenario ? "primary" : "outline"}
                  onClick={() => setMockScenario(undefined)}
                  className="min-h-8 px-2.5 text-xs"
                >
                  Auto-heuristic
                </Button>
                {mockScenario ? <Badge variant="warning">{mockScenario}</Badge> : null}
              </div>
            </div>

            <div className="space-y-2">
              <p className="font-semibold text-ink-secondary">1-Click Scenario Triggers</p>
              {SCENARIOS.map((sc) => (
                <div
                  key={sc.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-border-subtle p-2"
                >
                  <button
                    type="button"
                    onClick={() => setMockScenario(sc.id)}
                    className="text-start font-medium text-ink hover:text-primary cursor-pointer"
                  >
                    {sc.label}
                  </button>
                  <Button
                    size="sm"
                    variant="secondary"
                    className="min-h-8 px-2.5 text-xs shrink-0"
                    onClick={() => {
                      setMockScenario(sc.id);
                      void onRunSamplePrompt(sc.sampleText, sc.id);
                    }}
                  >
                    Run
                  </Button>
                </div>
              ))}
            </div>

            <div className="space-y-2 border-t border-border-subtle pt-3">
              <p className="font-semibold text-ink-secondary">Cartridge Switcher</p>
              <div className="flex flex-wrap gap-2">
                {(snapshot?.availableCartridges ?? []).map((cart) => (
                  <Button
                    key={cart.id}
                    size="sm"
                    variant={snapshot?.activeCartridgeId === cart.id ? "primary" : "outline"}
                    className="min-h-9 flex-1 text-xs"
                    onClick={() => void handleSwitchCartridge(cart.id)}
                  >
                    {cart.label}
                  </Button>
                ))}
              </div>
            </div>
          </>
        ) : null}

        {tab === "trace" ? (
          traces.length === 0 ? (
            <p className="text-ink-muted">Send a message to stream LangGraph trace stages.</p>
          ) : (
            <ol className="space-y-2">
              {traces.map((entry) => (
                <li
                  key={entry.id}
                  className="rounded-xl border border-border-subtle bg-canvas p-2.5 space-y-1"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold uppercase text-ink">{entry.trace.stage}</span>
                    <Badge
                      variant={
                        entry.trace.status === "completed"
                          ? "success"
                          : entry.trace.status === "interrupted"
                            ? "warning"
                            : "default"
                      }
                    >
                      {entry.trace.status}
                    </Badge>
                  </div>
                  <p className="text-[11px] text-ink-muted">{entry.trace.duration_ms} ms</p>
                  <pre className="overflow-x-auto rounded bg-surface-muted p-1.5 text-[10px] text-ink-secondary">
                    {JSON.stringify(entry.trace.detail, null, 2)}
                  </pre>
                </li>
              ))}
            </ol>
          )
        ) : null}

        {tab === "users" ? (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <Button
                size="sm"
                variant="outline"
                className="min-h-8 px-2.5 text-xs"
                onClick={() => setRevealPhone((v) => !v)}
              >
                {revealPhone ? (
                  <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{revealPhone ? "Mask phone" : "Reveal phone"}</span>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="min-h-8 px-2 text-xs"
                disabled={fetchingUsers}
                onClick={() => void refetchSnapshot()}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>

            {snapshot?.users.length ? (
              <div className="space-y-2">
                {snapshot.users.map((u) => (
                  <div
                    key={u.id}
                    className="rounded-xl border border-border-subtle bg-canvas p-2.5 space-y-1"
                  >
                    <p className="font-mono font-semibold text-ink">
                      {revealPhone && u.phone_e164 ? u.phone_e164 : u.phone_masked}
                    </p>
                    <p className="text-[11px] text-ink-muted">
                      id: {u.id.slice(0, 14)}… · locale: {u.preferred_locale}
                    </p>
                    <p className="text-[11px] text-ink-secondary">
                      loc: {JSON.stringify(u.default_location)}
                    </p>
                    {Object.keys(u.profile_extra).length > 0 ? (
                      <p className="text-[11px] text-ink-secondary">
                        extra: {JSON.stringify(u.profile_extra)}
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-ink-muted">No users persisted yet.</p>
            )}
          </div>
        ) : null}
      </div>
    </aside>
  );
}
