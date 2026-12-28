import {
  htmlToMarkdown,
  composeDocument,
  estimateTokens,
  buildVaultPack,
  isValidStripeReceiptId,
  parseProCheckoutFromSearch,
} from "./markdown_engine.mjs";

const SAMPLES = {
  docs: {
    label: "Technical Docs + Code Block",
    title: "Zero-Server Edge Parsing Architecture",
    sourceUrl: "https://engineering.example.dev/edge-parsing?utm_source=hn&fbclid=demo123",
    html: `<nav class="top-nav"><a href="/">Docs</a> · <a href="/pricing">Pricing</a></nav>
<div class="cookie-banner">We use cookies to track everything.</div>
<article>
  <h1>Zero-Server Edge Parsing</h1>
  <p>Client-side processing eliminates <strong>server inference costs</strong> while keeping sensitive articles strictly <em>on device</em>.</p>
  <blockquote>Never send private notes through a third-party proxy just to format Markdown.</blockquote>
  <h2>Minimal Pipeline Example</h2>
  <pre><code class="language-typescript">export function clipNote(rawHtml: string): string {
  const cleaned = stripNoiseHtml(rawHtml);
  return htmlToMarkdown(cleaned, { cleanLinks: true });
}</code></pre>
  <ul>
    <li>Strips tracking parameters like <code>utm_source</code></li>
    <li>Preserves fenced TypeScript, Python &amp; Swift blocks</li>
  </ul>
  <p>Read the <a href="https://engineering.example.dev/benchmarks?utm_medium=social">full benchmark methodology</a>.</p>
</article>
<footer>Copyright 2026 Example Corp · Unsubscribe</footer>`,
  },
  benchmark: {
    label: "Benchmark Report + Table",
    title: "Web Clipper Cost & Privacy Comparison",
    sourceUrl: "https://notes.example.org/clippers-2026?ref=digest",
    html: `<article>
  <h1>Local vs Cloud Markdown Clippers</h1>
  <p>Comparing 2026 note-taking workflows across Obsidian vaults and LLM context engineering:</p>
  <table>
    <thead>
      <tr><th>Tool</th><th>Pricing</th><th>Privacy</th><th>Token Meter</th></tr>
    </thead>
    <tbody>
      <tr><td>Cloud Clipper SaaS</td><td>$120/year</td><td>Uploaded to servers</td><td>None</td></tr>
      <tr><td>Markfold Studio</td><td>$14.99 once</td><td>100% browser local</td><td>Built-in</td></tr>
    </tbody>
  </table>
  <ol>
    <li>Paste rich selection or raw HTML</li>
    <li>Strip navigation chrome and UTM clutter</li>
    <li>Export Obsidian YAML or multi-note Vault Pack</li>
  </ol>
</article>`,
  },
  newsletter: {
    label: "Newsletter Essay (Dirty HTML)",
    title: "Why Plain Text Outlives Every SaaS App",
    sourceUrl: "https://essays.example.io/local-first-files?mc_cid=abc&gclid=999",
    html: `<aside class="newsletter-box">Subscribe now for 20% off!</aside>
<article>
  <h1>Own Your Archive in Plain Markdown</h1>
  <p>Webpages rot and cloud subscriptions raise prices every year. Storing clippings as plain <code>.md</code> files ensures your research stays readable for decades.</p>
  <p><img src="https://cdn.example.io/archive-diagram.png?utm_source=email" alt="Local-first file ownership diagram" /></p>
  <hr />
  <p>Combine multiple essays into one portable <strong>Vault Pack</strong> for <a href="https://obsidian.md/?utm_source=essay">Obsidian</a> or Claude context windows.</p>
</article>
<div id="advert-slot">Sponsored link footer</div>`,
  },
};

const PRO_STORAGE_KEY = "markfold_pro_v1";
const PRESET_STORAGE_KEY = "markfold_prefs_v1";
const VALID_TEMPLATES = new Set(["obsidian", "none", "notion", "llm"]);
const PRO_ONLY_TEMPLATES = new Set(["notion", "llm"]);

