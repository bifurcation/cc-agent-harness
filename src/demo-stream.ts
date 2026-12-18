import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Message,
  type Model,
  type ToolCall,
  type ToolResultMessage,
  type Usage,
} from "@earendil-works/pi-ai";

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

export const DEMO_MODEL: Model<"openai-completions"> = {
  id: "demo-local-loop",
  name: "Demo Multi-Step Loop (no API key)",
  api: "openai-completions",
  provider: "demo" as Model<"openai-completions">["provider"],
  baseUrl: "https://example.invalid",
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 32000,
  maxTokens: 2048,
  reasoning: false,
};

function getMessagesSinceLastUser(messages: readonly Message[]): {
  userText: string;
  toolResults: ToolResultMessage[];
} {
  let lastUserIdx = -1;
  let userText = "";
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user") {
      lastUserIdx = i;
      if (typeof m.content === "string") {
        userText = m.content;
      } else {
        userText = m.content
          .filter((c) => c.type === "text")
          .map((c) => c.text)
          .join(" ");
      }
      break;
    }
  }
  const toolResults: ToolResultMessage[] = [];
  for (let i = lastUserIdx + 1; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "toolResult") toolResults.push(m);
  }
  return { userText, toolResults };
}

function parseJsonFromToolResult(msg: ToolResultMessage): unknown {
  const text = msg.content
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("\n");
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function buildToolCallMessage(toolCalls: ToolCall[]): AssistantMessage {
  return {
    role: "assistant",
    content: toolCalls,
    api: DEMO_MODEL.api,
    provider: DEMO_MODEL.provider,
    model: DEMO_MODEL.id,
    usage: ZERO_USAGE,
    stopReason: "toolUse",
    timestamp: Date.now(),
  };
}

function buildTextMessage(text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: DEMO_MODEL.api,
    provider: DEMO_MODEL.provider,
    model: DEMO_MODEL.id,
    usage: ZERO_USAGE,
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

function chunkText(text: string): string[] {
  const words = text.split(/(\s+)/);
  const chunks: string[] = [];
  let buf = "";
  for (const w of words) {
    buf += w;
    if (buf.length >= 18) {
      chunks.push(buf);
      buf = "";
    }
  }
  if (buf) chunks.push(buf);
  return chunks;
}

/**
 * Deterministic multi-step demo StreamFn running inside the real pi-agent-core
 * Agent loop. It never writes citations manually—so you can see the harness's
 * deterministic usage tracker append CC-BY attributions at turn end.
 */
export const demoStreamFn: StreamFn = (_model, context) => {
  const stream = createAssistantMessageEventStream();

  queueMicrotask(async () => {
    const { userText, toolResults } = getMessagesSinceLastUser(context.messages);
    const searchResults = toolResults.filter((t) => t.toolName === "search_cc_database");
    const readResults = toolResults.filter((t) => t.toolName === "get_cc_item");

    // Step 1: search the CC-0 / CC-BY database
    if (searchResults.length === 0) {
      const lower = userText.toLowerCase();
      let license: "all" | "cc0" | "ccby" = "all";
      if (/\bcc[-\s]?0\s+only\b|\bonly\s+cc[-\s]?0\b|\bno attribution\b/.test(lower)) {
        license = "cc0";
      } else if (/\bcc[-\s]?by\s+only\b|\bonly\s+cc[-\s]?by\b/.test(lower)) {
        license = "ccby";
      }

      const call: ToolCall = {
        type: "toolCall",
        id: `demo-search-${Date.now()}`,
        name: "search_cc_database",
        arguments: {
          query: userText,
          license,
          limit: 6,
        },
      };

      const msg = buildToolCallMessage([call]);
      stream.push({ type: "start", partial: msg });
      stream.push({ type: "toolcall_start", contentIndex: 0, partial: msg });
      stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: call, partial: msg });
      stream.push({ type: "done", reason: "toolUse", message: msg });
      stream.end(msg);
      return;
    }

    // Step 2: fetch full records for a balanced mix of matching items (up to 3)
    if (readResults.length === 0) {
      const parsed = parseJsonFromToolResult(searchResults[0]) as {
        results?: Array<{ id: string; attribution_required: number }>;
      } | null;
      const hits = parsed?.results ?? [];

      if (hits.length > 0) {
        const cc0Hits = hits.filter((h) => h.attribution_required === 0);
        const ccByHits = hits.filter((h) => h.attribution_required === 1);
        const selected: Array<{ id: string }> = [];

        // Pick a balanced mix when both exist so the UI clearly contrasts CC-0 vs CC-BY
        if (cc0Hits.length > 0 && ccByHits.length > 0) {
          selected.push(ccByHits[0], cc0Hits[0]);
          if (ccByHits[1]) selected.push(ccByHits[1]);
          else if (cc0Hits[1]) selected.push(cc0Hits[1]);
        } else {
          selected.push(...hits.slice(0, 3));
        }

        const calls: ToolCall[] = selected.map((hit, idx) => ({
          type: "toolCall",
          id: `demo-read-${Date.now()}-${idx}`,
          name: "get_cc_item",
          arguments: { id: hit.id },
        }));

        const msg = buildToolCallMessage(calls);
        stream.push({ type: "start", partial: msg });
        calls.forEach((call, idx) => {
          stream.push({ type: "toolcall_start", contentIndex: idx, partial: msg });
          stream.push({ type: "toolcall_end", contentIndex: idx, toolCall: call, partial: msg });
        });
        stream.push({ type: "done", reason: "toolUse", message: msg });
        stream.end(msg);
        return;
      }
    }

    // Step 3: synthesize answer purely from the retrieved records (without manual citations)
    const records: Array<{
      id: string;
      title: string;
      summary: string;
      content: string;
      category: string;
      license_label: string;
      attribution_required: number;
      thumbnail_url: string | null;
    }> = [];

    for (const r of readResults) {
      const parsed = parseJsonFromToolResult(r) as {
        record?: (typeof records)[number];
      } | null;
      if (parsed?.record) records.push(parsed.record);
    }

    let answer: string;
    if (records.length === 0) {
      answer =
        `I searched the local Creative Commons archive for "${userText}", but didn't find any matching CC-0 or CC-BY records.\n\n` +
        `Try asking about **coral reefs**, **nebulae / astronomy**, **volcanoes & basalt**, **renewable energy**, **botany**, or **libraries** — or browse the Archive tab to see all available entries.`;
    } else {
      const cc0Count = records.filter((r) => r.attribution_required === 0).length;
      const ccByCount = records.filter((r) => r.attribution_required === 1).length;

      const bullets = records.map((rec) => {
        const excerpt =
          rec.content.length > 260 ? `${rec.content.slice(0, 257).trimEnd()}...` : rec.content;
        const imgLine = rec.thumbnail_url ? `\n\n![${rec.title}](${rec.thumbnail_url})` : "";
        return `- **${rec.title}** (*${rec.category}*): ${excerpt}${imgLine}`;
      });

      const licenseSummary =
        ccByCount > 0 && cc0Count > 0
          ? `This turn pulled **${ccByCount} CC-BY** and **${cc0Count} CC-0** record(s) across a multi-step search + read loop. Notice the model did *not* write any citations manually—the harness deterministically appends attributions below only for the CC-BY items.`
          : ccByCount > 0
            ? `This turn pulled **${ccByCount} CC-BY** record(s) across a multi-step search + read loop. The harness deterministically appends the required TASL attribution block below.`
            : `This turn used only **${cc0Count} CC-0** record(s). Because CC0 places no attribution requirement on reuse, the harness intentionally omits an attribution footer here.`;

      answer = [
        `Here is what I found in the Wikimedia CC-0 / CC-BY archive for **"${userText.trim()}"**:`,
        "",
        ...bullets,
        "",
        `> *Demo Mode note:* ${licenseSummary}`,
      ].join("\n");
    }

    const partial = buildTextMessage("");
    stream.push({ type: "start", partial });
    stream.push({ type: "text_start", contentIndex: 0, partial });

    let accumulated = "";
    for (const chunk of chunkText(answer)) {
      accumulated += chunk;
      const updated = buildTextMessage(accumulated);
      stream.push({ type: "text_delta", contentIndex: 0, delta: chunk, partial: updated });
      await new Promise((resolve) => setTimeout(resolve, 14));
    }

    const finalMsg = buildTextMessage(accumulated);
    stream.push({ type: "text_end", contentIndex: 0, content: accumulated, partial: finalMsg });
    stream.push({ type: "done", reason: "stop", message: finalMsg });
    stream.end(finalMsg);
  });

  return stream;
};
