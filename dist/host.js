// src/runtime.js
import { writeFile as writeFile2 } from "node:fs/promises";
import { isAbsolute as isAbsolute2, resolve as resolve2 } from "node:path";

// src/net.js
import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { fileURLToPath } from "node:url";
import iconv from "iconv-lite";
var HTML_TYPES = /* @__PURE__ */ new Set(["text/html", "application/xhtml+xml"]);
var PageFetchError = class extends Error {
  constructor(message, { code = "FETCH_FAILED", status } = {}) {
    super(message);
    this.name = "PageFetchError";
    this.code = code;
    if (status !== void 0) this.status = status;
  }
};
function ipv4IsPrivate(address) {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 100 && b >= 64 && b <= 127 || a >= 224;
}
function ipv6IsPrivate(address) {
  const value = address.toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value);
  if (mapped) return ipv4IsPrivate(mapped[1]);
  return value === "::" || value === "::1" || value.startsWith("fc") || value.startsWith("fd") || value.startsWith("fe80");
}
function isPrivateHost(hostname) {
  const host = String(hostname ?? "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (host === "metadata.google.internal") return true;
  if (isIP(host) === 4) return ipv4IsPrivate(host);
  if (isIP(host) === 6) return ipv6IsPrivate(host);
  return false;
}
function assertHttpUrl(raw, { allowPrivateHosts = false } = {}) {
  let url;
  try {
    url = new URL(String(raw ?? "").trim());
  } catch {
    throw new PageFetchError(`\u4E0D\u662F\u5408\u6CD5\u7684\u94FE\u63A5\uFF1A${raw}`, { code: "INVALID_URL" });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new PageFetchError(`\u53EA\u652F\u6301 http/https \u94FE\u63A5\uFF0C\u6536\u5230\u7684\u662F ${url.protocol}`, { code: "INVALID_URL" });
  }
  if (url.username || url.password) {
    throw new PageFetchError("\u94FE\u63A5\u91CC\u5E26\u8D26\u53F7\u5BC6\u7801\uFF0C\u62D2\u7EDD\u6293\u53D6", { code: "INVALID_URL" });
  }
  if (!allowPrivateHosts && isPrivateHost(url.hostname)) {
    throw new PageFetchError(`\u62D2\u7EDD\u6293\u53D6\u5185\u7F51\u5730\u5740 ${url.hostname}\uFF1B\u5982\u786E\u9700\u6293\u53D6\u8BF7\u628A allowPrivateHosts \u6253\u5F00`, { code: "PRIVATE_HOST" });
  }
  return url;
}
function detectCharset(contentType, bytes) {
  const header = /charset\s*=\s*["']?([\w-]+)/i.exec(String(contentType ?? ""));
  if (header) return header[1].toLowerCase();
  const head = Buffer.from(bytes.subarray(0, 4096)).toString("latin1");
  const meta = /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(head);
  if (meta) return meta[1].toLowerCase();
  const equiv = /<meta[^>]+http-equiv\s*=\s*["']content-type["'][^>]*content\s*=\s*["'][^"']*charset\s*=\s*([\w-]+)/i.exec(head);
  if (equiv) return equiv[1].toLowerCase();
  return "utf-8";
}
function decodePage(bytes, charset) {
  const encoding = iconv.encodingExists(charset) ? charset : "utf-8";
  return { html: iconv.decode(Buffer.from(bytes), encoding), charset: encoding };
}
async function readCapped(response, maxBytes) {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {
    });
    throw new PageFetchError(`\u9875\u9762\u6709 ${declared} \u5B57\u8282\uFF0C\u8D85\u8FC7\u4E0A\u9650 ${maxBytes} \u5B57\u8282\uFF08\u53EF\u5728\u63D2\u4EF6\u914D\u7F6E\u91CC\u628A maxHtmlBytes \u8C03\u5927\uFF0C\u6700\u5927 40000000\uFF09`, { code: "TOO_LARGE", status: response.status });
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (; ; ) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {
        });
        throw new PageFetchError(`\u9875\u9762\u8D85\u8FC7 ${maxBytes} \u5B57\u8282\uFF0C\u5DF2\u505C\u6B62\u8BFB\u53D6\uFF08\u53EF\u5728\u63D2\u4EF6\u914D\u7F6E\u91CC\u628A maxHtmlBytes \u8C03\u5927\uFF0C\u6700\u5927 40000000\uFF09`, { code: "TOO_LARGE", status: response.status });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock?.();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}
async function fetchPage(input, options = {}) {
  const timeoutMs = Math.max(1e3, Number(options.timeoutMs) || 2e4);
  const maxBytes = Math.max(64 * 1024, Number(options.maxBytes) || 2e7);
  const url = assertHttpUrl(input, options);
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let response;
  try {
    response = await fetch(url, {
      redirect: "follow",
      signal,
      headers: {
        "user-agent": options.userAgent || "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "accept-language": options.acceptLanguage || "zh-CN,zh;q=0.9,en;q=0.8"
      }
    });
  } catch (error) {
    if (error instanceof PageFetchError) throw error;
    if (signal.aborted) throw new PageFetchError(`\u6293\u53D6\u8D85\u65F6\uFF08${timeoutMs}ms\uFF09\uFF1A${url.href}`, { code: "TIMEOUT" });
    throw new PageFetchError(`\u6293\u53D6\u5931\u8D25\uFF1A${error?.message ?? error}`, { code: "NETWORK" });
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {
    });
    throw new PageFetchError(`\u9875\u9762\u8FD4\u56DE HTTP ${response.status}`, { code: "HTTP_STATUS", status: response.status });
  }
  assertHttpUrl(response.url || url.href, options);
  const contentType = String(response.headers.get("content-type") ?? "").toLowerCase();
  const mime = contentType.split(";")[0].trim();
  if (mime && !HTML_TYPES.has(mime)) {
    await response.body?.cancel().catch(() => {
    });
    throw new PageFetchError(`\u8FD4\u56DE\u7684\u662F ${mime}\uFF0C\u4E0D\u662F HTML \u9875\u9762\uFF1B\u6682\u4E0D\u652F\u6301 PDF\u3001\u56FE\u7247\u7B49\u4E8C\u8FDB\u5236\u5185\u5BB9`, { code: "NOT_HTML", status: response.status });
  }
  const bytes = await readCapped(response, maxBytes);
  const charset = detectCharset(contentType, bytes);
  const { html } = decodePage(bytes, charset);
  return { html, url: url.href, finalUrl: response.url || url.href, status: response.status, contentType: mime || "text/html", charset, bytes: bytes.byteLength };
}
async function readLocalPage(input, { maxBytes = 2e7 } = {}) {
  const raw = String(input ?? "");
  const path = /^file:/i.test(raw) ? fileURLToPath(raw) : raw;
  let bytes;
  try {
    bytes = await readFile(path);
  } catch (error) {
    throw new PageFetchError(`\u8BFB\u4E0D\u5230\u672C\u5730\u6587\u4EF6 ${path}\uFF1A${error?.message ?? error}`, { code: "LOCAL_FILE" });
  }
  if (bytes.byteLength > maxBytes) throw new PageFetchError(`\u672C\u5730\u6587\u4EF6\u8D85\u8FC7 ${maxBytes} \u5B57\u8282`, { code: "TOO_LARGE" });
  const charset = detectCharset("", bytes);
  const { html } = decodePage(bytes, charset);
  return { html, url: `file:///${path.replace(/\\/g, "/")}`, finalUrl: `file:///${path.replace(/\\/g, "/")}`, status: 0, contentType: "text/html", charset, bytes: bytes.byteLength };
}

