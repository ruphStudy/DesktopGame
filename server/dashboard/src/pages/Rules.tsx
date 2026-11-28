import { api } from "../api";
import { PageHeader } from "../components/Layout";
import { AsyncBlock, Badge, Card, useApi } from "../components/ui";

export default function Rules() {
  const q = useApi(() => api<{ ruleVersion: number; configVersion: number; engine: string; title: string; body: string; publishedAt: string }>("GET", "/spinner/rules"));
  return (
    <>
      <PageHeader title="Game rules" sub="Published rules shown to players on every terminal" />
      <AsyncBlock q={q}>
        {(r) => (
          <Card
            title={r.title}
            actions={
              <>
                <Badge tone="info">Rules v{r.ruleVersion}</Badge> <Badge tone="info">Settings v{r.configVersion}</Badge>{" "}
                <Badge tone={r.engine === "TARGET_BALANCED_V1" ? "warn" : "muted"}>{r.engine === "TARGET_BALANCED_V1" ? "Strategy game — not random" : "Random draw"}</Badge>
              </>
            }
          >
            <pre className="rules">{r.body}</pre>
            <p className="muted">Published {new Date(r.publishedAt).toLocaleString()}. Each round can be verified at /api/v1/rounds/&lt;roundId&gt;/verification.</p>
          </Card>
        )}
      </AsyncBlock>
    </>
  );
}
