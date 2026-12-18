# Commons Citizen — CC-0 / CC-BY Agent Harness

An agent harness built on **`@earendil-works/pi-agent-core`**, **Cloudflare Workers**, and **D1 (SQLite + FTS5)** that demonstrates how an AI agent can be a good citizen with Creative Commons content through **deterministic, turn-scoped usage tracking**.

Live demo: **https://cc-agent-harness.ipvsx.workers.dev**

---

## How Usage Tracking & Citations Work (Code Guide)

Rather than asking the LLM to remember license metadata or write citations itself, the harness treats attribution as **deterministic provenance tracking** in code around the `pi-agent-core` loop.

### 1. Keep search results index-only (`src/harness.ts`)

`search_cc_database` returns only lightweight index fields (`id`, `title`, `category`, `license_label`, `attribution_required`, `source_name`) via `summarizeRecordForTool` (`src/harness.ts:119-128`). Full descriptions, authors, license URLs, and `thumbnail_url` are only returned when the model calls `get_cc_item` (`src/harness.ts:199-222`):

```ts
// src/harness.ts — search_cc_database returns index metadata only
function summarizeRecordForTool(record: CcRecord) {
  return {
    id: record.id,
    title: record.title,
    category: record.category,
    license_label: record.license_label,
    attribution_required: record.attribution_required,
    source_name: record.source_name,
  };
}
```

And `get_cc_item` attaches the authoritative `CcRecord` to `result.details` with `accessType: "read"` (`src/harness.ts:217-220`):

```ts
return {
  content: [{ type: "text", text: JSON.stringify({ record }, null, 2) }],
  details: { records: [record], accessType: "read" },
};
```

### 2. Intercept every tool execution with `afterToolCall` (`src/harness.ts`)

At the start of every user turn, `runAgentTurn` creates a fresh `TurnUsageTracker` (`const tracker = new TurnUsageTracker()`, `src/harness.ts:159`). When configuring `new Agent(...)` from `@earendil-works/pi-agent-core`, its `afterToolCall` hook (`src/harness.ts:235-259`) runs after **every** tool call across **all** LLM iterations in that turn:

```ts
// src/harness.ts — deterministic interception inside pi-agent-core's Agent
afterToolCall: async ({ toolCall, result, isError }) => {
  if (isError) return undefined;
  const details = result.details as { records?: CcRecord[]; accessType?: "search" | "read" } | undefined;
  const records = details?.records ?? [];
  const accessType = details?.accessType ?? "read";

  if (records.length === 0) return undefined;
  if (accessType !== "read") return undefined; // Only track full get_cc_item reads

  for (const rec of records) {
    tracker.record(rec, {
      toolName: toolCall.name,
      accessType,
      step: stepCounter,
    });
  }

  emit("usage_update", {
    entries: tracker.getAll(),
    cc0Count: tracker.getCc0Entries().length,
    ccByCount: tracker.getRequiredAttributions().length,
  });

  return undefined;
},
```

### 3. Deduplicate & format TASL attributions (`src/usage.ts`)

`TurnUsageTracker` (`src/usage.ts:12-96`) deduplicates records by `record.id` across the turn, separates `CC-BY` (`attribution_required === 1`) from `CC-0` (`attribution_required === 0`), and formats a canonical **TASL** (*Title, Author, Source, License*) Markdown block directly from D1 metadata:

```ts
// src/usage.ts — deterministic TASL Markdown formatter
formatAttributionFooter(): string {
  const required = this.getRequiredAttributions();
  if (required.length === 0) return "";

  const lines = [
    "",
    "",
    "---",
    "",
    "### Sources & Attributions (CC-BY)",
    "",
    ...required.map((entry, idx) => {
      const r = entry.record;
      const safeTitle = r.title.replace(/[\[\]]/g, "");
      const datePart = r.date_created ? ` · **Date:** ${r.date_created}` : "";
      return [
        `${idx + 1}. **"${safeTitle}"**`,
        `   - **Author:** ${r.author}`,
        `   - **Source:** [${r.source_name}](${r.source_url})${datePart}`,
        `   - **License:** [${r.license_label}](${r.license_url}) (${r.license_url})`,
        `   - **Changes:** ${r.changes_note}`,
      ].join("\n");
    }),
  ];

  return lines.join("\n");
}
```

### 4. Enforce attribution at turn end & render cards (`src/harness.ts`, `public/app.js`)

After `await agent.prompt(prompt)` finishes (`src/harness.ts:327-341`), the harness appends `attributionFooter` to the stored assistant text and emits the structured `attributions` SSE event to the browser:

```ts
// src/harness.ts — turn-end enforcement
const required = tracker.getRequiredAttributions();
const attributionFooter = tracker.formatAttributionFooter();

if (attributionFooter) {
  assistantText += attributionFooter;
  emit("text_delta", { delta: attributionFooter, isDeterministicAttribution: true });
}

emit("attributions", {
  required,
  cc0Consulted: tracker.getCc0Entries(),
  appended: Boolean(attributionFooter),
  markdownFooter: attributionFooter,
});
```

On the client (`public/app.js`), `handleSseBlock` ignores `isDeterministicAttribution` deltas in the prose body and instead renders `turn.attributions` as structured TASL citation cards via `renderAttributionBlockHtml(turn)` (complete with thumbnails, clickable license links, and a **Copy citations** button), while `turn.cc0Consulted` is shown as *"CC-0 only — no attribution required"* when no CC-BY items were read.

---

## Project Structure

- `db/schema.sql` — D1 SQLite schema + external-content `FTS5` virtual table (`items_fts`) and triggers
- `db/seed.sql` — 2,233 verified Wikimedia Commons & Wikidata records (2,023 CC-0, 210 CC-BY)
- `scripts/fetch-wikimedia.mjs` — Bulk loader using Wikidata SPARQL + Wikimedia Commons API (strictly filtering out `CC-BY-SA`, `NC`, and `ND`)
- `src/index.ts` — Cloudflare Worker router (`/api/health`, `/api/items`, `/api/chat` SSE, static `ASSETS`)
- `src/db.ts` — FTS5 `bm25()` search and D1 query helpers
- `src/usage.ts` — `TurnUsageTracker` and TASL Markdown formatter
- `src/harness.ts` — `pi-agent-core` `Agent` setup, tools, `afterToolCall` hook, and turn-end enforcement
- `src/demo-stream.ts` — Deterministic multi-step `StreamFn` used when no API key is configured
- `public/` — Minimal streaming web UI, inline image `<figure>` rendering, TASL citation cards, Archive browser, and collapsible Usage Details panel

---

## Run Locally

```bash
npm install
npm run db:setup:local
npm run dev
```

To enable a live LLM (`google`, `openai`, or `anthropic`), copy `.dev.vars.example` to `.dev.vars` and set `GEMINI_API_KEY`, `OPENAI_API_KEY`, or `ANTHROPIC_API_KEY`. Without a key, the harness runs in **Demo Loop** mode using the exact same `pi-agent-core` loop, D1 tools, and deterministic attribution tracker.

## Deploy to Cloudflare Workers

```bash
npx wrangler d1 create cc-commons-db
# Put the returned database_id into wrangler.jsonc
npx wrangler d1 execute cc-commons-db --remote --file=./db/schema.sql
npx wrangler d1 execute cc-commons-db --remote --file=./db/seed.sql
npx wrangler secret put GEMINI_API_KEY
npm run deploy
```
