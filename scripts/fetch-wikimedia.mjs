#!/usr/bin/env node
/**
 * Bulk-fetches 2,000+ verified CC-0 and CC-BY records using Wikimedia's bulk APIs:
 *   1. Wikidata Query Service (SPARQL bulk endpoint, CC0 1.0)
 *   2. Wikimedia Commons MediaWiki API (batched gsrlimit=50 + gsroffset pagination,
 *      polite pacing & automatic 429 retry/backoff)
 *
 * Strictly excludes CC-BY-SA, NC, ND, logos/icons, and records missing author metadata.
 * Writes batched multi-row INSERTs to ./db/seed.sql for fast D1 loading.
 *
 * Usage:
 *   node ./scripts/fetch-wikimedia.mjs
 */

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

const USER_AGENT = "CC-Agent-Harness-Prototype/0.4 (local educational demo)";
const OUTPUT_PATH = resolve(process.cwd(), "db/seed.sql");

// Batched Wikimedia Commons queries (50 files/page, up to `pages` pages each)
const COMMONS_TOPICS = [
  { category: "Astronomy", query: '(nebula OR galaxy OR "deep space" OR supernova OR star)', licenseCat: "CC-BY-4.0", pages: 2, limit: 70 },
  { category: "Astronomy", query: "(moon OR crater OR planet OR eclipse OR comet OR telescope)", licenseCat: "CC-Zero", pages: 2, limit: 60 },
  { category: "Geology", query: "(volcano OR lava OR basalt OR caldera OR eruption OR canyon)", licenseCat: "CC-BY-4.0", pages: 2, limit: 70 },
  { category: "Geology", query: "(volcano OR basalt OR glacier OR mountain OR rock)", licenseCat: "CC-BY-2.0", pages: 2, limit: 60 },
  { category: "Geology", query: "(rock OR mineral OR fossil OR cliff OR crystal)", licenseCat: "CC-Zero", pages: 2, limit: 50 },
  { category: "Botany", query: "(orchid OR fern OR flora OR botanical OR wildflower OR tree)", licenseCat: "CC-BY-4.0", pages: 2, limit: 70 },
  { category: "Botany", query: "(botanical OR plant OR flower OR seed OR leaf)", licenseCat: "CC-Zero", pages: 2, limit: 60 },
  { category: "Oceanography", query: '("coral reef" OR whale OR "sea turtle" OR kelp OR octopus OR fish)', licenseCat: "CC-BY-4.0", pages: 2, limit: 70 },
  { category: "Oceanography", query: "(ocean OR coral OR reef OR coastline OR tidepool)", licenseCat: "CC-BY-2.0", pages: 2, limit: 60 },
  { category: "Wildlife", query: "(owl OR eagle OR butterfly OR hummingbird OR beetle OR fox)", licenseCat: "CC-BY-4.0", pages: 2, limit: 70 },
  { category: "Wildlife", query: "(bird OR frog OR dragonfly OR deer OR mammal)", licenseCat: "CC-BY-2.0", pages: 2, limit: 60 },
  { category: "Renewable Energy", query: '("solar panel" OR "wind turbine" OR geothermal OR hydroelectric OR solar)', licenseCat: "CC-BY-4.0", pages: 2, limit: 60 },
  { category: "Renewable Energy", query: '("wind turbine" OR "solar farm" OR solar OR wind)', licenseCat: "CC-BY-2.0", pages: 1, limit: 40 },
  { category: "Architecture", query: "(observatory OR lighthouse OR library OR cathedral OR bridge OR dome)", licenseCat: "CC-BY-4.0", pages: 2, limit: 70 },
  { category: "Architecture", query: "(bridge OR dome OR library OR arch OR tower)", licenseCat: "CC-BY-2.0", pages: 1, limit: 40 },
  { category: "History", query: "(manuscript OR astrolabe OR fossil OR map OR engraving OR painting)", licenseCat: "CC-Zero", pages: 2, limit: 60 },
  { category: "History", query: "(ruins OR amphitheater OR artifact OR museum OR temple)", licenseCat: "CC-BY-4.0", pages: 2, limit: 60 },
];

