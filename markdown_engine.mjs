/**
 * Markfold Pure Client-Side HTML/Web-to-Markdown & Obsidian Vault Engine (ESM — Node 24 & Browser, zero deps).
 */

const ENTITY_MAP = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
};

const TRACKING_PARAM_PREFIXES = ["utm_", "mc_"];
const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "igshid",
  "ref",
  "ref_src",
  "source",
]);

function safeFromCodePoint(num, fallback) {
  if (!Number.isInteger(num) || num < 0 || num > 0x10ffff || (num >= 0xd800 && num <= 0xdfff)) {
    return fallback;
  }
  return String.fromCodePoint(num);
}

export function decodeHtmlEntities(str) {
  return String(str ?? "")
    .replace(/&#(\d+);/g, (full, dec) => safeFromCodePoint(Number(dec), full))
    .replace(/&#x([0-9a-f]+);/gi, (full, hex) => safeFromCodePoint(parseInt(hex, 16), full))
    .replace(/&([a-z]+);/gi, (full, name) => ENTITY_MAP[name.toLowerCase()] ?? full);
}

function stripTagsPlain(html) {
  return decodeHtmlEntities(
    String(html ?? "")
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/\s+/g, " ")
    .trim();
}

function findMatchingClose(html, startPos, tagName) {
  const openRe = new RegExp(`<\\/?${tagName}\\b[^>]*>`, "gi");
  openRe.lastIndex = startPos;
  let depth = 0;
  let m;
  while ((m = openRe.exec(html))) {
    if (m[0].startsWith("</")) {
      depth--;
      if (depth === 0) return m.index + m[0].length;
    } else if (!m[0].endsWith("/>")) {
      depth++;
    }
  }
  return -1;
}

function removeBlocksBySelectorPattern(html, openTagRegex, tagNameGroupIndex = 1) {
  let out = html;
  let safety = 0;
  while (safety++ < 200) {
    openTagRegex.lastIndex = 0;
    const m = openTagRegex.exec(out);
    if (!m) break;
    const tag = m[tagNameGroupIndex].toLowerCase();
    if (tag === "html" || tag === "body" || tag === "main" || tag === "article") {
      // Skip removing top-level document/main containers even if noisy classes exist on wrapper
      out = out.slice(0, m.index) + `<${tag}>` + out.slice(m.index + m[0].length);
      continue;
    }
    const end = findMatchingClose(out, m.index, tag);
    if (end === -1) {
      out = out.slice(0, m.index) + out.slice(m.index + m[0].length);
    } else {
      const innerSlice = out.slice(m.index + m[0].length, end);
      if (/<(?:article|main)\b/i.test(innerSlice)) {
        out = out.slice(0, m.index) + `<${tag}>` + out.slice(m.index + m[0].length);
      } else {
        out = out.slice(0, m.index) + "\n" + out.slice(end);
      }
    }
  }
  return out;
}

/**
 * Strip scripts, styles, nav, footer, aside, iframes, HTML comments, and cookie/ad/newsletter banners.
 */
export function stripNoiseHtml(html) {
  let out = String(html ?? "").replace(/<!--[\s\S]*?-->/g, "");
  for (const tag of ["script", "style", "noscript", "svg", "nav", "footer", "aside", "iframe"]) {
    const re = new RegExp(`<(${tag})\\b[^>]*>`, "gi");
    out = removeBlocksBySelectorPattern(out, re, 1);
  }
  const noiseAttrRe =
    /<([a-z0-9-]+)\b[^>]*(?:class|id)\s*=\s*["'][^"']*(?:cookie|banner|advert|ad-slot|sidebar|newsletter|subscribe-box|promo-bar)[^"']*["'][^>]*>/gi;
  out = removeBlocksBySelectorPattern(out, noiseAttrRe, 1);
  return out;
}

/**
 * Remove analytics/tracking parameters (utm_*, fbclid, gclid, etc.) while leaving core URL intact.
 */
export function cleanTrackingUrl(rawUrl) {
  const s = decodeHtmlEntities(String(rawUrl ?? "").trim());
  if (!s || s.startsWith("#") || s.startsWith("/") || s.startsWith("mailto:")) return s;
  try {
    const u = new URL(s);
    const keep = new URLSearchParams();
    for (const [k, v] of u.searchParams.entries()) {
      const low = k.toLowerCase();
      const isPrefix = TRACKING_PARAM_PREFIXES.some((p) => low.startsWith(p));
      if (!isPrefix && !TRACKING_PARAMS.has(low)) {
        keep.append(k, v);
      }
    }
    const qs = keep.toString();
    u.search = qs ? `?${qs}` : "";
    return u.toString();
  } catch {
    return s;
  }
}

function tableHtmlToMarkdown(tableHtml) {
  const rows = [];
  for (const tr of tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [];
    for (const cell of tr[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)) {
      cells.push(stripTagsPlain(cell[1]).replace(/\|/g, "\\|"));
    }
    if (cells.length) rows.push(cells);
  }
  if (!rows.length) return "";
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  const norm = rows.map((r) => {
    const copy = r.slice();
    while (copy.length < width) copy.push("");
    return copy;
  });
  const header = `| ${norm[0].join(" | ")} |`;
  const sep = `| ${norm[0].map(() => "---").join(" | ")} |`;
  const body = norm.slice(1).map((r) => `| ${r.join(" | ")} |`);
  return [header, sep, ...body].join("\n");
}

function extractAttr(attrs, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const m = String(attrs || "").match(re);
  return m ? decodeHtmlEntities(m[1] ?? m[2] ?? m[3] ?? "") : "";
}

/**
 * Convert HTML markup into clean GitHub-Flavored Markdown with fenced code blocks, tables, and lists.
 */
export function htmlToMarkdown(html, options = {}) {
  const { stripNoise = true, cleanLinks = true } = options;
  let src = stripNoise ? stripNoiseHtml(html) : String(html ?? "");

  // Protect fenced code blocks & tables via placeholder tokens so inline rules never corrupt code/pipes
  const blocks = [];
  const hold = (content) => {
    const idx = blocks.length;
    blocks.push(content);
    return `\n\n@@MARKFOLD_BLOCK_${idx}@@\n\n`;
  };

  src = src.replace(/<pre\b([^>]*)>([\s\S]*?)<\/pre>/gi, (_, preAttrs, inner) => {
    const codeMatch = inner.match(/^[\s]*<code\b([^>]*)>([\s\S]*?)<\/code>[\s]*$/i);
    const attrs = codeMatch ? codeMatch[1] : preAttrs;
    const rawCode = codeMatch ? codeMatch[2] : inner;
    const cls = extractAttr(attrs, "class") + " " + extractAttr(attrs, "data-lang");
    const langMatch = cls.match(/(?:language-|lang-)([a-z0-9_+-]+)/i);
    const lang = langMatch ? langMatch[1].toLowerCase() : "";
    const text = decodeHtmlEntities(rawCode.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, ""))
      .replace(/^\n+|\n+$/g, "");
    return hold(`\`\`\`${lang}\n${text}\n\`\`\``);
  });

  src = src.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, (tbl) => {
    const mdTbl = tableHtmlToMarkdown(tbl);
    return mdTbl ? hold(mdTbl) : "\n";
  });

  // Preserve inline code spans before emphasis/italic transforms
  const inlineCodes = [];
  src = src.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => {
    const code = decodeHtmlEntities(inner.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
    const id = inlineCodes.length;
    inlineCodes.push(code.includes("`") ? `\`\` ${code} \`\`` : `\`${code}\``);
    return `@@MARKFOLD_CODE_${id}@@`;
  });

  // Images & links
  src = src.replace(/<img\b([^>]*)>/gi, (_, attrs) => {
    const alt = extractAttr(attrs, "alt").replace(/[\[\]]/g, "");
    const rawSrc = extractAttr(attrs, "src");
    if (!rawSrc) return alt || "";
    const url = cleanLinks ? cleanTrackingUrl(rawSrc) : rawSrc;
    return `![${alt}](${url})`;
  });

  // Inline emphasis & bold (run before headings/blockquotes/lists so formatting inside them survives)
  src = src.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, inner) => {
    const t = inner.trim();
    return t ? `**${t}**` : "";
  });
  src = src.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, inner) => {
    const t = inner.trim();
    return t ? `*${t}*` : "";
  });

  src = src.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_, attrs, inner) => {
    const rawHref = extractAttr(attrs, "href");
    const label = inner.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (!rawHref) return label;
    const href = cleanLinks ? cleanTrackingUrl(rawHref) : rawHref;
    return label ? `[${label}](${href})` : href;
  });

  // Headings
  src = src.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, inner) => {
    const hashes = "#".repeat(Number(level));
    const heading = inner.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    return heading ? `\n\n${hashes} ${heading}\n\n` : "\n";
  });

  // Blockquotes
  src = src.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => {
    const body = inner
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => `> ${line}`)
      .join("\n");
    return body ? `\n\n${body}\n\n` : "\n";
  });

  // Ordered & unordered lists
  src = src.replace(/<(ul|ol)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, listType, inner) => {
    const ordered = listType.toLowerCase() === "ol";
    const items = [];
    let n = 1;
    for (const li of inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
      const txt = li[1]
        .replace(/<br\s*\/?>/gi, " ")
        .replace(/<[^>]+>/g, "")
        .replace(/\s+/g, " ")
        .trim();
      if (txt) {
        items.push(ordered ? `${n++}. ${txt}` : `- ${txt}`);
      }
    }
    return items.length ? `\n\n${items.join("\n")}\n\n` : "\n";
  });

  // Breaks & block tags
  src = src
    .replace(/<hr\b[^>]*\/?>/gi, "\n\n---\n\n")
    .replace(/<br\s*\/?>/gi, "  \n")
    .replace(/<\/?(p|div|section|article|main|header|figure|figcaption)\b[^>]*>/gi, "\n\n")
    .replace(/<[^>]+>/g, "");

  src = decodeHtmlEntities(src);

  // Restore inline code & fenced/table blocks
  src = src.replace(/@@MARKFOLD_CODE_(\d+)@@/g, (_, idx) => inlineCodes[Number(idx)] ?? "");
  src = src.replace(/@@MARKFOLD_BLOCK_(\d+)@@/g, (_, idx) => blocks[Number(idx)] ?? "");

  return src
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function yamlScalar(val) {
  const s = String(val ?? "").replace(/\r?\n/g, " ").trim();
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function estimateTokens(text) {
  const s = String(text ?? "");
  const trimmed = s.trim();
  const words = trimmed ? trimmed.split(/\s+/).length : 0;
  const chars = s.length;
  const estimatedTokens = chars ? Math.ceil(chars / 4) : 0;
  return { words, chars, estimatedTokens };
}

export function buildYamlFrontmatter(meta = {}, template = "obsidian") {
  if (!template || template === "none") return "";
  const title = yamlScalar(meta.title || "Clipped Note");
  const source = yamlScalar(cleanTrackingUrl(meta.sourceUrl || ""));
  const dateStr = (meta.clippedAt || new Date().toISOString()).slice(0, 10);

  if (template === "notion") {
    return [
      "---",
      `title: ${title}`,
      `url: ${source}`,
      "category: \"Web Clip\"",
      "status: \"Inbox\"",
      `saved: ${dateStr}`,
      "---",
    ].join("\n");
  }
  if (template === "llm") {
    const tokens = Number(meta.estimatedTokens) || 0;
    return [
      "---",
      `document: ${title}`,
      `source_url: ${source}`,
      `estimated_tokens: ${tokens}`,
      `clipped_at: ${dateStr}`,
      "---",
    ].join("\n");
  }
  // default: obsidian
  return [
    "---",
    `title: ${title}`,
    `source: ${source}`,
    `clipped: ${dateStr}`,
    "tags: [clipping, markfold]",
    "---",
  ].join("\n");
}

export function composeDocument(markdownBody, meta = {}, template = "obsidian") {
  const body = String(markdownBody ?? "").trim();
  if (!body) return "";
  const fm = buildYamlFrontmatter(
    { ...meta, estimatedTokens: estimateTokens(body).estimatedTokens },
    template
  );
  return fm ? `${fm}\n\n${body}\n` : `${body}\n`;
}

/**
 * Combine multiple queued Markdown clippings into an Obsidian Vault Pack (.md + structured JSON).
 */
export function buildVaultPack(clips) {
  const list = Array.isArray(clips) ? clips.filter((c) => c && String(c.markdown || "").trim()) : [];
  const tocLines = list.map((c, idx) => {
    const label = String(c.title || `Clip ${idx + 1}`).trim();
    const urlPart = c.sourceUrl ? ` (${cleanTrackingUrl(c.sourceUrl)})` : "";
    return `${idx + 1}. **${label}**${urlPart}`;
  });
  const header = `# Markfold Vault Pack (${list.length} note${list.length === 1 ? "" : "s"})\n\n## Table of Contents\n\n${tocLines.join("\n")}\n\n---\n`;
  const sections = list.map((c, idx) => {
    const doc = composeDocument(
      c.markdown,
      { title: c.title || `Clip ${idx + 1}`, sourceUrl: c.sourceUrl || "" },
      c.template || "obsidian"
    );
    return `## ${idx + 1}. ${String(c.title || `Clip ${idx + 1}`).trim()}\n\n${doc.trim()}`;
  });
  const markdown = list.length ? `${header}\n${sections.join("\n\n---\n\n")}\n` : "";
  const json = JSON.stringify(
    {
      exported_at: new Date().toISOString(),
      clip_count: list.length,
      clips: list.map((c, idx) => ({
        index: idx + 1,
        title: c.title || `Clip ${idx + 1}`,
        source_url: cleanTrackingUrl(c.sourceUrl || ""),
        template: c.template || "obsidian",
        stats: estimateTokens(c.markdown),
        markdown: c.markdown,
      })),
    },
    null,
    2
  );
  return { clipCount: list.length, markdown, json };
}

export function normalizeReceiptId(raw) {
  return String(raw ?? "").trim();
}

export function isValidStripeReceiptId(raw) {
  const clean = normalizeReceiptId(raw);
  return /^(?:cs_(?:live|test)_[A-Za-z0-9]{10,}|pi_[A-Za-z0-9]{10,}|ch_[A-Za-z0-9]{10,}|in_[A-Za-z0-9]{10,}|\d{4}-\d{4})$/.test(
    clean
  );
}

export function parseProCheckoutFromSearch(search) {
  const params = new URLSearchParams(String(search || ""));
  const candidate = normalizeReceiptId(params.get("pro_checkout") || "");
  return isValidStripeReceiptId(candidate) ? candidate : null;
}