const titleInput = document.getElementById("clipTitle");
const sourceInput = document.getElementById("clipSourceUrl");
const richPasteBox = document.getElementById("richPasteBox");
const htmlInput = document.getElementById("htmlInput");
const stripNoiseToggle = document.getElementById("stripNoiseToggle");
const cleanLinksToggle = document.getElementById("cleanLinksToggle");
const frontmatterSelect = document.getElementById("frontmatterSelect");
const savePresetBtn = document.getElementById("savePresetBtn");
const tokenMeta = document.getElementById("tokenMeta");
const markdownOutput = document.getElementById("markdownOutput");
const vaultCount = document.getElementById("vaultCount");
const actionStatus = document.getElementById("actionStatus");
const proModal = document.getElementById("proModal");
const openProBtn = document.getElementById("openProBtn");
const proStatusBadge = document.getElementById("proStatusBadge");
const buyProLink = document.getElementById("buyProLink");
const downloadVaultBtn = document.getElementById("downloadVaultBtn");
const licenseInput = document.getElementById("licenseInput");
const licenseMsg = document.getElementById("licenseMsg");

const vaultQueue = [];

function readStorageJson(key) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeStorageJson(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function loadProState() {
  const data = readStorageJson(PRO_STORAGE_KEY);
  return data && data.unlocked && isValidStripeReceiptId(data.receiptId) ? data : null;
}

function saveProState(receiptId) {
  const payload = { unlocked: true, receiptId, unlockedAt: new Date().toISOString() };
  writeStorageJson(PRO_STORAGE_KEY, payload);
  return payload;
}

function loadPreset() {
  return readStorageJson(PRESET_STORAGE_KEY);
}

function savePreset(preset) {
  return writeStorageJson(PRESET_STORAGE_KEY, preset);
}

function triggerFileDownload(filename, mime, content) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function effectiveTemplate() {
  const chosen = frontmatterSelect.value;
  if (PRO_ONLY_TEMPLATES.has(chosen) && !loadProState()) {
    return "obsidian";
  }
  return VALID_TEMPLATES.has(chosen) ? chosen : "obsidian";
}

function syncProUi() {
  const pro = loadProState();
  for (const opt of frontmatterSelect.options) {
    if (PRO_ONLY_TEMPLATES.has(opt.value)) {
      const base = opt.value === "notion" ? "Notion YAML" : "LLM Context YAML";
      opt.textContent = pro ? base : `${base} (Pro)`;
    }
  }
  if (pro) {
    const tail = pro.receiptId.slice(-4);
    openProBtn.textContent = "Pro Active ✓";
    proStatusBadge.textContent = `Pro Lifetime Active · ••••${tail}`;
    proStatusBadge.classList.add("pro-active-badge");
    savePresetBtn.textContent = "Save Preset";
    buyProLink.textContent = "Manage / Buy Another License ($14.99)";
    buyProLink.classList.remove("primary");
    downloadVaultBtn.classList.add("primary");
  } else {
    openProBtn.textContent = "Pro Lifetime ($14.99)";
    proStatusBadge.textContent = "Free Tier";
    proStatusBadge.classList.remove("pro-active-badge");
    savePresetBtn.textContent = "Save Preset (Pro)";
    buyProLink.textContent = "Buy Pro Lifetime — $14.99";
    buyProLink.classList.add("primary");
    downloadVaultBtn.classList.remove("primary");
  }
}

function applySavedPreset() {
  if (!loadProState()) return;
  const preset = loadPreset();
  if (!preset) return;
  if (typeof preset.stripNoise === "boolean") {
    stripNoiseToggle.checked = preset.stripNoise;
  }
  if (typeof preset.cleanLinks === "boolean") {
    cleanLinksToggle.checked = preset.cleanLinks;
  }
  if (VALID_TEMPLATES.has(preset.template)) {
    frontmatterSelect.value = preset.template;
  }
}

function buildCurrentMarkdown() {
  const bodyMd = htmlToMarkdown(htmlInput.value, {
    stripNoise: stripNoiseToggle.checked,
    cleanLinks: cleanLinksToggle.checked,
  });
  const tpl = effectiveTemplate();
  const fullDoc = composeDocument(
    bodyMd,
    {
      title: titleInput.value.trim() || "Clipped Note",
      sourceUrl: sourceInput.value.trim(),
    },
    tpl
  );
  return { bodyMd, fullDoc, tpl };
}

function renderMarkdown() {
  const { bodyMd, fullDoc } = buildCurrentMarkdown();
  const stats = estimateTokens(fullDoc || bodyMd);
  tokenMeta.textContent = `${stats.words} words · ~${stats.estimatedTokens} tokens`;
  markdownOutput.textContent = fullDoc || "<!-- Paste rich text or HTML above to generate clean Markdown -->";
}

function loadSample(key) {
  const sample = SAMPLES[key];
  if (!sample) return;
  titleInput.value = sample.title;
  sourceInput.value = sample.sourceUrl;
  htmlInput.value = sample.html;
  richPasteBox.textContent = `Loaded "${sample.label}" — click here and press Cmd/Ctrl+V anytime to capture formatted web copy.`;
  document.querySelectorAll(".sample-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.sample === key);
  });
  renderMarkdown();
  actionStatus.textContent = `Loaded sample: ${sample.label}`;
}