// Fast, indexed Wikidata SPARQL bulk queries (all Wikidata structured data is CC0 1.0)
const WIKIDATA_SPARQL_QUERIES = [
  {
    category: "Astronomy",
    tags: "astronomy space planet moon star nebula galaxy",
    query: `
      SELECT DISTINCT ?item ?itemLabel ?itemDescription ?sitelinks WHERE {
        VALUES ?type { wd:Q634 wd:Q2537 wd:Q318 wd:Q42372 wd:Q3559 wd:Q130221 }
        ?item wdt:P31 ?type .
        ?item wikibase:sitelinks ?sitelinks .
        FILTER(?sitelinks >= 12)
        SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
      }
      ORDER BY DESC(?sitelinks)
      LIMIT 300
    `,
  },
  {
    category: "Geology",
    tags: "geology volcano mountain mineral glacier landform",
    query: `
      SELECT DISTINCT ?item ?itemLabel ?itemDescription ?sitelinks WHERE {
        VALUES ?type { wd:Q8072 wd:Q8502 wd:Q35666 wd:Q7946 }
        ?item wdt:P31 ?type .
        ?item wikibase:sitelinks ?sitelinks .
        FILTER(?sitelinks >= 25)
        SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
      }
      ORDER BY DESC(?sitelinks)
      LIMIT 300
    `,
  },
  {
    category: "Oceanography",
    tags: "oceanography sea ocean strait bay island marine",
    query: `
      SELECT DISTINCT ?item ?itemLabel ?itemDescription ?sitelinks WHERE {
        VALUES ?type { wd:Q9430 wd:Q165 wd:Q37901 wd:Q39594 }
        ?item wdt:P31 ?type .
        ?item wikibase:sitelinks ?sitelinks .
        FILTER(?sitelinks >= 20)
        SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
      }
      ORDER BY DESC(?sitelinks)
      LIMIT 250
    `,
  },
  {
    category: "Architecture",
    tags: "architecture bridge lighthouse museum library observatory",
    query: `
      SELECT DISTINCT ?item ?itemLabel ?itemDescription ?sitelinks WHERE {
        VALUES ?type { wd:Q12280 wd:Q39715 wd:Q33506 wd:Q7075 wd:Q62832 }
        ?item wdt:P31 ?type .
        ?item wikibase:sitelinks ?sitelinks .
        FILTER(?sitelinks >= 25)
        SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
      }
      ORDER BY DESC(?sitelinks)
      LIMIT 300
    `,
  },
  {
    category: "Wildlife",
    tags: "wildlife animal bird mammal fish species",
    query: `
      SELECT DISTINCT ?item ?itemLabel ?itemDescription ?sitelinks WHERE {
        ?item wdt:P31 wd:Q16521 .
        ?item wdt:P105 wd:Q7432 .
        ?item wikibase:sitelinks ?sitelinks .
        FILTER(?sitelinks >= 55)
        SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
      }
      ORDER BY DESC(?sitelinks)
      LIMIT 300
    `,
  },
  {
    category: "Renewable Energy",
    tags: "renewable energy power plant solar wind hydro",
    query: `
      SELECT DISTINCT ?item ?itemLabel ?itemDescription ?sitelinks WHERE {
        VALUES ?type { wd:Q12705 wd:Q2298412 wd:Q194356 wd:Q1411996 }
        ?item wdt:P31|wdt:P279 ?type .
        ?item wikibase:sitelinks ?sitelinks .
        FILTER(?sitelinks >= 5)
        SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
      }
      ORDER BY DESC(?sitelinks)
      LIMIT 200
    `,
  },
  {
    category: "History",
    tags: "history world heritage monument archaeological site",
    query: `
      SELECT DISTINCT ?item ?itemLabel ?itemDescription ?sitelinks WHERE {
        ?item wdt:P31 wd:Q839954 .
        ?item wikibase:sitelinks ?sitelinks .
        FILTER(?sitelinks >= 25)
        SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
      }
      ORDER BY DESC(?sitelinks)
      LIMIT 250
    `,
  },
];

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function decodeHtmlEntities(str = "") {
  return String(str)
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 && code < 1114111 ? String.fromCodePoint(code) : "";
    });
}

