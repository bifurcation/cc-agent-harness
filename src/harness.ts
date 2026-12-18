import { Agent, type AgentMessage, type AgentTool } from "@earendil-works/pi-agent-core";
import { createModels, type Model } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { Type } from "@sinclair/typebox";
import { getItemById, searchItems } from "./db.ts";
import { DEMO_MODEL, demoStreamFn } from "./demo-stream.ts";
import type { CcRecord, ChatRequestBody, Env, ProviderStatus } from "./types.ts";
import { TurnUsageTracker } from "./usage.ts";

const SYSTEM_PROMPT = [
  "You are an educational research assistant operating inside a Creative Commons good-citizen agent harness.",
  "Always search the Wikimedia CC-0 / CC-BY archive using `search_cc_database` first (which returns IDs, titles, categories, and licenses), then call `get_cc_item` on the 1–3 most relevant entries to read their full descriptions and image URLs.",
  "Answer clearly, concisely, and strictly grounded in the records you read with `get_cc_item`.",
  "When a record retrieved via `get_cc_item` includes a `thumbnail_url` and a visual example would enrich your answer, embed it inline using standard Markdown image syntax `![short caption](thumbnail_url)` with the exact `thumbnail_url` from `get_cc_item`. Never invent or modify image URLs.",
  "IMPORTANT: Do NOT fabricate URLs or manually try to write a Sources/Attributions footer — the harness deterministically tracks every CC-BY record you read via `get_cc_item` during this turn and appends verified TASL attributions automatically when your turn finishes.",
].join(" ");

export function getProviderStatuses(env: Env): ProviderStatus[] {
  return [
    {
      id: "google",
      label: "Google Gemini",
      configured: Boolean(env.GEMINI_API_KEY),
      defaultModel: "gemini-3.5-flash-lite",
    },
    {
      id: "openai",
      label: "OpenAI",
      configured: Boolean(env.OPENAI_API_KEY),
      defaultModel: "gpt-4.1-mini",
    },
    {
      id: "anthropic",
      label: "Anthropic",
      configured: Boolean(env.ANTHROPIC_API_KEY),
      defaultModel: "claude-haiku-4-5",
    },
  ];
}

function resolveLiveRuntime(
  env: Env,
  preferredProvider?: "google" | "openai" | "anthropic",
  preferredModel?: string,
) {
  const statuses = getProviderStatuses(env);
  const envDefault = env.DEFAULT_PROVIDER === "gemini" ? "google" : env.DEFAULT_PROVIDER;
  const candidateOrder = [
    preferredProvider,
    envDefault as "google" | "openai" | "anthropic" | undefined,
    "google" as const,
    "openai" as const,
    "anthropic" as const,
  ].filter((p): p is "google" | "openai" | "anthropic" => Boolean(p));

  const chosen = candidateOrder
    .map((id) => statuses.find((s) => s.id === id))
    .find((s) => s?.configured);

  if (!chosen) return null;

  const models = createModels();
  if (chosen.id === "google") models.setProvider(googleProvider());
  if (chosen.id === "openai") models.setProvider(openaiProvider());
  if (chosen.id === "anthropic") models.setProvider(anthropicProvider());

  const modelId = preferredModel || (chosen.id === envDefault ? env.DEFAULT_MODEL : undefined) || chosen.defaultModel;
  const model = models.getModel(chosen.id, modelId) ?? models.getModel(chosen.id, chosen.defaultModel);
  if (!model) {
    throw new Error(`Model "${modelId}" was not found for provider "${chosen.id}".`);
  }

  const getApiKey = (provider: string): string | undefined => {
    if (provider === "google") return env.GEMINI_API_KEY;
    if (provider === "openai") return env.OPENAI_API_KEY;
    if (provider === "anthropic") return env.ANTHROPIC_API_KEY;
    return undefined;
  };

  return { provider: chosen.id, model: model as Model<any>, models, getApiKey };
}

function toAgentHistory(history: ChatRequestBody["history"] = []): AgentMessage[] {
  const now = Date.now();
  return history
    .filter((m) => m.content && (m.role === "user" || m.role === "assistant"))
    .slice(-12)
    .map((m, idx) => {
      if (m.role === "user") {
        return {
          role: "user" as const,
          content: m.content,
          timestamp: now - (history.length - idx) * 1000,
        };
      }
      return {
        role: "assistant" as const,
        content: [{ type: "text" as const, text: m.content }],
        api: DEMO_MODEL.api,
        provider: DEMO_MODEL.provider,
        model: DEMO_MODEL.id,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop" as const,
        timestamp: now - (history.length - idx) * 1000,
      };
    });
}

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