function handleVaultPackExport({ closeModal = false } = {}) {
  const { bodyMd, tpl } = buildCurrentMarkdown();
  const fallback = bodyMd
    ? [{ title: titleInput.value.trim() || "Clipped Note", sourceUrl: sourceInput.value.trim(), template: tpl, markdown: bodyMd }]
    : [];
  const list = vaultQueue.length ? vaultQueue : fallback;
  if (!list.length) {
    actionStatus.textContent = "Paste or convert a clipping first";
    return;
  }
  const pack = buildVaultPack(list);
  markdownOutput.textContent = pack.markdown;
  if (loadProState()) {
    triggerFileDownload("markfold-vault-pack.md", "text/markdown;charset=utf-8", pack.markdown);
    actionStatus.textContent = `Downloaded ${pack.clipCount}-note Vault Pack (.md)`;
    if (closeModal) proModal.classList.remove("open");
    return;
  }
  actionStatus.textContent = `Vault Pack preview ready (${pack.clipCount} notes) — unlock Pro ($14.99) to download Batch Packs`;
  licenseMsg.textContent = `Preview rendered (${pack.clipCount} note${pack.clipCount > 1 ? "s" : ""}). Complete Pro Checkout ($14.99) or paste your Stripe receipt # to download Vault Packs.`;
  proModal.classList.add("open");
}

document.getElementById("sampleList").addEventListener("click", (e) => {
  const btn = e.target.closest(".sample-btn");
  if (!btn) return;
  loadSample(btn.dataset.sample);
});

richPasteBox.addEventListener("paste", (e) => {
  const html = e.clipboardData?.getData("text/html");
  const plain = e.clipboardData?.getData("text/plain");
  if (html || plain) {
    e.preventDefault();
    const escapedPlain = String(plain || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    htmlInput.value = html || `<p>${escapedPlain.replace(/\n\n+/g, "</p><p>")}</p>`;
    document.querySelectorAll(".sample-btn").forEach((b) => b.classList.remove("active"));
    renderMarkdown();
    richPasteBox.textContent = html
      ? "Captured rich HTML from clipboard! Edit or inspect Markdown on the right."
      : "Captured plain text from clipboard.";
    actionStatus.textContent = html ? "Captured rich HTML from clipboard" : "Captured plain text";
  }
});

htmlInput.addEventListener("input", renderMarkdown);
titleInput.addEventListener("input", renderMarkdown);
sourceInput.addEventListener("input", renderMarkdown);
stripNoiseToggle.addEventListener("change", renderMarkdown);
cleanLinksToggle.addEventListener("change", renderMarkdown);

frontmatterSelect.addEventListener("change", () => {
  if (PRO_ONLY_TEMPLATES.has(frontmatterSelect.value) && !loadProState()) {
    frontmatterSelect.value = "obsidian";
    actionStatus.textContent = "Notion & LLM YAML templates require Pro Lifetime ($14.99)";
    proModal.classList.add("open");
  }
  renderMarkdown();
});

document.getElementById("convertBtn").addEventListener("click", () => {
  renderMarkdown();
  actionStatus.textContent = "Converted HTML to clean Markdown";
});

document.getElementById("resetBtn").addEventListener("click", () => {
  stripNoiseToggle.checked = true;
  cleanLinksToggle.checked = true;
  if (!PRO_ONLY_TEMPLATES.has(frontmatterSelect.value)) {
    frontmatterSelect.value = "obsidian";
  }
  loadSample("docs");
});

document.getElementById("copyMdBtn").addEventListener("click", async () => {
  const { fullDoc } = buildCurrentMarkdown();
  if (!fullDoc) return;
  try {
    await navigator.clipboard.writeText(fullDoc);
    actionStatus.textContent = `Copied Markdown (${fullDoc.length} chars)`;
  } catch {
    actionStatus.textContent = `Prepared Markdown (${fullDoc.length} chars)`;
  }
});

document.getElementById("downloadMdBtn").addEventListener("click", () => {
  const { fullDoc } = buildCurrentMarkdown();
  if (!fullDoc) return;
  const slug = (titleInput.value.trim() || "markfold-note")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48) || "markfold-note";
  triggerFileDownload(`${slug}.md`, "text/markdown;charset=utf-8", fullDoc);
  actionStatus.textContent = `Downloaded ${slug}.md`;
});