// src/extract.js
import { Defuddle } from "defuddle/node";
import { parseHTML } from "linkedom";
function textOf(node) {
  return String(node?.textContent ?? "").replace(/\s+/g, " ").trim();
}
function metaOf(document, selectors) {
  for (const selector of selectors) {
    const node = document.querySelector(selector);
    const value = node?.getAttribute("content") ?? node?.getAttribute("href");
    if (value && String(value).trim()) return String(value).trim();
  }
  return "";
}
function absoluteUrl(value, baseUrl) {
  if (!value) return "";
  try {
    return new URL(String(value), baseUrl || void 0).href;
  } catch {
    return String(value);
  }
}
function compactStructuredData(data, baseUrl = "") {
  if (!data || typeof data !== "object") return void 0;
  const rows = (Array.isArray(data) ? data : [data]).filter((row) => row && typeof row === "object");
  const picked = [];
  for (const row of rows.slice(0, 5)) {
    const item = {};
    const type = row["@type"] ?? row.type;
    if (typeof type === "string") item.type = type;
    for (const key of ["headline", "name", "datePublished", "dateModified", "articleSection", "keywords"]) {
      const value = row[key];
      if (typeof value === "string" && value.trim()) item[key] = value.trim();
      else if (Array.isArray(value) && value.length) item[key] = value.filter((entry) => typeof entry === "string").slice(0, 10);
    }
    const author = row.author ?? row.creator;
    const authorName = Array.isArray(author) ? author[0]?.name : author?.name;
    if (typeof authorName === "string" && authorName.trim()) item.author = authorName.trim();
    const publisher = row.publisher;
    const publisherName = Array.isArray(publisher) ? publisher[0]?.name : publisher?.name;
    if (typeof publisherName === "string" && publisherName.trim()) item.publisher = publisherName.trim();
    if (typeof row.url === "string") item.url = absoluteUrl(row.url, baseUrl);
    if (typeof row.mainEntityOfPage === "string") item.mainEntityOfPage = absoluteUrl(row.mainEntityOfPage, baseUrl);
    if (Object.keys(item).length) picked.push(item);
  }
  if (!picked.length) return void 0;
  return { items: picked, count: rows.length };
}
function countWords(markdown) {
  const text = String(markdown ?? "");
  const cjk = (text.match(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) ?? []).length;
  const latin = (text.replace(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g, " ").match(/[A-Za-z0-9][A-Za-z0-9'’_-]*/g) ?? []).length;
  return cjk + latin;
}
function firstParagraph(markdown) {
  const blocks = String(markdown ?? "").split(/\n{2,}/);
  for (const block of blocks) {
    const text = block.replace(/^#{1,6}\s+/, "").replace(/^>\s?/, "").replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*_]/g, "").trim();
    if (text.length >= 12) return text.slice(0, 300);
  }
  return "";
}
function tidyMarkdown(value) {
  return String(value ?? "").replace(/\r\n?/g, "\n").replace(/[ \t]+\n{3,}/g, "\n\n").replace(/\n{3,}/g, "\n\n").trim();
}
async function extractPage(html, url, options = {}) {
  if (typeof html !== "string" || !html.trim()) {
    throw new Error("\u9875\u9762\u662F\u7A7A\u7684\uFF0C\u6CA1\u6709\u53EF\u62BD\u53D6\u7684 HTML");
  }
  const { document } = parseHTML(html);
  try {
    document.URL = url;
  } catch {
  }
  let result;
  try {
    result = await Defuddle(document, url, {
      markdown: true,
      useAsync: options.useAsync === true,
      ...options.contentSelector ? { contentSelector: options.contentSelector } : {},
      ...options.removeImages ? { removeImages: true } : {},
      ...options.language ? { language: options.language } : {}
    });
  } catch (error) {
    throw new Error(`\u6B63\u6587\u62BD\u53D6\u5931\u8D25\uFF1A${error?.message ?? error}`);
  }
  const markdown = tidyMarkdown(result?.content);
  if (!markdown) {
    throw new Error("\u6CA1\u6709\u62BD\u5230\u6B63\u6587\uFF1A\u9875\u9762\u53EF\u80FD\u662F\u9700\u8981\u767B\u5F55\u7684\u7EAF\u524D\u7AEF\u5E94\u7528\uFF0C\u6216\u5185\u5BB9\u88AB\u53CD\u722C\u811A\u672C\u6321\u4F4F");
  }
  const htmlLang = document.documentElement?.getAttribute?.("lang") ?? "";
  const title = String(result?.title ?? "").trim() || textOf(document.querySelector("title")) || metaOf(document, ['meta[property="og:title"]', 'meta[name="twitter:title"]']) || url;
  const description = String(result?.description ?? "").trim() || metaOf(document, ['meta[name="description"]', 'meta[property="og:description"]', 'meta[name="twitter:description"]']) || firstParagraph(markdown);
  const author = String(result?.author ?? "").trim() || metaOf(document, ['meta[name="author"]', 'meta[property="article:author"]']);
  const published = String(result?.published ?? "").trim() || metaOf(document, ['meta[property="article:published_time"]', 'meta[name="date"]', "time[datetime]"]);
  const site = String(result?.site ?? "").trim() || metaOf(document, ['meta[property="og:site_name"]']) || (() => {
    try {
      return new URL(url).hostname.replace(/^www\./i, "");
    } catch {
      return "";
    }
  })();
  const domain = String(result?.domain ?? "").trim() || (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return "";
    }
  })();
  const image = absoluteUrl(String(result?.image ?? "").trim() || metaOf(document, ['meta[property="og:image"]', 'meta[name="twitter:image"]']), url);
  const favicon = absoluteUrl(String(result?.favicon ?? "").trim(), url);
  const wordCount = Number(result?.wordCount) > 0 ? Number(result.wordCount) : countWords(markdown);
  return {
    url,
    finalUrl: url,
    title,
    description,
    author,
    published,
    site,
    domain,
    language: String(result?.language ?? "").trim() || String(htmlLang).trim(),
    image,
    favicon,
    wordCount,
    extractor: String(result?.extractorType ?? "").trim() || "generic",
    markdown,
    markdownChars: markdown.length,
    schema: compactStructuredData(result?.schemaOrgData, url),
    metaTags: Array.isArray(result?.metaTags) ? result.metaTags : void 0
  };
}

// src/markdown.js
var GENERATOR = "dsh-defuddle";
function yamlScalar(value) {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return JSON.stringify(String(value));
}
function yamlList(values) {
  return `[${values.map((value) => yamlScalar(value)).join(", ")}]`;
}
function entriesOf(fields) {
  return Object.entries(fields).filter(([, value]) => {
    if (value === void 0 || value === null) return false;
    if (typeof value === "string" && value.trim() === "") return false;
    if (Array.isArray(value) && value.length === 0) return false;
    return true;
  });
}
function renderDocument(page, options = {}) {
  const savedAt = options.savedAt instanceof Date ? options.savedAt : /* @__PURE__ */ new Date();
  const tags = Array.isArray(options.tags) ? options.tags.map((tag) => String(tag).trim()).filter(Boolean) : [];
  const fields = {
    title: page.title,
    url: page.url,
    // 发生跳转时保存最终地址，原始地址留在 url 里
    resolved_url: page.finalUrl && page.finalUrl !== page.url ? page.finalUrl : void 0,
    site: page.site,
    author: page.author,
    published: page.published,
    description: page.description,
    language: page.language,
    image: page.image,
    favicon: page.favicon,
    word_count: page.wordCount > 0 ? page.wordCount : void 0,
    extractor: page.extractor,
    clipped_at: savedAt.toISOString(),
    generator: `${options.generator || GENERATOR} ${page.version ? `v${page.version}` : ""}`.trim(),
    tags: tags.length ? tags : void 0
  };
  const frontmatter = entriesOf(fields).map(([key, value]) => `${key}: ${Array.isArray(value) ? yamlList(value) : yamlScalar(value)}`).join("\n");
  const body = String(page.markdown ?? "").trim();
  const heading = page.title ? `# ${page.title.replace(/\s+/g, " ").trim()}` : "";
  const hasHeading = /^#\s+\S/.test(body);
  const parts = [`---
${frontmatter}
---`];
  if (heading && !hasHeading) parts.push(heading);
  if (body) parts.push(body);
  return `${parts.join("\n\n")}
`;
}
function previewOf(markdown, maxChars) {
  const text = String(markdown ?? "");
  const limit = Math.max(0, Number(maxChars) || 0);
  if (!limit || text.length <= limit) return { text, truncated: false };
  return { text: text.slice(0, limit), truncated: true };
}

// src/store.js
import { access, mkdir, readFile as readFile2, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

// src/filename.js
import { createHash } from "node:crypto";
var ILLEGAL = /[<>:"/\\|?*\u0000-\u001f]/g;
var RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
var MAX_STEM = 80;
function truncate(value, max) {
  const chars = [...String(value)];
  if (chars.length <= max) return String(value);
  return chars.slice(0, max).join("");
}
function trimEdges(value) {
  return value.replace(/^[.\s]+/, "").replace(/[.\s]+$/, "");
}
function hostnameOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}
function shortHash(value) {
  return createHash("sha256").update(String(value ?? "")).digest("hex").slice(0, 8);
}
function slugify(title, url = "", options = {}) {
  const max = Math.max(8, Math.min(120, Number(options.maxLength) || MAX_STEM));
  let base = String(title ?? "").normalize("NFKC").replace(ILLEGAL, " ").replace(/[\s\u3000]+/g, " ").trim();
  base = trimEdges(base);
  const fallback = hostnameOf(url);
  const hadOwnTitle = Boolean(base);
  if (!base) base = fallback || "untitled";
  if (RESERVED.test(base)) base = `${base}-page`;
  base = truncate(base, max);
  base = trimEdges(base);
  if (!base) base = `page-${shortHash(url)}`;
  if (!hadOwnTitle) base = `${base}-${shortHash(url)}`;
  return base;
}

// src/store.js
var FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---/;
function frontmatterUrl(text) {
  const match = FRONTMATTER.exec(String(text ?? ""));
  if (!match) return "";
  const line = /^url:\s*("(?:[^"\\]|\\.)*")\s*$/m.exec(match[1]);
  if (!line) return "";
  try {
    return String(JSON.parse(line[1]));
  } catch {
    return "";
  }
}
async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
function normalizeFileName(value) {
  const name2 = String(value ?? "").trim();
  return name2.replace(/\.md$/i, "").trim() || "clip";
}
function resolveClipTarget({ baseDir, outputDir = "documents/web-clips", path, name: name2, title, url }) {
  const cwd = baseDir || process.cwd();
  const defaultDir = isAbsolute(outputDir) ? outputDir : resolve(cwd, outputDir);
  if (path && String(path).trim()) {
    const raw = String(path).trim();
    const abs = isAbsolute(raw) ? raw : resolve(cwd, raw);
    if (/\.md$/i.test(abs)) {
      return { filePath: abs, dir: dirname(abs), stem: basename(abs, ".md"), explicitFile: true };
    }
    const stem2 = slugify(normalizeFileName(name2 || title), url);
    return { filePath: join(abs, `${stem2}.md`), dir: abs, stem: stem2, explicitFile: false };
  }
  const stem = slugify(normalizeFileName(name2 || title), url);
  return { filePath: join(defaultDir, `${stem}.md`), dir: defaultDir, stem, explicitFile: false };
}
async function freeCandidate(target, stem) {
  for (let index = 2; index <= 99; index += 1) {
    const candidate = join(target.dir, `${stem}-${index}.md`);
    if (!await exists(candidate)) return candidate;
  }
  return join(target.dir, `${stem}-${Date.now()}.md`);
}
async function writeClip({ target, content, url, overwrite = false }) {
  if (typeof content !== "string" || !content.trim()) throw new Error("Markdown \u5185\u5BB9\u662F\u7A7A\u7684\uFF0C\u62D2\u7EDD\u5199\u5165");
  await mkdir(target.dir, { recursive: true });
  let filePath = target.filePath;
  let action = "created";
  if (await exists(filePath)) {
    let existingUrl = "";
    try {
      existingUrl = frontmatterUrl(await readFile2(filePath, { encoding: "utf8" }));
    } catch {
      existingUrl = "";
    }
    if (existingUrl && url && existingUrl === url) {
      action = "updated";
    } else if (overwrite || target.explicitFile) {
      action = "updated";
    } else {
      filePath = await freeCandidate(target, target.stem);
      action = "copied";
    }
  }
  if (action === "created") {
    try {
      await writeFile(filePath, content, { encoding: "utf8", flag: "wx" });
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      filePath = await freeCandidate(target, target.stem);
      await writeFile(filePath, content, { encoding: "utf8", flag: "wx" });
      action = "copied";
    }
  } else {
    await writeFile(filePath, content, { encoding: "utf8" });
  }
  return { path: filePath, bytes: Buffer.byteLength(content, "utf8"), action };
}
function displayPath(filePath, baseDir) {
  if (!baseDir) return filePath;
  const root = resolve(baseDir).replace(/[\\/]+$/, "");
  const full = resolve(filePath);
  if (full === root) return ".";
  return full.startsWith(root + sep) ? full.slice(root.length + 1) : full;
}

// src/knowledge.js
import { randomUUID } from "node:crypto";
var LINK_TOOL = "knowledge_doc_link";
var ENTRY_TOOL = "knowledge";
function toolsServiceOf(ctx) {
  if (!ctx) return null;
  const tools = typeof ctx.get === "function" ? ctx.get("tools") : ctx.tools;
  return tools && typeof tools.execute === "function" ? tools : null;
}
function textOfContent(content) {
  return (Array.isArray(content) ? content : []).filter((block) => block && block.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n");
}
function messageOf(result) {
  const error = result?.error;
  return String(error?.message ?? textOfContent(result?.content) ?? "\u77E5\u8BC6\u5E93\u5DE5\u5177\u8C03\u7528\u5931\u8D25").slice(0, 500);
}
function isUnknownTool(text) {
  return /unknown tool|not registered|not found/i.test(String(text ?? ""));
}
function parseLinkReceipt(value) {
  const text = String(value ?? "");
  return {
    title: /^(?:已登记|已刷新)外链文档[：:]\s*(.+)$/m.exec(text)?.[1]?.trim(),
    entryId: /entryId[：:]\s*([^\s]+)/i.exec(text)?.[1],
    knowledgeBase: /知识库[：:]\s*([^\s]+)/i.exec(text)?.[1],
    refreshed: /^已刷新外链文档/m.test(text),
    text: text.slice(0, 800)
  };
}
function isUnsupported(text) {
  return /does not support linked local files|不支持.*外链|不支持.*linked/i.test(String(text ?? ""));
}
function combineSignal(caller, timeoutMs) {
  const timeout = AbortSignal.timeout(Math.max(1e3, timeoutMs));
  return caller ? AbortSignal.any([caller, timeout]) : timeout;
}
function visible(tools, name2, agent) {
  if (typeof tools.get !== "function") return void 0;
  try {
    return tools.get(name2, agent);
  } catch {
    return void 0;
  }
}
function minimalKnowledgeVisible(tools, agent) {
  return Boolean(visible(tools, "kb_search", agent) || visible(tools, "kb_read", agent));
}
async function invoke(tools, exec, name2, args, timeoutMs) {
  try {
    const result = await tools.execute({
      callId: `dsh-defuddle:${randomUUID()}`,
      name: name2,
      arguments: args,
      signal: combineSignal(exec.signal, timeoutMs),
      agent: exec.agent,
      ...exec.token !== void 0 ? { parent: exec.token } : {},
      ...exec.rootCallId !== void 0 ? { rootCallId: exec.rootCallId } : {}
    });
    if (result?.isError) {
      const reason = messageOf(result);
      return { ok: false, reason, unknown: isUnknownTool(reason) };
    }
    const value = typeof result?.value === "string" ? result.value : textOfContent(result?.content);
    return { ok: true, value };
  } catch (error) {
    const reason = String(error?.message ?? error);
    return { ok: false, reason, unknown: isUnknownTool(reason) };
  }
}
function decode(value) {
  if (isUnsupported(value)) return { status: "unsupported", reason: String(value).slice(0, 300) };
  return { status: "linked", ...parseLinkReceipt(value) };
}
async function linkToKnowledge({ tools, exec, filePath, title, knowledgeBaseId, knowledgeBaseName, timeoutMs = 2e4 }) {
  if (!tools) return { status: "unavailable", reason: "\u5F53\u524D\u5BBF\u4E3B\u6CA1\u6709\u53EF\u8C03\u7528\u7684 tools \u670D\u52A1\uFF0C\u77E5\u8BC6\u5E93\u672A\u8054\u52A8" };
  if (!exec?.agent) return { status: "unavailable", reason: "\u8C03\u7528\u4E0A\u4E0B\u6587\u91CC\u6CA1\u6709\u4F1A\u8BDD agent\uFF0C\u77E5\u8BC6\u5E93\u767B\u8BB0\u9700\u8981\u5B83" };
  const base = {
    path: filePath,
    ...title && String(title).trim() ? { title: String(title).trim().slice(0, 200) } : {},
    ...knowledgeBaseId && String(knowledgeBaseId).trim() ? { knowledgeBaseId: String(knowledgeBaseId).trim() } : knowledgeBaseName && String(knowledgeBaseName).trim() ? { knowledgeBaseName: String(knowledgeBaseName).trim().slice(0, 100) } : {}
  };
  if (typeof tools.execute === "function" && typeof tools.get === "function") {
    if (minimalKnowledgeVisible(tools, exec.agent)) {
      return { status: "auto", reason: "dsh-knowledge \u65B0\u7248\u4F1A\u5728\u672C\u8F6E\u7ED3\u675F\u540E\u81EA\u52A8\u5F52\u6863\u4FDD\u5B58\u7684\u6587\u4EF6\uFF08\u53EA\u8BFB\u6A21\u5F0F kb_search / kb_read\uFF09" };
    }
    const modes = [];
    if (visible(tools, ENTRY_TOOL, exec.agent)) modes.push("entry");
    if (visible(tools, LINK_TOOL, exec.agent)) modes.push("direct");
    if (!modes.length) modes.push("entry", "direct");
    let lastReason = "";
    for (const mode of modes) {
      const attempt = mode === "entry" ? await invoke(tools, exec, ENTRY_TOOL, { action: "call", tool: LINK_TOOL, arguments: base }, timeoutMs) : await invoke(tools, exec, LINK_TOOL, base, timeoutMs);
      if (attempt.ok) return decode(attempt.value);
      lastReason = attempt.reason;
      if (!attempt.unknown) return isUnsupported(attempt.reason) ? { status: "unsupported", reason: attempt.reason } : { status: "failed", reason: attempt.reason };
    }
    return {
      status: "unavailable",
      reason: `\u6CA1\u6709\u627E\u5230 dsh-knowledge \u7684 ${LINK_TOOL}\uFF08\u672A\u5B89\u88C5\u3001\u672A\u542F\u7528\uFF0C\u6216\u5BBF\u4E3B\u4E0D\u5141\u8BB8\u63D2\u4EF6\u8C03\u7528\u5176\u5B83\u5DE5\u5177\uFF09${lastReason ? `\uFF1A${lastReason}` : ""}`
    };
  }
  if (typeof tools.executable === "function") {
    const definition = tools.executable(ENTRY_TOOL) ?? tools.executable(LINK_TOOL);
    if (!definition) return { status: "unavailable", reason: `\u6CA1\u6709\u627E\u5230 dsh-knowledge \u7684 ${LINK_TOOL} \u5DE5\u5177` };
    const id = `dsh-defuddle:${randomUUID()}`;
    const composite = definition.name === ENTRY_TOOL;
    let batch;
    try {
      batch = await tools.execute({
        calls: [{
          type: "tool-call",
          id,
          name: definition.name,
          arguments: JSON.stringify(composite ? { action: "call", tool: LINK_TOOL, arguments: base } : base)
        }],
        signal: combineSignal(exec.signal, timeoutMs),
        ...exec.agent !== void 0 ? { agent: exec.agent } : {}
      });
    } catch (error) {
      return { status: "failed", reason: `\u77E5\u8BC6\u5E93\u767B\u8BB0\u5931\u8D25\uFF1A${error?.message ?? error}` };
    }
    const result = batch?.results?.find((entry) => entry.callId === id)?.result;
    if (result?.isError) {
      const reason = String(result?.error?.message ?? "\u77E5\u8BC6\u5E93\u5DE5\u5177\u8C03\u7528\u5931\u8D25").slice(0, 500);
      if (isUnknownTool(reason)) return { status: "unavailable", reason };
      return isUnsupported(reason) ? { status: "unsupported", reason } : { status: "failed", reason };
    }
    const value = typeof result?.value === "string" ? result.value : textOfContent(result?.content);
    return decode(value);
  }
  return { status: "unavailable", reason: "\u5BBF\u4E3B tools \u670D\u52A1\u4E0D\u652F\u6301\u76F4\u63A5\u8C03\u7528\u5176\u5B83\u63D2\u4EF6\u7684\u5DE5\u5177" };
}
var ARCHIVE_TOOL = "knowledge_artifact_archive";
function decodeArchive(value) {
  let parsed;
  try {
    parsed = JSON.parse(String(value ?? ""));
  } catch {
    return { status: "failed", reason: String(value ?? "").slice(0, 300) };
  }
  if (parsed?.saved === true) {
    return {
      status: "archived",
      ...typeof parsed.entryId === "string" ? { entryId: parsed.entryId } : {},
      ...typeof parsed.knowledgeBaseId === "string" ? { knowledgeBaseId: parsed.knowledgeBaseId } : {},
      ...typeof parsed.bytes === "number" ? { bytes: parsed.bytes } : {},
      action: String(parsed.action ?? "created")
    };
  }
  return { status: "skipped", reason: String(parsed?.reason ?? "\u5F52\u6863\u88AB\u8DF3\u8FC7").slice(0, 300) };
}
async function archiveToKnowledge({ tools, exec, filePath, title, knowledgeBaseName, timeoutMs = 2e4 }) {
  if (!tools) return { status: "unavailable", reason: "\u5F53\u524D\u5BBF\u4E3B\u6CA1\u6709\u53EF\u8C03\u7528\u7684 tools \u670D\u52A1" };
  if (!exec?.agent) return { status: "unavailable", reason: "\u8C03\u7528\u4E0A\u4E0B\u6587\u91CC\u6CA1\u6709\u4F1A\u8BDD agent" };
  const args = {
    path: filePath,
    ...title && String(title).trim() ? { title: String(title).trim().slice(0, 200) } : {},
    ...knowledgeBaseName && String(knowledgeBaseName).trim() ? { knowledgeBaseName: String(knowledgeBaseName).trim().slice(0, 100) } : {}
  };
  if (typeof tools.execute === "function" && typeof tools.get === "function") {
    if (minimalKnowledgeVisible(tools, exec.agent)) {
      return { status: "auto", reason: "HTML \u539F\u6587\u5C06\u968F\u4FDD\u5B58\u7684\u6587\u4EF6\u7531\u8D44\u6599\u5E93\u5728\u672C\u8F6E\u7ED3\u675F\u540E\u81EA\u52A8\u5F52\u6863" };
    }
    const modes = [];
    if (visible(tools, ENTRY_TOOL, exec.agent)) modes.push("entry");
    if (visible(tools, ARCHIVE_TOOL, exec.agent)) modes.push("direct");
    if (!modes.length) modes.push("entry");
    let lastReason = "";
    for (const mode of modes) {
      const attempt = mode === "entry" ? await invoke(tools, exec, ENTRY_TOOL, { action: "call", tool: ARCHIVE_TOOL, arguments: args }, timeoutMs) : await invoke(tools, exec, ARCHIVE_TOOL, args, timeoutMs);
      if (attempt.ok) return decodeArchive(attempt.value);
      lastReason = attempt.reason;
      if (!attempt.unknown) return { status: "failed", reason: attempt.reason };
    }
    return { status: "unavailable", reason: `\u77E5\u8BC6\u5E93\u6CA1\u6709\u63D0\u4F9B ${ARCHIVE_TOOL}${lastReason ? `\uFF1A${lastReason}` : ""}` };
  }
  if (typeof tools.executable === "function") {
    const definition = tools.executable(ENTRY_TOOL) ?? tools.executable(ARCHIVE_TOOL);
    if (!definition) return { status: "unavailable", reason: `\u6CA1\u6709\u627E\u5230 dsh-knowledge \u7684 ${ARCHIVE_TOOL}` };
    const id = `dsh-defuddle:${randomUUID()}`;
    const composite = definition.name === ENTRY_TOOL;
    let batch;
    try {
      batch = await tools.execute({
        calls: [{
          type: "tool-call",
          id,
          name: definition.name,
          arguments: JSON.stringify(composite ? { action: "call", tool: ARCHIVE_TOOL, arguments: args } : args)
        }],
        signal: combineSignal(exec.signal, timeoutMs),
        ...exec.agent !== void 0 ? { agent: exec.agent } : {}
      });
    } catch (error) {
      return { status: "failed", reason: `HTML \u5F52\u6863\u5931\u8D25\uFF1A${error?.message ?? error}` };
    }
    const result = batch?.results?.find((entry) => entry.callId === id)?.result;
    if (result?.isError) return { status: "failed", reason: String(result?.error?.message ?? "\u5F52\u6863\u5931\u8D25").slice(0, 500) };
    return decodeArchive(typeof result?.value === "string" ? result.value : textOfContent(result?.content));
  }
  return { status: "unavailable", reason: "\u5BBF\u4E3B tools \u670D\u52A1\u4E0D\u652F\u6301\u76F4\u63A5\u8C03\u7528\u5176\u5B83\u63D2\u4EF6\u7684\u5DE5\u5177" };
}

// src/version.js
var VERSION = "0.2.2";

// src/runtime.js
var DEFAULT_CONFIG = {
  outputDir: "documents/web-clips",
  requestTimeoutMs: 2e4,
  maxHtmlBytes: 2e7,
  userAgent: "",
  acceptLanguage: "zh-CN,zh;q=0.9,en;q=0.8",
  allowPrivateHosts: false,
  allowLocalFiles: true,
  useAsyncExtractors: false,
  saveHtml: false,
  knowledgeLink: true,
  knowledgeBaseId: "",
  knowledgeBaseName: "",
  knowledgeTimeoutMs: 2e4,
  filenameMaxLength: 80
};
function bool(value, fallback) {
  return typeof value === "boolean" ? value : fallback;
}
function positiveInt(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}
function stringOf(value, fallback = "") {
  return typeof value === "string" ? value.trim() : fallback;
}
function normalizeConfig(config = {}) {
  const input = config && typeof config === "object" ? config : {};
  return {
    outputDir: stringOf(input.outputDir, DEFAULT_CONFIG.outputDir) || DEFAULT_CONFIG.outputDir,
    requestTimeoutMs: positiveInt(input.requestTimeoutMs, DEFAULT_CONFIG.requestTimeoutMs, 1e3, 12e4),
    maxHtmlBytes: positiveInt(input.maxHtmlBytes, DEFAULT_CONFIG.maxHtmlBytes, 64 * 1024, 4e7),
    userAgent: stringOf(input.userAgent, DEFAULT_CONFIG.userAgent),
    acceptLanguage: stringOf(input.acceptLanguage, DEFAULT_CONFIG.acceptLanguage),
    allowPrivateHosts: bool(input.allowPrivateHosts, DEFAULT_CONFIG.allowPrivateHosts),
    allowLocalFiles: bool(input.allowLocalFiles, DEFAULT_CONFIG.allowLocalFiles),
    useAsyncExtractors: bool(input.useAsyncExtractors, DEFAULT_CONFIG.useAsyncExtractors),
    saveHtml: bool(input.saveHtml, DEFAULT_CONFIG.saveHtml),
    knowledgeLink: bool(input.knowledgeLink, DEFAULT_CONFIG.knowledgeLink),
    knowledgeBaseId: stringOf(input.knowledgeBaseId, DEFAULT_CONFIG.knowledgeBaseId),
    knowledgeBaseName: stringOf(input.knowledgeBaseName, DEFAULT_CONFIG.knowledgeBaseName),
    knowledgeTimeoutMs: positiveInt(input.knowledgeTimeoutMs, DEFAULT_CONFIG.knowledgeTimeoutMs, 1e3, 12e4),
    filenameMaxLength: positiveInt(input.filenameMaxLength, DEFAULT_CONFIG.filenameMaxLength, 8, 120)
  };
}
function resolveBaseDir(ctx) {
  let fs;
  try {
    fs = typeof ctx?.get === "function" ? ctx.get("fs") : void 0;
  } catch {
    fs = void 0;
  }
  if (!fs) {
    try {
      fs = ctx?.fs;
    } catch {
      fs = void 0;
    }
  }
  const cwd = fs?.config?.cwd;
  return typeof cwd === "string" && cwd.trim() ? cwd : process.cwd();
}
function looksLikeUrl(value) {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(value);
}
function isHttp(value) {
  return /^https?:\/\//i.test(value);
}
function publicPage(page) {
  return {
    title: page.title,
    url: page.url,
    finalUrl: page.finalUrl,
    site: page.site,
    domain: page.domain,
    author: page.author,
    published: page.published,
    description: page.description,
    language: page.language,
    image: page.image,
    favicon: page.favicon,
    wordCount: page.wordCount,
    extractor: page.extractor,
    markdownChars: page.markdownChars,
    schema: page.schema
  };
}
function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  return [...new Set(tags.map((tag) => String(tag ?? "").trim()).filter(Boolean))].slice(0, 20);
}
function createRuntime(ctx, config = {}) {
  const settings = normalizeConfig(config);
  const baseDir = resolveBaseDir(ctx);
  function baseDirFor(exec) {
    const cwd = exec?.agent?.session?.header?.cwd;
    return typeof cwd === "string" && cwd.trim() ? cwd : baseDir;
  }
  async function readSource(source, { signal, cwd } = {}) {
    const raw = String(source ?? "").trim();
    if (!raw) throw new Error("\u94FE\u63A5\u662F\u7A7A\u7684");
    if (isHttp(raw)) {
      return fetchPage(raw, {
        timeoutMs: settings.requestTimeoutMs,
        maxBytes: settings.maxHtmlBytes,
        userAgent: settings.userAgent || void 0,
        acceptLanguage: settings.acceptLanguage || void 0,
        allowPrivateHosts: settings.allowPrivateHosts,
        signal
      });
    }
    if (/^file:/i.test(raw)) {
      if (!settings.allowLocalFiles) throw new Error("\u672C\u5730\u6587\u4EF6\u8BFB\u53D6\u88AB\u914D\u7F6E\u5173\u6389\u4E86\uFF08allowLocalFiles=false\uFF09");
      return readLocalPage(raw, { maxBytes: settings.maxHtmlBytes });
    }
    if (looksLikeUrl(raw)) throw new Error(`\u53EA\u652F\u6301 http/https \u94FE\u63A5\uFF0C\u6536\u5230\u7684\u662F ${raw.split(":")[0]}://`);
    if (!settings.allowLocalFiles) throw new Error("\u4E0D\u662F http(s) \u94FE\u63A5\uFF1B\u672C\u5730 HTML \u6587\u4EF6\u8BFB\u53D6\u53C8\u88AB\u914D\u7F6E\u5173\u6389\u4E86");
    const filePath = isAbsolute2(raw) ? raw : resolve2(cwd || baseDir, raw);
    return readLocalPage(filePath, { maxBytes: settings.maxHtmlBytes });
  }
  async function extract(source, options = {}) {
    const page = await readSource(source, { signal: options.signal, cwd: options.cwd });
    const pageUrl = options.baseUrl || page.finalUrl || page.url;
    const data = await extractPage(page.html, pageUrl, {
      language: options.language,
      contentSelector: options.contentSelector,
      removeImages: options.removeImages === true,
      useAsync: settings.useAsyncExtractors
    });
    data.finalUrl = page.finalUrl || pageUrl;
    data.url = page.url;
    data.bytes = page.bytes;
    data.charset = page.charset;
    data.rawHtml = page.html;
    return data;
  }
  async function save(input, exec, connectors = {}) {
    const source = String(input?.url ?? "").trim();
    if (!source) throw new Error("\u8BF7\u63D0\u4F9B\u8981\u4FDD\u5B58\u7684\u94FE\u63A5");
    const base = baseDirFor(exec);
    const page = await extract(source, {
      language: input.language,
      contentSelector: input.contentSelector,
      cwd: base,
      signal: exec?.signal
    });
    const markdown = renderDocument(page, {
      tags: normalizeTags(input.tags),
      savedAt: /* @__PURE__ */ new Date(),
      generator: `dsh-defuddle v${VERSION}`
    });
    const target = resolveClipTarget({
      baseDir: base,
      outputDir: settings.outputDir,
      path: input.path,
      name: input.name,
      title: page.title,
      url: page.url
    });
    const written = await writeClip({
      target,
      content: markdown,
      url: page.url,
      overwrite: input.overwrite === true
    });
    let htmlFile;
    let knowledgeHtml = { status: "skipped", reason: "\u672A\u4FDD\u5B58 HTML" };
    const wantHtml = input.saveHtml === true ? true : input.saveHtml === false ? false : settings.saveHtml;
    if (wantHtml && typeof page.rawHtml === "string" && page.rawHtml.trim()) {
      const htmlPath = written.path.replace(/\.md$/i, ".html");
      await writeFile2(htmlPath, page.rawHtml, "utf8");
      htmlFile = {
        path: htmlPath,
        displayPath: displayPath(htmlPath, base),
        bytes: Buffer.byteLength(page.rawHtml, "utf8")
      };
      if (input.knowledge !== false && settings.knowledgeLink) {
        knowledgeHtml = { status: "pending" };
      }
    }
    let knowledge = { status: "skipped", reason: "\u672C\u6B21\u8C03\u7528\u8981\u6C42\u53EA\u5B58\u6587\u4EF6\uFF08knowledge=false\uFF09" };
    if (input.knowledge !== false && settings.knowledgeLink) {
      const options = {
        filePath: written.path,
        title: page.title,
        knowledgeBaseId: input.knowledgeBaseId || settings.knowledgeBaseId,
        knowledgeBaseName: input.knowledgeBaseName || settings.knowledgeBaseName,
        timeoutMs: settings.knowledgeTimeoutMs
      };
      knowledge = connectors.link !== void 0 ? await connectors.link(options) : await linkToKnowledge({ tools: toolsServiceOf(ctx), exec, ...options });
    }
    if (knowledgeHtml.status === "pending" && htmlFile !== void 0) {
      const options = {
        filePath: htmlFile.path,
        title: `${page.title}\uFF08HTML \u539F\u6587\uFF09`,
        knowledgeBaseName: input.knowledgeBaseName || settings.knowledgeBaseName,
        timeoutMs: settings.knowledgeTimeoutMs
      };
      knowledgeHtml = connectors.archive !== void 0 ? await connectors.archive(options) : await archiveToKnowledge({ tools: toolsServiceOf(ctx), exec, ...options });
    }
    const preview = previewOf(markdown, Math.min(1200, Math.max(280, Number(input.previewChars) || 600)));
    return {
      page: publicPage(page),
      file: {
        path: written.path,
        displayPath: displayPath(written.path, base),
        bytes: written.bytes,
        action: written.action
      },
      knowledge,
      ...htmlFile === void 0 ? {} : { htmlFile },
      knowledgeHtml,
      markdownChars: markdown.length,
      preview: preview.text,
      previewTruncated: preview.truncated
    };
  }
  return { config: settings, baseDir, baseDirFor, extract, save };
}

// src/http-api.js
import { execFile } from "node:child_process";
import { randomUUID as randomUUID2 } from "node:crypto";
import { readFile as readFile4 } from "node:fs/promises";
import { resolve as resolve3, sep as sep2 } from "node:path";
import { promisify } from "node:util";

// src/settings.js
import { mkdir as mkdir2, readFile as readFile3, writeFile as writeFile3 } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname as dirname2, join as join2 } from "node:path";
var HOME = process.env.DSH_HOME ?? join2(homedir(), ".dsh");
var FILE = join2(HOME, "defuddle", "settings.json");
var DEFAULTS = { clipboardWatch: false };
async function readSettings() {
  try {
    const parsed = JSON.parse(await readFile3(FILE, "utf8"));
    return { ...DEFAULTS, ...parsed && typeof parsed === "object" ? parsed : {} };
  } catch {
    return { ...DEFAULTS };
  }
}
async function writeSettings(patch) {
  const current = await readSettings();
  const next = { ...current, ...patch && typeof patch === "object" ? patch : {} };
  await mkdir2(dirname2(FILE), { recursive: true });
  await writeFile3(FILE, `${JSON.stringify(next, null, 2)}
`, "utf8");
  return next;
}

// src/http-api.js
var run = promisify(execFile);
var CLIENT_HEADERS = { "x-dsh-knowledge-client": "management-web", accept: "application/json" };
var clipboardCache = { at: 0, text: "" };
function json(res, status, body) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
}
async function readJson(req, limit = 1e6) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw new Error("\u8BF7\u6C42\u4F53\u8FC7\u5927");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
function isLoopback(req) {
  const address = req.socket?.remoteAddress ?? "";
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}
function originOf(req) {
  const host = req.headers.host;
  return typeof host === "string" && host.length > 0 ? `http://${host}` : "http://127.0.0.1";
}
function createKnowledgeClient(origin, timeoutMs = 2e4) {
  const base = `${origin}/knowledge-local/v1`;
  const call = async (path, init = {}) => {
    const response = await fetch(`${base}/${path}`, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
      headers: { ...CLIENT_HEADERS, ...init.body === void 0 ? {} : { "content-type": "application/json" }, ...init.headers ?? {} }
    });
    const text = await response.text();
    let payload;
    try {
      payload = text ? JSON.parse(text) : void 0;
    } catch {
      payload = text;
    }
    if (!response.ok) throw new Error(typeof payload?.error === "string" ? payload.error : `knowledge API ${response.status}`);
    return payload;
  };
  const resolveBaseId = async (name2) => {
    if (!name2) return void 0;
    const bases = await call("knowledge-bases");
    const found = Array.isArray(bases) ? bases.find((base2) => base2.name === name2 && base2.status === "active") : void 0;
    if (found !== void 0) return found.id;
    const created = await call("knowledge-bases", {
      method: "POST",
      body: JSON.stringify({ draft: {
        name: name2,
        description: "\u7F51\u9875\u6293\u53D6\uFF1AMarkdown \u6B63\u6587\u4E0E\u539F\u59CB HTML\u3002",
        defaultTags: ["web-clip"],
        extractionInstructions: "",
        writebackPolicy: "conservative"
      } })
    });
    return created?.id;
  };
  return {
    async link({ filePath, title, knowledgeBaseId, knowledgeBaseName }) {
      const baseId = knowledgeBaseId || await resolveBaseId(knowledgeBaseName);
      const result = await call("doc-link", {
        method: "POST",
        body: JSON.stringify({
          path: filePath,
          ...title ? { title } : {},
          ...baseId ? { knowledgeBaseId: baseId } : {}
        })
      });
      return {
        status: "linked",
        entryId: result?.entryId,
        knowledgeBase: result?.knowledgeBaseId ?? baseId,
        title: result?.title ?? title,
        text: `\u5DF2${result?.refreshed ? "\u5237\u65B0" : "\u767B\u8BB0"}\u5916\u94FE\u6587\u6863\uFF1A${result?.title ?? title}`
      };
    },
    async archive() {
      return { status: "unavailable", reason: "\u76F4\u63A5\u63A5\u53E3\u6682\u4E0D\u652F\u6301 HTML \u5236\u54C1\u5F52\u6863\uFF0C\u8BF7\u7528 saveHtml:false" };
    }
  };
}
function registerHttp(scope, runtime) {
  const webServer = scope.webServer ?? scope.get?.("webServer");
  if (typeof webServer?.register !== "function") return () => {
  };
  return webServer.register({
    kind: "prefix",
    path: "/defuddle-api",
    handler: async (req, res) => {
      if (!isLoopback(req)) return json(res, 403, { ok: false, error: "\u53EA\u63A5\u53D7\u672C\u673A\u8BF7\u6C42" });
      const url = new URL(req.url ?? "/", "http://localhost");
      if (req.method === "GET" && url.pathname === "/defuddle-api/health") {
        return json(res, 200, { ok: true, outputDir: runtime.config.outputDir });
      }
      if (req.method === "GET" && url.pathname === "/defuddle-api/settings") {
        return json(res, 200, { ok: true, settings: await readSettings() });
      }
      if (req.method === "POST" && url.pathname === "/defuddle-api/settings") {
        try {
          const body = await readJson(req);
          const settings = await writeSettings(typeof body?.clipboardWatch === "boolean" ? { clipboardWatch: body.clipboardWatch } : {});
          return json(res, 200, { ok: true, settings });
        } catch (error) {
          return json(res, 400, { ok: false, error: String(error?.message ?? error).slice(0, 200) });
        }
      }
      if (req.method === "GET" && url.pathname === "/defuddle-api/clipboard") {
        const settings = await readSettings();
        if (settings.clipboardWatch !== true) return json(res, 200, { ok: true, enabled: false, text: "" });
        if (Date.now() - clipboardCache.at < 2e3) return json(res, 200, { ok: true, enabled: true, text: clipboardCache.text });
        try {
          const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-Clipboard -Raw"], { timeout: 3e3, windowsHide: true });
          clipboardCache.at = Date.now();
          clipboardCache.text = String(stdout ?? "").slice(0, 2e4);
          return json(res, 200, { ok: true, enabled: true, text: clipboardCache.text });
        } catch (error) {
          return json(res, 200, { ok: false, enabled: true, text: "", error: String(error?.message ?? error).slice(0, 200) });
        }
      }
      if (req.method === "GET" && url.pathname === "/defuddle-api/file") {
        const target = resolve3(url.searchParams.get("path") ?? "");
        const root = resolve3(runtime.baseDir, runtime.config.outputDir);
        if (target !== root && !target.startsWith(root + sep2)) return json(res, 403, { ok: false, error: "\u53EA\u5141\u8BB8\u8BFB\u53D6\u526A\u8F91\u76EE\u5F55\u5185\u7684\u6587\u4EF6" });
        try {
          const bytes = await readFile4(target);
          res.statusCode = 200;
          res.setHeader("content-type", "application/octet-stream");
          res.setHeader("cache-control", "no-store");
          res.end(bytes);
          return;
        } catch {
          return json(res, 404, { ok: false, error: "\u6587\u4EF6\u4E0D\u5B58\u5728" });
        }
      }
      if (req.method !== "POST" || url.pathname !== "/defuddle-api/save") {
        return json(res, 404, { ok: false, error: "not found" });
      }
      try {
        const body = await readJson(req);
        if (typeof body.url !== "string" || !body.url.trim()) return json(res, 400, { ok: false, error: "url is required" });
        const knowledge = createKnowledgeClient(originOf(req), runtime.config.knowledgeTimeoutMs);
        const result = await runtime.save({
          url: body.url.trim(),
          path: typeof body.path === "string" ? body.path : void 0,
          name: typeof body.name === "string" ? body.name : void 0,
          tags: Array.isArray(body.tags) ? body.tags : [],
          knowledge: body.knowledge !== false,
          saveHtml: body.saveHtml === true,
          knowledgeBaseId: typeof body.knowledgeBaseId === "string" ? body.knowledgeBaseId : void 0,
          knowledgeBaseName: typeof body.knowledgeBaseName === "string" ? body.knowledgeBaseName : void 0,
          previewChars: body.previewChars
        }, void 0, {
          link: (options) => knowledge.link(options),
          archive: (options) => knowledge.archive(options)
        });
        return json(res, 200, { ok: true, requestId: randomUUID2(), ...result });
      } catch (error) {
        return json(res, 500, { ok: false, error: String(error?.message ?? error).slice(0, 500) });
      }
    }
  });
}

