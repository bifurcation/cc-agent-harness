import type { ArchiveStats, CcRecord } from "./types.ts";

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "can", "do", "does",
  "for", "from", "how", "i", "in", "is", "it", "me", "my", "of", "on",
  "or", "our", "please", "show", "some", "tell", "that", "the", "this",
  "to", "us", "was", "what", "when", "where", "which", "who", "why",
  "with", "about", "find", "give", "compare", "explain", "describe",
  "summary", "summarize", "list", "info", "information", "records",
  "items", "database", "archive", "wikimedia", "creative", "commons",
]);

/**
 * Converts a user/tool search string into a safe SQLite FTS5 query.
 * Joins cleaned alphanumeric tokens with OR so partial matches still surface.
 */
export function buildFtsQuery(raw: string): string {
  const tokens = raw
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^-+|-+$/g, ""))
    .filter((t) => t.length >= 2);

  const meaningful = tokens.filter((t) => !STOP_WORDS.has(t));
  const chosen = (meaningful.length > 0 ? meaningful : tokens).slice(0, 8);
  if (chosen.length === 0) return "";

  return chosen.map((t) => `"${t}"*`).join(" OR ");
}

export async function searchItems(
  db: D1Database,
  options: {
    query?: string;
    license?: "all" | "cc0" | "ccby";
    category?: string;
    limit?: number;
  } = {},
): Promise<CcRecord[]> {
  const limit = Math.min(Math.max(options.limit ?? 8, 1), 200);
  const whereClauses: string[] = [];
  const bindings: unknown[] = [];

  if (options.license === "cc0") {
    whereClauses.push("i.attribution_required = 0");
  } else if (options.license === "ccby") {
    whereClauses.push("i.attribution_required = 1");
  }

  if (options.category && options.category !== "all") {
    whereClauses.push("LOWER(i.category) = LOWER(?)");
    bindings.push(options.category);
  }

  const ftsQuery = options.query ? buildFtsQuery(options.query) : "";

  if (ftsQuery) {
    const extraWhere = whereClauses.length > 0 ? `AND ${whereClauses.join(" AND ")}` : "";
    const sql = `
      SELECT i.*
      FROM items_fts f
      JOIN items i ON i.rowid = f.rowid
      WHERE items_fts MATCH ?
      ${extraWhere}
      ORDER BY bm25(items_fts, 4.0, 2.0, 1.5, 2.0, 1.5, 1.0)
      LIMIT ?
    `;
    const stmt = db.prepare(sql).bind(ftsQuery, ...bindings, limit);
    const result = await stmt.all<CcRecord>();
    if (result.results && result.results.length > 0) {
      return result.results;
    }

    // Fallback: substring LIKE match on title/summary/content/category
    const likePattern = `%${options.query!.trim()}%`;
    const likeWhere = [
      "(i.title LIKE ? OR i.summary LIKE ? OR i.content LIKE ? OR i.category LIKE ? OR i.tags LIKE ?)",
      ...whereClauses,
    ].join(" AND ");
    const fallback = await db
      .prepare(`SELECT i.* FROM items i WHERE ${likeWhere} ORDER BY i.title ASC LIMIT ?`)
      .bind(likePattern, likePattern, likePattern, likePattern, likePattern, ...bindings, limit)
      .all<CcRecord>();
    return fallback.results ?? [];
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";
  const result = await db
    .prepare(
      `SELECT i.* FROM items i ${whereSql} ORDER BY i.attribution_required DESC, i.category ASC, i.title ASC LIMIT ?`,
    )
    .bind(...bindings, limit)
    .all<CcRecord>();
  return result.results ?? [];
}

export async function getItemById(db: D1Database, id: string): Promise<CcRecord | null> {
  const result = await db
    .prepare("SELECT * FROM items WHERE id = ? LIMIT 1")
    .bind(id)
    .first<CcRecord>();
  return result ?? null;
}

export async function getArchiveStats(db: D1Database): Promise<ArchiveStats> {
  const counts = await db
    .prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN attribution_required = 0 THEN 1 ELSE 0 END) AS cc0,
        SUM(CASE WHEN attribution_required = 1 THEN 1 ELSE 0 END) AS ccBy
      FROM items
    `)
    .first<{ total: number; cc0: number; ccBy: number }>();

  const cats = await db
    .prepare(`
      SELECT category, COUNT(*) AS count
      FROM items
      GROUP BY category
      ORDER BY count DESC, category ASC
    `)
    .all<{ category: string; count: number }>();

  return {
    total: Number(counts?.total ?? 0),
    cc0: Number(counts?.cc0 ?? 0),
    ccBy: Number(counts?.ccBy ?? 0),
    categories: (cats.results ?? []).map((r) => ({
      category: r.category,
      count: Number(r.count),
    })),
  };
}