document.getElementById("addVaultBtn").addEventListener("click", () => {
  const { bodyMd, tpl } = buildCurrentMarkdown();
  if (!bodyMd) return;
  vaultQueue.push({
    title: titleInput.value.trim() || `Clip ${vaultQueue.length + 1}`,
    sourceUrl: sourceInput.value.trim(),
    template: tpl,
    markdown: bodyMd,
  });
  vaultCount.textContent = String(vaultQueue.length);
  actionStatus.textContent = `Added to Vault Pack (${vaultQueue.length} note${vaultQueue.length > 1 ? "s" : ""})`;
});

document.getElementById("exportVaultBtn").addEventListener("click", () => {
  handleVaultPackExport({ closeModal: true });
});

savePresetBtn.addEventListener("click", () => {
  if (!loadProState()) {
    proModal.classList.add("open");
    actionStatus.textContent = "Saved frontmatter presets are part of Pro Lifetime ($14.99)";
    return;
  }
  savePreset({
    stripNoise: stripNoiseToggle.checked,
    cleanLinks: cleanLinksToggle.checked,
    template: frontmatterSelect.value,
  });
  actionStatus.textContent = `Saved preset (${frontmatterSelect.value} frontmatter + cleaner)`;
});

openProBtn.addEventListener("click", () => {
  syncProUi();
  proModal.classList.add("open");
});

document.getElementById("closeProBtn").addEventListener("click", () => {
  proModal.classList.remove("open");
});
proModal.addEventListener("click", (e) => {
  if (e.target === proModal) proModal.classList.remove("open");
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && proModal.classList.contains("open")) {
    proModal.classList.remove("open");
  }
});

document.getElementById("restoreProBtn").addEventListener("click", () => {
  const candidate = (licenseInput.value || "").trim();
  if (!isValidStripeReceiptId(candidate)) {
    licenseMsg.textContent =
      "Enter a valid Stripe receipt # (e.g. 2468-1357) or session ID (cs_live_... / pi_...).";
    return;
  }
  saveProState(candidate);
  licenseInput.value = "";
  syncProUi();
  renderMarkdown();
  licenseMsg.textContent = "Pro Lifetime unlocked locally on this browser.";
  actionStatus.textContent = "Markfold Pro Lifetime unlocked! Batch Vault Packs, Notion/LLM YAML & Presets are active.";
});

downloadVaultBtn.addEventListener("click", () => {
  handleVaultPackExport({ closeModal: true });
});

const checkoutSession = parseProCheckoutFromSearch(window.location.search);
let unlockedBanner = null;
if (checkoutSession) {
  saveProState(checkoutSession);
  const cleanUrl = window.location.pathname + (window.location.hash || "");
  window.history.replaceState({}, "", cleanUrl);
  unlockedBanner = "Markfold Pro Lifetime unlocked! Batch Vault Packs, Notion/LLM YAML & Presets are active.";
  licenseMsg.textContent = "Checkout confirmed — Pro Lifetime is now active on this browser.";
}

applySavedPreset();
syncProUi();
loadSample("docs");
if (unlockedBanner) {
  actionStatus.textContent = unlockedBanner;
}
