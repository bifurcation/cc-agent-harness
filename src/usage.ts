import type { CcRecord, UsageEntry } from "./types.ts";

/**
 * Deterministic, turn-scoped Creative Commons usage tracker.
 *
 * Every CC database record delivered to the LLM during a single agent turn
 * (across any number of LLM calls and tool iterations) is registered here.
 * At the end of the turn, `formatAttributionFooter()` deterministically builds
 * the CC-BY TASL (Title, Author, Source, License) attribution block directly
 * from authoritative database metadata—never trusting the LLM to remember it.
 */
export class TurnUsageTracker {
  private readonly entries = new Map<string, UsageEntry>();

  record(
    record: CcRecord,
    meta: { toolName: string; accessType: "search" | "read"; step: number },
  ): UsageEntry {
    const existing = this.entries.get(record.id);
    if (existing) {
      existing.accessCount += 1;
      if (meta.accessType === "read") {
        existing.accessType = "read";
      }
      return existing;
    }

    const entry: UsageEntry = {
      record: {
        id: record.id,
        title: record.title,
        author: record.author,
        license_code: record.license_code,
        license_label: record.license_label,
        license_url: record.license_url,
        source_name: record.source_name,
        source_url: record.source_url,
        attribution_required: record.attribution_required,
        category: record.category,
        date_created: record.date_created ?? null,
        changes_note: record.changes_note,
        thumbnail_url: record.thumbnail_url,
      },
      toolName: meta.toolName,
      accessCount: 1,
      accessType: meta.accessType,
      firstStep: meta.step,
    };
    this.entries.set(record.id, entry);
    return entry;
  }

  getAll(): UsageEntry[] {
    return [...this.entries.values()];
  }

  getRequiredAttributions(): UsageEntry[] {
    return this.getAll().filter((e) => e.record.attribution_required === 1);
  }

  getCc0Entries(): UsageEntry[] {
    return this.getAll().filter((e) => e.record.attribution_required === 0);
  }

  /**
   * Formats a canonical TASL (Title, Author, Source, License) Markdown block
   * for all CC-BY records consulted in this turn.
   * Returns an empty string when no CC-BY content was used.
   */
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
}