export async function runAgentTurn(
  env: Env,
  body: ChatRequestBody,
  emit: (event: string, data: unknown) => void,
): Promise<void> {
  const prompt = (body.prompt || "").trim();
  if (!prompt) {
    emit("error", { message: "Prompt cannot be empty." });
    return;
  }

  const requestedMode = body.mode ?? "auto";
  const live = requestedMode === "demo" ? null : resolveLiveRuntime(env, body.provider, body.model);

  if (requestedMode === "live" && !live) {
    emit("error", {
      message:
        "No live LLM API key is configured. Add GEMINI_API_KEY, OPENAI_API_KEY, or ANTHROPIC_API_KEY to .dev.vars, or switch to Demo Mode.",
    });
    return;
  }

  const isDemo = !live;
  const mode = isDemo ? "demo" : "live";
  const providerLabel = isDemo ? "demo" : live.provider;
  const modelLabel = isDemo ? DEMO_MODEL.id : live.model.id;

  // Turn-scoped deterministic usage tracker (fresh for every user turn)
  const tracker = new TurnUsageTracker();
  let stepCounter = 0;

  // Tool 1: FTS5 keyword search over the CC-0 / CC-BY D1 database
  const searchTool: AgentTool<any, { records: CcRecord[]; accessType: "search" }> = {
    name: "search_cc_database",
    label: "Search CC Archive",
    description:
      "Search the local Wikimedia CC-0 and CC-BY archive using full-text search (FTS5). Returns matching IDs, titles, categories, and license labels. Call `get_cc_item` to read full text and image URLs.",
    parameters: Type.Object({
      query: Type.String({ description: "Keywords or question topic to search for." }),
      license: Type.Optional(
        Type.Union([Type.Literal("all"), Type.Literal("cc0"), Type.Literal("ccby")], {
          description: "Optional license filter: all, cc0, or ccby.",
        }),
      ),
      category: Type.Optional(Type.String({ description: "Optional category filter." })),
      limit: Type.Optional(Type.Number({ minimum: 1, maximum: 10, description: "Max results (default 6)." })),
    }),
    async execute(_toolCallId, params) {
      const records = await searchItems(env.DB, {
        query: params.query,
        license: params.license ?? "all",
        category: params.category,
        limit: params.limit ?? 6,
      });

      const payload = {
        query: params.query,
        count: records.length,
        results: records.map(summarizeRecordForTool),
      };

      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        details: { records, accessType: "search" },
      };
    },
  };

  // Tool 2: Read full record content + authoritative license metadata
  const getItemTool: AgentTool<any, { records: CcRecord[]; accessType: "read" }> = {
    name: "get_cc_item",
    label: "Read CC Record",
    description:
      "Retrieve the full text and metadata for a specific item ID returned by search_cc_database.",
    parameters: Type.Object({
      id: Type.String({ description: "The record ID (e.g. commons-12345 or wikidata-Q8072)." }),
    }),
    async execute(_toolCallId, params) {
      const record = await getItemById(env.DB, params.id);
      if (!record) {
        return {
          content: [{ type: "text", text: JSON.stringify({ error: `Record "${params.id}" not found.` }) }],
          details: { records: [], accessType: "read" },
          isError: true,
        };
      }

      return {
        content: [{ type: "text", text: JSON.stringify({ record }, null, 2) }],
        details: { records: [record], accessType: "read" },
      };
    },
  };

  const agent = new Agent({
    initialState: {
      systemPrompt: SYSTEM_PROMPT,
      model: isDemo ? DEMO_MODEL : live.model,
      tools: [searchTool, getItemTool],
      messages: toAgentHistory(body.history),
    },
    streamFn: isDemo ? demoStreamFn : live.models.streamSimple.bind(live.models),
    getApiKey: isDemo ? undefined : live.getApiKey,

    // Deterministic harness interception: runs after EVERY tool execution across
    // all LLM calls in this turn, regardless of what the model says or does.
    afterToolCall: async ({ toolCall, result, isError }) => {
      if (isError) return undefined;
      const details = result.details as { records?: CcRecord[]; accessType?: "search" | "read" } | undefined;
      const records = details?.records ?? [];
      const accessType = details?.accessType ?? "read";

      if (records.length === 0) return undefined;
      if (accessType !== "read") return undefined;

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
  });

  let assistantText = "";
  let streamedError: string | undefined;

  agent.subscribe((event) => {
    if (event.type === "turn_start") {
      stepCounter += 1;
      emit("step", { step: stepCounter });
    } else if (event.type === "tool_execution_start") {
      emit("tool_start", {
        step: stepCounter,
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        args: event.args,
      });
    } else if (event.type === "tool_execution_end") {
      const details = event.result?.details as { records?: CcRecord[]; accessType?: string } | undefined;
      emit("tool_end", {
        step: stepCounter,
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        isError: event.isError,
        durationMs: event.durationMs ?? null,
        recordCount: details?.records?.length ?? 0,
        ccByCount: (details?.records ?? []).filter((r) => r.attribution_required === 1).length,
        cc0Count: (details?.records ?? []).filter((r) => r.attribution_required === 0).length,
        records: (details?.records ?? []).map((r) => ({
          id: r.id,
          title: r.title,
          license_code: r.license_code,
          license_label: r.license_label,
          attribution_required: r.attribution_required,
        })),
      });
    } else if (event.type === "message_update") {
      if (event.assistantMessageEvent.type === "text_delta") {
        const delta = event.assistantMessageEvent.delta;
        assistantText += delta;
        emit("text_delta", { delta });
      }
    } else if (event.type === "message_end" && event.message.role === "assistant") {
      if (event.message.stopReason === "error" && event.message.errorMessage) {
        streamedError = event.message.errorMessage;
      }
    }
  });

  emit("turn_start", {
    mode,
    provider: providerLabel,
    model: modelLabel,
  });

  try {
    await agent.prompt(prompt);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    emit("error", { message });
    return;
  }

  if (streamedError) {
    emit("error", { message: streamedError });
    return;
  }

  // Deterministic turn-end attribution enforcement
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

  emit("done", {
    mode,
    provider: providerLabel,
    model: modelLabel,
    steps: stepCounter,
    finalText: assistantText,
    requiredCount: required.length,
    cc0Count: tracker.getCc0Entries().length,
  });
}
