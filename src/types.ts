export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  GEMINI_API_KEY?: string;
  OPENAI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  DEFAULT_PROVIDER?: string;
  DEFAULT_MODEL?: string;
}

export interface CcRecord {
  id: string;
  title: string;
  summary: string;
  content: string;
  author: string;
  license_code: string;
  license_label: string;
  license_url: string;
  source_name: string;
  source_url: string;
  attribution_required: 0 | 1;
  category: string;
  tags: string;
  thumbnail_url: string | null;
  date_created: string | null;
  changes_note: string;
  created_at: string;
}

export interface UsageEntry {
  record: Pick<
    CcRecord,
    | "id"
    | "title"
    | "author"
    | "license_code"
    | "license_label"
    | "license_url"
    | "source_name"
    | "source_url"
    | "attribution_required"
    | "category"
    | "date_created"
    | "changes_note"
    | "thumbnail_url"
  >;
  toolName: string;
  accessCount: number;
  accessType: "search" | "read";
  firstStep: number;
}

export interface ClientMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ChatRequestBody {
  prompt: string;
  history?: ClientMessage[];
  mode?: "auto" | "live" | "demo";
  provider?: "google" | "openai" | "anthropic";
  model?: string;
  /** Optional: allow toggling whether search previews also trigger usage tracking vs full reads only */
  trackSearchResults?: boolean;
}

export interface ArchiveStats {
  total: number;
  cc0: number;
  ccBy: number;
  categories: Array<{ category: string; count: number }>;
}

export interface ProviderStatus {
  id: "google" | "openai" | "anthropic";
  label: string;
  configured: boolean;
  defaultModel: string;
}