function stripHtml(input = "") {
  return decodeHtmlEntities(decodeHtmlEntities(input))
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sqlString(value) {
  if (value === null || value === undefined || value === "") return "NULL";
  return `'${String(value).replace(/'/g, "''")}'`;
}

function normalizeLicense(shortName = "", usageTerms = "", licenseUrl = "") {
  const combined = `${shortName} ${usageTerms}`.trim().toUpperCase();

  if (/\bSA\b|SHARE.?ALIKE|\bNC\b|NON.?COMMERCIAL|\bND\b|NO.?DERIV|GFDL|COPYRIGHTED|FAIR USE/i.test(combined)) {
    return null;
  }

  if (/\bCC0\b|CC-0|PUBLIC DOMAIN DEDICATION/.test(combined)) {
    return {
      code: "CC0-1.0",
      label: "CC0 1.0 Universal",
      url: "https://creativecommons.org/publicdomain/zero/1.0/",
      attributionRequired: 0,
    };
  }

  const byMatch = combined.match(/CC[\s-]?BY[\s-]?(4\.0|3\.0|2\.5|2\.0)/);
  if (byMatch) {
    const ver = byMatch[1];
    const normalizedUrl =
      licenseUrl && licenseUrl.startsWith("http")
        ? licenseUrl
        : `https://creativecommons.org/licenses/by/${ver}/`;
    return {
      code: `CC-BY-${ver}`,
      label: `CC BY ${ver}`,
      url: normalizedUrl,
      attributionRequired: 1,
    };
  }

  return null;
}

function cleanTitle(rawTitle = "") {
  return stripHtml(rawTitle)
    .replace(/^File:/i, "")
    .replace(/\.[a-zA-Z0-9]{2,5}$/, "")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanDate(raw = "") {
  const text = stripHtml(raw);
  if (!text) return null;
  const iso = text.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (iso) return iso[1];
  const ym = text.match(/\b(\d{4}-\d{2})\b/);
  if (ym) return ym[1];
  const y = text.match(/\b(1[5-9]\d{2}|20\d{2})\b/);
  if (y) return y[1];
  return text.length <= 32 ? text : text.slice(0, 32).trim();
}

async function fetchJson(url, headers = {}, retries = 3) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json", ...headers },
        signal: controller.signal,
      });
      if (res.status === 429 && attempt < retries) {
        const retryAfter = Number(res.headers.get("retry-after") || "0");
        const backoff = Math.max(retryAfter * 1000, 2500 * (attempt + 1));
        await sleep(backoff);
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error("Exhausted retries");
}

async function fetchWikidataSparqlBatch(spec) {
  const url = `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(spec.query)}`;
  const data = await fetchJson(url, { Accept: "application/sparql-results+json" });
  const bindings = data?.results?.bindings || [];
  const items = [];

  for (const row of bindings) {
    const uri = row.item?.value || "";
    const qid = uri.split("/").pop();
    const label = row.itemLabel?.value?.trim();
    const desc = row.itemDescription?.value?.trim();
    if (!qid || !/^Q\d+$/.test(qid) || !label || !desc) continue;
    if (/^Q\d+$/.test(label)) continue;

    const sitelinks = Number(row.sitelinks?.value || 0);
    items.push({
      id: `wikidata-${qid}`,
      title: `${label} (Wikidata ${qid})`,
      summary: `${label}: ${desc.charAt(0).toUpperCase() + desc.slice(1)}.`,
      content: `Wikidata structured entry for "${label}" (${qid}): ${desc}. Referenced across ${sitelinks} Wikimedia projects. Dedicated to the public domain under Creative Commons CC0 1.0 Universal.`,
      author: "Wikidata contributors",
      license_code: "CC0-1.0",
      license_label: "CC0 1.0 Universal",
      license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
      source_name: "Wikidata",
      source_url: `https://www.wikidata.org/wiki/${qid}`,
      attribution_required: 0,
      category: spec.category,
      tags: `${spec.tags} wikidata cc0-1.0 ${label.toLowerCase()}`,
      thumbnail_url: null,
      date_created: null,
      changes_note: "Structured description summarized by an AI agent.",
    });
  }
  return items;
}