// src/json.js
function jsonSafe(value) {
  if (value === null) return null;
  const type = typeof value;
  if (type === "string" || type === "boolean") return value;
  if (type === "number") return Number.isFinite(value) ? value : null;
  if (type === "bigint") return value.toString();
  if (Array.isArray(value)) {
    return value.map((item) => jsonSafe(item)).filter((item) => item !== void 0);
  }
  if (type === "object") {
    const output = {};
    for (const [key, item] of Object.entries(value)) {
      const safe = jsonSafe(item);
      if (safe !== void 0) output[key] = safe;
    }
    return output;
  }
  return void 0;
}

// src/tools.js
function requireString(value, name2) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name2} \u5FC5\u987B\u662F\u975E\u7A7A\u5B57\u7B26\u4E32`);
  return value.trim();
}
function clampInteger(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}
function textBlock(text) {
  return [{ type: "text", text }];
}
function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "?";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}
function pageLine(page) {
  const parts = [];
  if (page.site && page.site !== page.title) parts.push(page.site);
  else if (page.domain) parts.push(page.domain);
  if (page.author) parts.push(page.author);
  if (page.wordCount) parts.push(`${page.wordCount} \u8BCD`);
  parts.push(`Markdown ${page.markdownChars} \u5B57`);
  return parts.join(" \xB7 ");
}
function knowledgeLine(knowledge) {
  switch (knowledge?.status) {
    case "linked":
      return `\u77E5\u8BC6\u5E93\uFF1A\u5DF2\u767B\u8BB0\u5916\u94FE\u6587\u6863${knowledge.entryId ? `\uFF08entryId ${knowledge.entryId}` : ""}${knowledge.entryId && knowledge.knowledgeBase ? `\uFF0C\u77E5\u8BC6\u5E93 ${knowledge.knowledgeBase}` : ""}${knowledge.entryId ? "\uFF09" : ""}`;
    case "skipped":
      return `\u77E5\u8BC6\u5E93\uFF1A\u8DF3\u8FC7\uFF08${knowledge.reason ?? "\u672A\u5F00\u542F"}\uFF09`;
    case "unsupported":
      return `\u77E5\u8BC6\u5E93\uFF1A\u5F53\u524D\u77E5\u8BC6\u5E93\u540E\u7AEF\u4E0D\u652F\u6301\u5916\u94FE\u672C\u5730\u6587\u4EF6\uFF08${knowledge.reason ?? "linked source unavailable"}\uFF09`;
    case "unavailable":
      return `\u77E5\u8BC6\u5E93\uFF1A\u672A\u767B\u8BB0\uFF08${knowledge.reason ?? "dsh-knowledge \u4E0D\u53EF\u7528"}\uFF09`;
    case "failed":
      return `\u77E5\u8BC6\u5E93\uFF1A\u767B\u8BB0\u5931\u8D25\uFF08${knowledge.reason ?? "\u672A\u77E5\u9519\u8BEF"}\uFF09`;
    case "auto":
      return `\u77E5\u8BC6\u5E93\uFF1A\u7531\u8D44\u6599\u5E93\u5728\u672C\u8F6E\u7ED3\u675F\u540E\u81EA\u52A8\u5F52\u6863\uFF08${knowledge.reason ?? "\u65E0\u9700\u624B\u52A8\u767B\u8BB0"}\uFF09`;
    default:
      return "\u77E5\u8BC6\u5E93\uFF1A\u672A\u8054\u52A8";
  }
}
function saveReceipt(result) {
  const action = { created: "\u65B0\u5EFA", updated: "\u66F4\u65B0", copied: "\u53E6\u5B58" }[result.file.action] ?? result.file.action;
  const lines = [
    `\u5DF2\u4FDD\u5B58\uFF1A${result.file.displayPath ?? result.file.path}\uFF08${action}\uFF0C${formatBytes(result.file.bytes)}\uFF09`,
    `\u300A${result.page.title}\u300B\u2014 ${pageLine(result.page)}`,
    knowledgeLine(result.knowledge)
  ];
  if (result.htmlFile !== void 0) {
    const html = result.knowledgeHtml;
    const status = html?.status === "archived" ? `\u5DF2\u5165\u5E93${html.entryId ? `\uFF08entryId ${html.entryId}\uFF09` : ""}` : html?.status === "auto" ? "\u7531\u8D44\u6599\u5E93\u81EA\u52A8\u5F52\u6863" : html?.status === "skipped" ? `\u672A\u5165\u5E93\uFF08${html.reason ?? "\u8DF3\u8FC7"}\uFF09` : html?.status === "unavailable" ? `\u672A\u5165\u5E93\uFF08${html.reason ?? "\u77E5\u8BC6\u5E93\u4E0D\u53EF\u7528"}\uFF09` : html?.status === "failed" ? `\u5165\u5E93\u5931\u8D25\uFF08${html.reason ?? "\u672A\u77E5\u9519\u8BEF"}\uFF09` : "\u4EC5\u672C\u5730";
    lines.push(`HTML \u539F\u6587\uFF1A${result.htmlFile.displayPath ?? result.htmlFile.path}\uFF08${formatBytes(result.htmlFile.bytes)}\uFF0C${status}\uFF09`);
  }
  return lines.join("\n");
}
var EXTRACT = {
  name: "defuddle_extract",
  description: [
    "\u8BFB\u53D6\u4E00\u4E2A\u7F51\u9875\u94FE\u63A5\uFF0C\u62BD\u53D6\u7ED3\u6784\u5316\u9875\u9762\u6570\u636E\uFF08\u6807\u9898\u3001\u4F5C\u8005\u3001\u53D1\u5E03\u65F6\u95F4\u3001\u7AD9\u70B9\u3001\u6458\u8981\u3001\u8BED\u8A00\u3001\u5C01\u9762\u3001\u8BCD\u6570\u3001JSON-LD \u7CBE\u7B80\u4FE1\u606F\uFF09\u548C\u5E72\u51C0\u6B63\u6587 Markdown\u3002",
    "\u57FA\u4E8E defuddle \u7684\u6B63\u6587\u8BC6\u522B\uFF0C\u4F1A\u53BB\u6389\u5BFC\u822A\u3001\u5E7F\u544A\u548C\u9875\u811A\u3002\u53EA\u8BFB\u3001\u4E0D\u843D\u76D8\uFF1B\u8981\u4FDD\u5B58\u6210 md \u6587\u4EF6\u8BF7\u7528 defuddle_save\u3002",
    "\u652F\u6301 http(s) \u94FE\u63A5\uFF1B\u4E5F\u652F\u6301\u672C\u5730 HTML \u6587\u4EF6\u8DEF\u5F84\uFF08\u79BB\u7EBF/\u6D4B\u8BD5\uFF09\u3002"
  ].join(" "),
  parameters: {
    type: "object",
    properties: {
      url: { type: "string", description: "\u7F51\u9875\u94FE\u63A5\uFF08http/https\uFF09\uFF0C\u6216\u672C\u5730 HTML \u6587\u4EF6\u8DEF\u5F84\u3002" },
      includeMarkdown: { type: "boolean", description: "\u662F\u5426\u5728\u7ED3\u679C\u91CC\u5E26\u6B63\u6587 Markdown\uFF1B\u9ED8\u8BA4 false\uFF0C\u53EA\u7ED9 preview\u3002" },
      maxCharacters: { type: "integer", description: "Markdown \u6700\u591A\u8FD4\u56DE\u591A\u5C11\u5B57\u7B26\uFF0C\u9ED8\u8BA4 6000\uFF0C\u4E0A\u9650 100000\u3002" },
      language: { type: "string", description: "\u504F\u597D\u8BED\u8A00\uFF08BCP 47\uFF0C\u5982 zh\u3001en\uFF09\uFF0C\u7528\u4E8E\u6293\u53D6\u5934\u548C\u90E8\u5206\u7AD9\u70B9\u7684\u5B57\u5E55\u9009\u62E9\u3002" },
      contentSelector: { type: "string", description: "\u624B\u52A8\u6307\u5B9A\u6B63\u6587 CSS \u9009\u62E9\u5668\uFF0C\u8DF3\u8FC7\u81EA\u52A8\u8BC6\u522B\u3002" },
      removeImages: { type: "boolean", description: "\u53BB\u6389\u6B63\u6587\u91CC\u7684\u56FE\u7247\uFF0C\u9ED8\u8BA4 false\u3002" }
    },
    required: ["url"],
    additionalProperties: false
  },
  output: {
    schema: {
      type: "object",
      properties: {
        page: { type: "object", additionalProperties: true },
        preview: { type: "string" },
        markdown: { type: "string" },
        truncated: { type: "boolean" }
      },
      additionalProperties: true
    },
    render: (_args, value) => textBlock(value?.page ? `\u5DF2\u63D0\u53D6\u300A${value.page.title}\u300B\uFF08${pageLine(value.page)}\uFF09` : "\u5DF2\u63D0\u53D6")
  },
  timeoutMs: 6e4
};
var SAVE = {
  name: "defuddle_save",
  description: [
    "\u628A\u7F51\u9875\u4FDD\u5B58\u6210 Markdown \u6587\u4EF6\u3002\u5B89\u88C5 dsh-knowledge \u65F6\uFF0C\u4FDD\u5B58\u7684\u6587\u4EF6\u7531\u8D44\u6599\u5E93\u5728\u672C\u8F6E\u7ED3\u675F\u540E\u81EA\u52A8\u5F52\u6863\u3001\u89E3\u6790\u5E76\u7F16\u8BD1 Wiki\uFF08\u65B0\u7248\u53EA\u8BFB\u8D44\u6599\u5E93\u6A21\u5F0F\u4E0B\u65E0\u9700\u518D\u624B\u52A8\u767B\u8BB0\uFF1B\u65E7\u7248\u77E5\u8BC6\u5E93\u4F1A\u767B\u8BB0\u4E3A\u5916\u94FE\u77E5\u8BC6\u6587\u6863\uFF09\u3002",
    "\u7528\u6237\u8BF4\u300C\u4FDD\u5B58\u8FD9\u4E2A\u94FE\u63A5 / \u5B58\u6210 md / \u6574\u7406\u8FDB\u77E5\u8BC6\u5E93\u300D\u65F6\u7528\u5B83\uFF1B\u53EA\u8981\u8BFB\u53D6\u5185\u5BB9\u7528 defuddle_extract\u3002",
    "\u9ED8\u8BA4\u5199\u5230\u4F1A\u8BDD\u5DE5\u4F5C\u76EE\u5F55\u7684 documents/web-clips\uFF1B\u540C\u4E00 URL \u518D\u6B21\u4FDD\u5B58\u4F1A\u66F4\u65B0\u539F\u6587\u4EF6\uFF0C\u4E0D\u540C URL \u540C\u540D\u4F1A\u53E6\u5B58 -2\u3002",
    "knowledge=false \u53EF\u8DF3\u8FC7\u672C\u63D2\u4EF6\u7684\u65E7\u7248\u767B\u8BB0\uFF1B\u65B0\u7248\u8D44\u6599\u5E93\u4ECD\u6309\u8F6E\u672B\u81EA\u52A8\u5F52\u6863\u89C4\u5219\u5904\u7406\u4FDD\u5B58\u7684\u6587\u4EF6\u3002"
  ].join(" "),
  parameters: {
    type: "object",
    properties: {
      url: { type: "string", description: "\u7F51\u9875\u94FE\u63A5\uFF08http/https\uFF09\uFF0C\u6216\u672C\u5730 HTML \u6587\u4EF6\u8DEF\u5F84\u3002" },
      path: { type: "string", description: "\u4FDD\u5B58\u4F4D\u7F6E\uFF1A\u4EE5 .md \u7ED3\u5C3E\u5F53\u5B8C\u6574\u6587\u4EF6\u8DEF\u5F84\uFF0C\u5426\u5219\u5F53\u76EE\u5F55\uFF1B\u76F8\u5BF9\u8DEF\u5F84\u6309\u4F1A\u8BDD\u5DE5\u4F5C\u76EE\u5F55\u89E3\u6790\u3002\u7701\u7565\u7528\u914D\u7F6E\u7684 outputDir\u3002" },
      name: { type: "string", description: "\u6587\u4EF6\u540D\uFF08\u4E0D\u542B .md\uFF09\uFF0C\u7701\u7565\u65F6\u7528\u7F51\u9875\u6807\u9898\u3002" },
      overwrite: { type: "boolean", description: "\u540C\u540D\u4E14 URL \u4E0D\u540C\u65F6\u4E5F\u8986\u76D6\uFF0C\u9ED8\u8BA4 false\uFF08\u53E6\u5B58 -2\uFF09\u3002" },
      knowledge: { type: "boolean", description: "\u662F\u5426\u767B\u8BB0\u5230 dsh-knowledge\uFF0C\u9ED8\u8BA4 true\u3002" },
      saveHtml: { type: "boolean", description: "\u662F\u5426\u540C\u65F6\u4FDD\u5B58\u539F\u59CB HTML \u5E76\u5B58\u8FDB\u77E5\u8BC6\u5E93\u5236\u54C1\u5E93\uFF0C\u9ED8\u8BA4 false\uFF08HTML \u566A\u58F0\u5927\uFF0C\u9ED8\u8BA4\u4E0D\u4FDD\u5B58\uFF09\u3002" },
      knowledgeBaseId: { type: "string", description: "\u6307\u5B9A\u77E5\u8BC6\u5E93 id\uFF1B\u7701\u7565\u7528 default \u77E5\u8BC6\u5E93\u6216\u63D2\u4EF6\u914D\u7F6E\u3002" },
      knowledgeBaseName: { type: "string", description: "\u6309\u540D\u5B57\u6307\u5B9A\u77E5\u8BC6\u5E93\uFF1B\u4E0D\u5B58\u5728\u65F6\u81EA\u52A8\u521B\u5EFA\u3002knowledgeBaseId \u4F18\u5148\u3002" },
      tags: { type: "array", items: { type: "string" }, description: "frontmatter \u6807\u7B7E\uFF0C\u6700\u591A 20 \u4E2A\u3002" },
      language: { type: "string", description: "\u504F\u597D\u8BED\u8A00\uFF08BCP 47\uFF09\u3002" },
      contentSelector: { type: "string", description: "\u624B\u52A8\u6307\u5B9A\u6B63\u6587 CSS \u9009\u62E9\u5668\u3002" },
      previewChars: { type: "integer", description: "\u56DE\u6267\u91CC\u9644\u5E26\u7684\u6B63\u6587\u9884\u89C8\u5B57\u7B26\u6570\uFF0C\u9ED8\u8BA4 600\u3002" }
    },
    required: ["url"],
    additionalProperties: false
  },
  output: {
    schema: {
      type: "object",
      properties: {
        receipt: { type: "string" },
        page: { type: "object", additionalProperties: true },
        file: { type: "object", additionalProperties: true },
        knowledge: { type: "object", additionalProperties: true },
        markdownChars: { type: "integer" },
        preview: { type: "string" }
      },
      additionalProperties: true
    },
    render: (_args, value) => textBlock(value?.receipt ?? "\u5DF2\u4FDD\u5B58")
  },
  timeoutMs: 12e4
};
function registerTools(ctx, runtime) {
  const tools = typeof ctx?.get === "function" ? ctx.get("tools") : ctx?.tools;
  if (typeof tools?.register !== "function") return () => {
  };
  const extract = {
    ...EXTRACT,
    async execute(args, exec) {
      const url = requireString(args?.url, "url");
      const maxCharacters = clampInteger(args?.maxCharacters, 6e3, 200, 1e5);
      const page = await runtime.extract(url, {
        language: typeof args?.language === "string" ? args.language.trim() : void 0,
        contentSelector: typeof args?.contentSelector === "string" ? args.contentSelector.trim() : void 0,
        removeImages: args?.removeImages === true,
        cwd: runtime.baseDirFor(exec),
        signal: exec?.signal
      });
      const full = previewOf(page.markdown, maxCharacters);
      const preview = previewOf(page.markdown, 1200);
      const value = {
        page: publicPage(page),
        preview: preview.text,
        truncated: full.truncated
      };
      if (args?.includeMarkdown === true) value.markdown = full.text;
      return jsonSafe(value);
    }
  };
  const save = {
    ...SAVE,
    async execute(args, exec) {
      const url = requireString(args?.url, "url");
      const result = await runtime.save({
        url,
        path: typeof args?.path === "string" ? args.path.trim() : void 0,
        name: typeof args?.name === "string" ? args.name.trim() : void 0,
        overwrite: args?.overwrite === true,
        knowledge: args?.knowledge !== false,
        saveHtml: typeof args?.saveHtml === "boolean" ? args.saveHtml : void 0,
        knowledgeBaseId: typeof args?.knowledgeBaseId === "string" ? args.knowledgeBaseId.trim() : void 0,
        knowledgeBaseName: typeof args?.knowledgeBaseName === "string" ? args.knowledgeBaseName.trim() : void 0,
        tags: Array.isArray(args?.tags) ? args.tags : [],
        language: typeof args?.language === "string" ? args.language.trim() : void 0,
        contentSelector: typeof args?.contentSelector === "string" ? args.contentSelector.trim() : void 0,
        previewChars: args?.previewChars
      }, exec);
      const receipt = saveReceipt(result);
      return jsonSafe({ receipt, ...result });
    }
  };
  const disposers = [extract, save].map((definition) => tools.register(definition));
  return () => {
    for (const dispose of disposers) {
      try {
        dispose?.();
      } catch {
      }
    }
  };
}

// src/host.js
var name = "@cmjt/dsh-defuddle";
var inject = ["tools", "fs"];
function apply(ctx, config = {}) {
  const runtime = createRuntime(ctx, config);
  ctx.logger?.info?.(`dsh-defuddle v${VERSION} \u5DF2\u52A0\u8F7D\uFF1A\u8F93\u51FA\u76EE\u5F55 ${runtime.config.outputDir}`);
  ctx.effect(() => registerTools(ctx, runtime), "dsh-defuddle: agent tools");
  if (typeof ctx.inject === "function") {
    ctx.inject(["webServer"], (scope) => {
      scope.effect(() => registerHttp(scope, runtime), "dsh-defuddle: http api");
    });
  }
}
export {
  apply,
  inject,
  name
};