async function fetchCommonsPage(topic, offset = 0) {
  const gsrsearch = `${topic.query} incategory:"${topic.licenseCat}" filetype:bitmap`;
  const params = new URLSearchParams({
    action: "query",
    format: "json",
    generator: "search",
    gsrnamespace: "6",
    gsrsearch,
    gsrlimit: "50",
    gsroffset: String(offset),
    prop: "imageinfo",
    iiprop: "url|extmetadata|mime",
    iiurlwidth: "640",
    origin: "*",
  });
  const url = `https://commons.wikimedia.org/w/api.php?${params.toString()}`;
  const data = await fetchJson(url);
  const pages = Object.values(data?.query?.pages || {});
  const results = [];

  for (const page of pages) {
    const info = page?.imageinfo?.[0];
    if (!info || !info.extmetadata) continue;
    const meta = info.extmetadata;

    const license = normalizeLicense(
      meta.LicenseShortName?.value || "",
      meta.UsageTerms?.value || "",
      meta.LicenseUrl?.value || "",
    );
    if (!license) continue;

    const title = cleanTitle(meta.ObjectName?.value || page.title || "");
    if (!title || title.length < 5) continue;
    if (/\b(logo|icon|symbol|flag of|coat of arms|watermark|banner|screenshot|diagram of)\b/i.test(title)) continue;

    const description = stripHtml(meta.ImageDescription?.value || "");
    const author = stripHtml(meta.Artist?.value || "");
    if (!description || description.length < 40 || description.length > 2200) continue;
    if (!author || author.length < 2 || author.length > 140) continue;
    if (/unknown author|anonymous|not specified/i.test(author)) continue;

    const summary =
      description.length > 190 ? `${description.slice(0, 187).trimEnd()}...` : description;

    const dateCreated = cleanDate(meta.DateTimeOriginal?.value || meta.DateTime?.value || "");
    const categories = stripHtml(meta.Categories?.value || "")
      .split("|")
      .map((s) => s.trim())
      .filter((s) => s && !/^(CC-|Flickr|Files from|Images from|Pages with|Self-published|Media from)/i.test(s))
      .slice(0, 6)
      .join(", ");

    const contentParts = [
      description,
      dateCreated ? `Date created: ${dateCreated}.` : "",
      categories ? `Categories: ${categories}.` : "",
    ].filter(Boolean);

    const sourceUrl =
      info.descriptionurl ||
      `https://commons.wikimedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, "_"))}`;

    const keywordTags = topic.query.replace(/[()"]/g, "").replace(/\bOR\b/g, " ").toLowerCase();

    results.push({
      id: `commons-${page.pageid}`,
      title,
      summary,
      content: contentParts.join(" "),
      author,
      license_code: license.code,
      license_label: license.label,
      license_url: license.url,
      source_name: "Wikimedia Commons",
      source_url: sourceUrl,
      attribution_required: license.attributionRequired,
      category: topic.category,
      tags: `${topic.category.toLowerCase()} ${keywordTags} wikimedia commons ${license.code.toLowerCase()}`,
      thumbnail_url: info.thumburl || null,
      date_created: dateCreated,
      changes_note: "Description and metadata summarized by an AI agent.",
    });
  }
  return { results, hasMore: Boolean(data?.continue?.gsroffset) };
}

async function main() {
  const byId = new Map();

  for (const spec of WIKIDATA_SPARQL_QUERIES) {
    console.log(`SPARQL Wikidata (${spec.category})...`);
    try {
      const items = await fetchWikidataSparqlBatch(spec);
      let added = 0;
      for (const item of items) {
        if (byId.has(item.id)) continue;
        byId.set(item.id, item);
        added++;
      }
      console.log(`  +${added} Wikidata CC0 entries (total ${byId.size})`);
    } catch (err) {
      console.warn(`  Warning: SPARQL failed for ${spec.category}: ${err.message}`);
    }
    await sleep(400);
  }

  for (const topic of COMMONS_TOPICS) {
    console.log(`Commons API (${topic.category} / ${topic.licenseCat})...`);
    const authorCounts = new Map();
    let added = 0;
    for (let p = 0; p < topic.pages; p++) {
      try {
        await sleep(1400);
        const { results, hasMore } = await fetchCommonsPage(topic, p * 50);
        for (const item of results) {
          if (byId.has(item.id)) continue;
          const ak = item.author.toLowerCase();
          const prev = authorCounts.get(ak) || 0;
          if (prev >= 4) continue;
          authorCounts.set(ak, prev + 1);
          byId.set(item.id, item);
          added++;
          if (added >= topic.limit) break;
        }
        if (added >= topic.limit || !hasMore) break;
      } catch (err) {
        console.warn(`  Warning: Commons page ${p + 1} failed for ${topic.category}/${topic.licenseCat}: ${err.message}`);
        break;
      }
    }
    console.log(`  +${added} Commons records (total ${byId.size})`);
  }

  const allItems = [...byId.values()];
  const cc0Count = allItems.filter((i) => i.attribution_required === 0).length;
  const ccByCount = allItems.filter((i) => i.attribution_required === 1).length;

  const lines = [
    "-- Auto-generated by scripts/fetch-wikimedia.mjs (bulk Wikidata SPARQL + Wikimedia Commons API)",
    `-- Total records: ${allItems.length} (${cc0Count} CC-0, ${ccByCount} CC-BY)`,
    "-- Strictly filtered to CC-0 and CC-BY licenses (excludes CC-BY-SA, NC, ND).",
    "",
  ];

  // Batch 25 rows per INSERT for fast D1 local & remote execution
  const BATCH_SIZE = 25;
  for (let i = 0; i < allItems.length; i += BATCH_SIZE) {
    const batch = allItems.slice(i, i + BATCH_SIZE);
    const valuesSql = batch
      .map(
        (item) =>
          `(${[
            sqlString(item.id),
            sqlString(item.title),
            sqlString(item.summary),
            sqlString(item.content),
            sqlString(item.author),
            sqlString(item.license_code),
            sqlString(item.license_label),
            sqlString(item.license_url),
            sqlString(item.source_name),
            sqlString(item.source_url),
            item.attribution_required,
            sqlString(item.category),
            sqlString(item.tags),
            sqlString(item.thumbnail_url),
            sqlString(item.date_created),
            sqlString(item.changes_note),
          ].join(", ")})`,
      )
      .join(",\n  ");
    lines.push(
      `INSERT OR REPLACE INTO items (id, title, summary, content, author, license_code, license_label, license_url, source_name, source_url, attribution_required, category, tags, thumbnail_url, date_created, changes_note) VALUES\n  ${valuesSql};`,
    );
  }

  writeFileSync(OUTPUT_PATH, `${lines.join("\n")}\n`, "utf8");
  console.log(`\nWrote ${OUTPUT_PATH}`);
  console.log(`Summary: ${allItems.length} records (${cc0Count} CC-0, ${ccByCount} CC-BY)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
