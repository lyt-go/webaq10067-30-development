// run-tests.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

// ../frontend/src/domain/release-deps.ts
function stripQuery(value) {
  return value.split("?")[0].split("#")[0];
}
function normalizeLogicalPath(value) {
  const raw = stripQuery(value).replace(/\\/g, "/");
  const isAbsolute = raw.startsWith("/");
  const parts = raw.split("/");
  const out = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length && out[out.length - 1] !== "..") out.pop();
      else if (!isAbsolute) out.push("..");
      continue;
    }
    out.push(part);
  }
  return (isAbsolute ? "/" : "") + out.join("/");
}
function basenameOf(pathOrUrl) {
  const clean = stripQuery(pathOrUrl);
  const segments = clean.replace(/\\/g, "/").split("/").filter(Boolean);
  return segments[segments.length - 1] || clean;
}
function resourceKey(pathOrUrl) {
  const clean = stripQuery(pathOrUrl);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(clean)) {
    try {
      return normalizeLogicalPath(new URL(clean).pathname).replace(/^\/+/, "");
    } catch {
      return normalizeLogicalPath(clean).replace(/^\/+/, "");
    }
  }
  return normalizeLogicalPath(clean).replace(/^\/+/, "");
}
function resolveLogicalSpecifier(specifier, importerLogicalPath) {
  const spec = specifier.trim();
  if (!spec || /^[a-z][a-z0-9+.-]*:/i.test(spec) && !/^file:/i.test(spec)) {
    if (/^https?:\/\//i.test(spec)) return resourceKey(spec);
    return null;
  }
  if (spec.startsWith("/")) return normalizeLogicalPath(spec).replace(/^\/+/, "");
  const dir = importerLogicalPath.includes("/") ? importerLogicalPath.slice(0, importerLogicalPath.lastIndexOf("/") + 1) : "";
  return normalizeLogicalPath(dir + spec).replace(/^\/+/, "");
}
async function sha256Hex(text) {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  let h1 = 2166136261;
  let h2 = 16777619;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ code + i & 255, 2246822507) >>> 0;
  }
  return `fnv1a-${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}
var STATIC_IMPORT_RE = /(?:^|[\s;}])(?:import|export)\b[^;]*?\bfrom\s*['"]([^'"]+)['"]|(?:^|[\s;}])import\s*['"]([^'"]+)['"]/g;
var DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
function parseModuleImports(source) {
  const found = [];
  const seen = /* @__PURE__ */ new Set();
  const push = (specifier, kind, index) => {
    const dedupeKey = `${kind}:${specifier}:${index}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    found.push({ specifier, kind, index });
  };
  for (const match of source.matchAll(STATIC_IMPORT_RE)) {
    const specifier = match[1] ?? match[2];
    if (specifier) push(specifier, "static", match.index ?? 0);
  }
  for (const match of source.matchAll(DYNAMIC_IMPORT_RE)) {
    if (match[1]) push(match[1], "dynamic", match.index ?? 0);
  }
  return found.sort((a, b) => a.index - b.index);
}
function computeSharedFirstOpen(pages) {
  const phaseByKey = /* @__PURE__ */ new Map();
  const requestByKey = /* @__PURE__ */ new Map();
  const nameByKey = /* @__PURE__ */ new Map();
  for (const page of pages) {
    for (const req of page.requests) {
      const key = resourceKey(req.url || req.path);
      if (!key) continue;
      const phases = phaseByKey.get(key) ?? {};
      const previous = phases[page.pageId];
      if (!previous || previous === "on-click" && req.phase === "first-open") {
        phases[page.pageId] = req.phase;
      }
      phaseByKey.set(key, phases);
      if (!requestByKey.has(key)) requestByKey.set(key, req);
      if (!nameByKey.has(key)) {
        nameByKey.set(key, { path: key, name: req.name || basenameOf(req.url || req.path) });
      }
    }
  }
  const sharedFirstOpen = [];
  const clickOnlySet = /* @__PURE__ */ new Set();
  for (const [key, phases] of phaseByKey) {
    const firstOpenPages = Object.entries(phases).filter(([, phase]) => phase === "first-open").map(([pageId]) => pageId);
    const meta = nameByKey.get(key);
    const req = requestByKey.get(key);
    if (firstOpenPages.length >= 2) {
      const pageNames = pages.filter((p) => firstOpenPages.includes(p.pageId)).map((p) => p.pageName);
      sharedFirstOpen.push({
        key,
        path: meta.path,
        name: meta.name,
        pages: firstOpenPages,
        pageNames,
        releaseId: inferReleaseId(key, pages, req)
      });
    }
    const allPhases = Object.values(phases);
    if (allPhases.every((phase) => phase === "on-click")) {
      clickOnlySet.add(meta.name);
    } else if (allPhases.includes("on-click") && !firstOpenPages.length) {
      clickOnlySet.add(meta.name);
    }
  }
  return {
    sharedFirstOpen: sharedFirstOpen.sort((a, b) => a.key.localeCompare(b.key)),
    clickOnly: [.../* @__PURE__ */ new Set([...clickOnlySet])].sort(),
    phaseByKey,
    requestByKey
  };
}
function inferReleaseId(key, pages, req) {
  const marker = key.split("/")[0] === "pub" && key.split("/")[1] ? `rel-dir-${key.split("/")[1]}` : void 0;
  if (marker) return marker;
  return void 0;
}
function buildReleaseIndex(releases) {
  const index = /* @__PURE__ */ new Map();
  for (const release of releases) {
    for (const script of release.scripts) {
      const key = resourceKey(script.path || script.url);
      index.set(key, { release, script, key });
      if (script.url) index.set(resourceKey(script.url), { release, script, key });
    }
  }
  return index;
}
function resolveRegistryEntry(input, releases) {
  const raw = input.trim();
  const key = resourceKey(raw);
  const name = basenameOf(raw);
  let fallback = null;
  for (const release of releases) {
    for (const script of release.scripts) {
      if (script.treeEntry && script.treeEntry.trim() === raw) return { release, script };
      if (resourceKey(script.path) === key || resourceKey(script.url) === key) return { release, script };
      if (script.name === name && (script.importKind === "entry" || script.phase === "first-open" || script.treeEntry)) {
        fallback = { release, script };
      }
    }
  }
  return fallback;
}
async function walkGraph(rootKey, rootText, env) {
  const nodes = [];
  const byKey = /* @__PURE__ */ new Map();
  const queue = [
    { key: rootKey, text: rootText, depth: 0 }
  ];
  const maxDepth = env.maxDepth ?? 12;
  while (queue.length) {
    const task = queue.shift();
    const existing = byKey.get(task.key);
    if (existing && existing.text !== void 0 && task.text === void 0) {
    }
    let text = task.text;
    let status;
    let unreadableReason;
    if (text === void 0) {
      if (!env.captureContent && task.depth > 0) {
        const stub = {
          key: task.key,
          specifier: task.edge?.specifier ?? task.key,
          kind: task.edge?.kind === "dynamic" ? "dynamic" : "static",
          phase: task.edge?.kind === "dynamic" ? "on-click" : "first-open",
          importerKey: task.from,
          trigger: task.edge?.kind === "dynamic" ? env.triggerBySpecifier?.(task.edge.specifier) : void 0,
          depth: task.depth
        };
        nodes.push(stub);
        byKey.set(task.key, stub);
        continue;
      }
      const read = await env.read(task.key);
      text = read.text;
      status = read.status;
      if (read.status >= 400 || text === null) {
        unreadableReason = `\u5B9E\u9645\u53D1\u5E03\u8D44\u6E90\u4E0D\u53EF\u8BFB\uFF08HTTP ${read.status}\uFF09`;
      }
    }
    const edgeKind = task.edge?.kind === "dynamic" ? "dynamic" : task.edge ? "static" : "entry";
    const phase = task.edge?.kind === "dynamic" ? "on-click" : "first-open";
    const node = {
      key: task.key,
      specifier: task.edge?.specifier ?? task.key,
      kind: edgeKind,
      phase,
      importerKey: task.from,
      trigger: task.edge?.kind === "dynamic" ? env.triggerBySpecifier?.(task.edge.specifier) : void 0,
      text: unreadableReason ? void 0 : text,
      status,
      unreadableReason,
      depth: task.depth
    };
    if (byKey.has(task.key)) {
      const prev = byKey.get(task.key);
      if (prev.phase === "first-open" || node.phase === "first-open") prev.phase = "first-open";
      if (node.kind === "dynamic" && prev.kind !== "entry") prev.kind = prev.kind === "static" ? "static" : prev.kind;
      if (node.unreadableReason) prev.unreadableReason = node.unreadableReason;
      if (node.text !== void 0) prev.text = node.text;
      continue;
    }
    byKey.set(task.key, node);
    nodes.push(node);
    if (!node.text || task.depth >= maxDepth) continue;
    const imports = parseModuleImports(node.text);
    for (const imp of imports) {
      const resolved = env.resolve(imp.specifier, task.key);
      if (!resolved) continue;
      if (byKey.has(resolved) || queue.some((q) => q.key === resolved)) continue;
      queue.push({ key: resolved, depth: task.depth + 1, from: task.key, edge: imp });
    }
  }
  return nodes;
}
function createFetchReader(options = {}) {
  return {
    async read(url) {
      const target = resolveLiveUrl(url, options.baseUrl);
      const response = await fetch(target, { cache: "no-store" });
      const text = await response.text();
      return { text, status: response.status, url: response.url || target };
    }
  };
}
function resolveLiveUrl(input, baseUrl) {
  if (/^https?:\/\//i.test(input) || input.startsWith("data:") || input.startsWith("blob:")) return input;
  const origin = typeof globalThis !== "undefined" ? globalThis.location?.origin : void 0;
  const base = baseUrl ?? origin ?? "http://127.0.0.1:5173/";
  try {
    return new URL(input, base.endsWith("/") ? base : `${base}/`).toString();
  } catch {
    return input;
  }
}
function makeResultId(now, seq) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `RET-${y}${m}${d}-${String(seq).padStart(2, "0")}`;
}
var fallbackSeq = 0;
async function retrievePublishedDependencies(params) {
  const now = params.now ? new Date(params.now) : /* @__PURE__ */ new Date();
  const resultId = params.resultId ?? makeResultId(now, ++fallbackSeq);
  const revision = params.revision ?? 1;
  const pages = params.pages ?? [];
  const releases = params.releases ?? [];
  const captureContent = params.captureContent !== false;
  const shared = computeSharedFirstOpen(pages);
  const releaseIndex = buildReleaseIndex(releases);
  const warnings = [];
  const unreadable = [];
  const contents = {};
  const mode = params.mode === "live" ? "live-http" : params.mode === "registry" ? "registry" : releases.length ? "registry" : "live-http";
  const entry = {
    ...params.entryMeta,
    entryModule: params.input
  };
  let nodes = [];
  let usedMode = mode;
  if (mode === "registry") {
    const matched = resolveRegistryEntry(params.input, releases);
    if (!matched) {
      warnings.push(`\u5165\u53E3\u201C${params.input}\u201D\u672A\u5728\u4EFB\u4F55\u53D1\u5E03\u767B\u8BB0\u4E2D\u89E3\u6790\u5230\u5B9E\u9645\u53D1\u5E03\u811A\u672C\uFF0C\u6539\u4E3A\u5B9E\u65F6\u53D1\u5E03\u5730\u5740\u68C0\u7D22`);
      usedMode = "live-http";
    } else {
      const { release, script } = matched;
      entry.resolvedUrl = script.url;
      entry.releaseId = release.releaseId;
      const rootKey = resourceKey(script.path || script.url);
      const registryReader = {
        async read(key) {
          const hit = releaseIndex.get(key);
          if (hit && hit.script.content !== void 0) {
            return { text: hit.script.content, status: hit.script.cleaned ? 410 : 200, url: hit.script.url };
          }
          const anyHit = releaseIndex.get(key);
          if (anyHit && anyHit.script.content !== void 0) {
            return { text: anyHit.script.content, status: anyHit.script.cleaned ? 410 : 200, url: anyHit.script.url };
          }
          return { text: "", status: 404, url: key };
        }
      };
      nodes = await walkGraph(rootKey, script.content, {
        resolve: (spec, importerKey) => resolveLogicalSpecifier(spec, importerKey),
        read: (key) => registryReader.read(key),
        captureContent
      });
      if (script.cleaned) unreadable.push({ url: script.url, reason: `\u5165\u53E3\u6240\u5C5E\u65E7\u5206\u7247\u5DF2\u88AB ${script.cleanedBy ?? "\u4ED6\u4EBA"} \u6E05\u7406` });
    }
  }
  if (usedMode === "live-http") {
    const reader = params.reader ?? createFetchReader({ baseUrl: params.baseUrl });
    const rootUrl = resolveLiveUrl(params.input, params.baseUrl);
    entry.resolvedUrl = rootUrl;
    const rootKey = resourceKey(rootUrl);
    const rootRead = await reader.read(rootUrl);
    if (rootRead.status >= 400) {
      unreadable.push({ url: rootUrl, reason: `\u5165\u53E3\u5728\u5B9E\u9645\u53D1\u5E03\u8D44\u6E90\u4E2D\u4E0D\u53EF\u8BFB\uFF08HTTP ${rootRead.status}\uFF09` });
    }
    nodes = await walkGraph(rootKey, rootRead.text || void 0, {
      resolve: (spec, importerKey) => {
        if (/^https?:\/\//i.test(spec)) return resourceKey(spec);
        try {
          return resourceKey(new URL(spec, importerKey.startsWith("http") ? importerKey : rootUrl).toString());
        } catch {
          return resolveLogicalSpecifier(spec, importerKey);
        }
      },
      read: async (key) => {
        const hit = releaseIndex.get(key);
        const url = hit ? hit.script.url : `/${key}`;
        return reader.read(resolveLiveUrl(url, params.baseUrl));
      },
      captureContent
    });
  }
  const dependencies = [];
  const depKeyToDepId = /* @__PURE__ */ new Map();
  const namePeerMap = /* @__PURE__ */ new Map();
  for (const node of nodes) {
    const key = node.key;
    const indexHit = releaseIndex.get(key);
    const obsReq = shared.requestByKey.get(key);
    const obsPhases = shared.phaseByKey.get(key) ?? {};
    let releaseId = indexHit?.release.releaseId ?? entry.releaseId ?? "live";
    let releaseVersion = indexHit?.release.version ?? "";
    let scriptPath = indexHit?.script.path ?? key;
    let url = indexHit?.script.url ?? (key.startsWith("/") ? key : `/${key}`);
    const name = indexHit?.script.name ?? basenameOf(key);
    const phase = obsReq?.phase ?? node.phase;
    const depId = `${releaseId}::${scriptPath}`;
    depKeyToDepId.set(key, depId);
    const content = node.text;
    let sha256 = null;
    let obtained = false;
    if (content !== void 0 && !node.unreadableReason) {
      sha256 = await sha256Hex(content);
      obtained = true;
      contents[depId] = content;
    } else if (captureContent && indexHit?.script.content !== void 0 && !indexHit.script.cleaned) {
      const registryContent = indexHit.script.content;
      sha256 = indexHit.script.sha256 ?? await sha256Hex(registryContent);
      obtained = true;
      contents[depId] = registryContent;
    }
    const sharedEntry = shared.sharedFirstOpen.find((s) => s.key === key);
    const warningsForDep = [];
    if (node.unreadableReason) warningsForDep.push(node.unreadableReason);
    if (indexHit?.script.cleaned) warningsForDep.push("\u8BE5\u53D1\u5E03\u5206\u7247\u5DF2\u88AB\u6E05\u7406\uFF08\u4FDD\u7559\u8EAB\u4EFD\u4E0E\u53F0\u8D26\uFF0C\u4E0D\u4E0E\u540C\u540D\u65B0\u811A\u672C\u6DF7\u7528\uFF09");
    const dep = {
      depId,
      scriptPath,
      name,
      url,
      releaseId,
      releaseVersion,
      sha256,
      obtained,
      capturedAt: obtained ? now.toISOString() : void 0,
      loadPhase: phase,
      importKind: node.kind,
      trigger: node.trigger ?? obsReq?.trigger,
      viaEntry: params.input,
      importerPath: node.importerKey,
      firstOpenShared: Boolean(sharedEntry),
      sharedPages: sharedEntry?.pages ?? [],
      pagePhases: obsPhases,
      sameNamePeers: [],
      warnings: warningsForDep
    };
    dependencies.push(dep);
    const peers = namePeerMap.get(name) ?? [];
    peers.push(dep);
    namePeerMap.set(name, peers);
  }
  for (const peers of namePeerMap.values()) {
    if (peers.length > 1) {
      for (const dep of peers) {
        dep.sameNamePeers = peers.filter((p) => p.depId !== dep.depId).map((p) => p.depId);
      }
    }
  }
  for (const page of pages) {
    for (const req of page.requests) {
      const key = resourceKey(req.url || req.path);
      if (dependencies.some((d) => resourceKey(d.scriptPath || d.url) === key)) continue;
      const indexHit = releaseIndex.get(key);
      const releaseId = indexHit?.release.releaseId ?? "observed";
      const scriptPath = indexHit?.script.path ?? key;
      const depId = `${releaseId}::${scriptPath}`;
      const sharedEntry = shared.sharedFirstOpen.find((s) => s.key === key);
      const dep = {
        depId,
        scriptPath,
        name: req.name || basenameOf(key),
        url: req.url,
        releaseId,
        releaseVersion: indexHit?.release.version ?? "",
        sha256: req.sha256 ?? indexHit?.script.sha256 ?? null,
        obtained: req.obtained || Boolean(indexHit?.script.content),
        capturedAt: req.obtained ? req.observedAt ?? now.toISOString() : void 0,
        loadPhase: req.phase,
        importKind: req.phase === "first-open" ? "html-tag" : "dynamic",
        trigger: req.trigger,
        viaEntry: params.input,
        firstOpenShared: Boolean(sharedEntry),
        sharedPages: sharedEntry?.pages ?? [page.pageId],
        pagePhases: shared.phaseByKey.get(key) ?? { [page.pageId]: req.phase },
        sameNamePeers: [],
        warnings: []
      };
      if (indexHit?.script.content && dep.obtained) contents[depId] = indexHit.script.content;
      dependencies.push(dep);
    }
  }
  for (const u of unreadable) {
    if (!unreadable.some((x) => x.url === u.url)) unreadable.push(u);
  }
  const stats = {
    scriptsLocated: dependencies.length,
    firstOpen: dependencies.filter((d) => d.loadPhase === "first-open").length,
    onClick: dependencies.filter((d) => d.loadPhase === "on-click").length,
    sharedFirstOpen: dependencies.filter((d) => d.firstOpenShared).length,
    captured: dependencies.filter((d) => d.obtained && d.sha256).length,
    unreadable: unreadable.length
  };
  const releaseRefs = /* @__PURE__ */ new Map();
  for (const dep of dependencies) {
    const rel = releases.find((r) => r.releaseId === dep.releaseId);
    if (rel) releaseRefs.set(rel.releaseId, { releaseId: rel.releaseId, version: rel.version, baseUrl: rel.baseUrl });
  }
  if (entry.releaseId && !releaseRefs.has(entry.releaseId)) {
    const rel = releases.find((r) => r.releaseId === entry.releaseId);
    if (rel) releaseRefs.set(rel.releaseId, { releaseId: rel.releaseId, version: rel.version, baseUrl: rel.baseUrl });
  }
  const retrieval = {
    resultId,
    revision,
    entry,
    queriedAt: now.toISOString(),
    mode: usedMode,
    releases: [...releaseRefs.values()],
    dependencies,
    pages,
    sharedFirstOpen: shared.sharedFirstOpen,
    clickOnly: shared.clickOnly,
    unreadable,
    warnings,
    stats
  };
  return { retrieval, contents };
}
async function verifyCapturedArtifact(content, expectedSha256) {
  const sha256 = await sha256Hex(content);
  const checks = [
    { name: "\u5185\u5BB9\u6307\u7EB9\u4E00\u81F4", ok: sha256 === expectedSha256, detail: `\u671F\u671B ${expectedSha256.slice(0, 16)}\u2026\uFF0C\u5B9E\u9645 ${sha256.slice(0, 16)}\u2026` },
    { name: "\u65E7\u8D44\u6E90\u5185\u5BB9\u53EF\u8BFB", ok: content.length > 0 && !content.includes("\0"), detail: `\u6587\u672C\u957F\u5EA6 ${content.length}` }
  ];
  const imports = parseModuleImports(content);
  const looksLikeModule = /\b(import|export|function|const|let|var|class)\b/.test(content) || imports.length > 0;
  checks.push({
    name: "\u811A\u672C\u7ED3\u6784\u53EF\u89E3\u6790",
    ok: looksLikeModule,
    detail: imports.length ? `\u89E3\u6790\u5230 ${imports.length} \u6761 import` : "\u672A\u53D1\u73B0 import\uFF0C\u6309\u666E\u901A\u811A\u672C\u6821\u9A8C"
  });
  return { ok: checks.every((c) => c.ok), sha256, checks };
}

// ../frontend/src/domain/release-scenario.ts
var SCENARIO_SEED_AT = "2025-11-21T14:05:00+08:00";
var OLD_RELEASE_ID = "rel-1.2.1";
var NEW_RELEASE_ID = "rel-1.3.0";
var V1_COMMON_JS = `// \u62C6\u5305\u5206\u7247\u516C\u5171\u8FD0\u884C\u65F6\uFF08\u65E7\u53D1\u5E03 1.2.1\uFF0C\u9996\u5F00\u5171\u540C\u4F7F\u7528\uFF09
export const SHARED_RUNTIME = 'common-runtime-v1'
export function sharedTag() {
  return 'common@1.2.1'
}
`;
var V1_ATLAS_JS = `// \u751F\u4EA7\u56FE\u518C\u9875\u9762\u9996\u5F00\u5165\u53E3\uFF08\u65E7\u53D1\u5E03 1.2.1\uFF09
import { sharedTag } from './common.js'

const button = document.querySelector('#open')
if (button) {
  button.addEventListener('click', async () => {
    // \u70B9\u51FB\u540E\u7684\u6CBF\u7EBF\u5256\u9762\u8BF7\u6C42\uFF1A\u52A8\u6001\u52A0\u8F7D\uFF0C\u4E0D\u5C5E\u4E8E\u9996\u5F00\u5171\u7528
    const { renderProfile } = await import('./profile.js')
    renderProfile(document.querySelector('#profile'))
  })
}

export const atlasVersion = '1.2.1'
export function atlasTag() {
  return \`atlas@1.2.1+\${sharedTag()}\`
}
`;
var V1_PROFILE_JS = `// \u6CBF\u7EBF\u5256\u9762\u6E32\u67D3\uFF08\u65E7\u53D1\u5E03 1.2.1\uFF09
// \u6CE8\u610F\uFF1A\u8FD9\u662F\u65E7\u7248\u540C\u540D\u811A\u672C profile.js\uFF0C\u5185\u5BB9\u6307\u7EB9\u4E0E\u65B0\u7248 1.3.0 \u4E0D\u540C\u3002
const segments = [['\u5317\u5761', 116, 238], ['\u5C71\u810A', 238, 351], ['\u4E1C\u8C37', 351, 127]]

export function renderProfile(container) {
  const list = document.createElement('ol')
  for (const [name, start, finish] of segments) {
    const row = document.createElement('li')
    row.textContent = \`\${name}\uFF1A\${start} \u81F3 \${finish} \u7C73\uFF08\u65E7\u7248 1.2.1\uFF09\`
    list.append(row)
  }
  container.replaceChildren(list)
}

export const PROFILE_RELEASE = '1.2.1'
`;
var V1_CHUNK_JS = `// \u62C6\u5305\u5206\u7247\u9875\u9762\u9996\u5F00\u5165\u53E3\uFF08\u65E7\u53D1\u5E03 1.2.1\uFF09
import { sharedTag } from './common.js'

export const chunkVersion = '1.2.1'
export function chunkTag() {
  return \`chunk@1.2.1+\${sharedTag()}\`
}
`;
var V2_COMMON_JS = `// \u62C6\u5305\u5206\u7247\u516C\u5171\u8FD0\u884C\u65F6\uFF08\u65B0\u53D1\u5E03 1.3.0\uFF0C\u9996\u5F00\u5171\u540C\u4F7F\u7528\uFF09
export const SHARED_RUNTIME = 'common-runtime-v2'
export function sharedTag() {
  return 'common@1.3.0'
}
`;
var V2_ATLAS_JS = `// \u751F\u4EA7\u56FE\u518C\u9875\u9762\u9996\u5F00\u5165\u53E3\uFF08\u65B0\u53D1\u5E03 1.3.0\uFF09
import { sharedTag } from './common.js'

const button = document.querySelector('#open')
if (button) {
  button.addEventListener('click', async () => {
    const { renderProfile } = await import('./profile.js')
    renderProfile(document.querySelector('#profile'))
  })
}

export const atlasVersion = '1.3.0'
export function atlasTag() {
  return \`atlas@1.3.0+\${sharedTag()}\`
}
`;
var V2_PROFILE_JS = `// \u6CBF\u7EBF\u5256\u9762\u6E32\u67D3\uFF08\u65B0\u53D1\u5E03 1.3.0\uFF09
// \u540C\u540D\u811A\u672C profile.js \u7684\u65B0\u7248\u672C\uFF1A\u4E0D\u5F97\u66FF\u65E7\u53D1\u5E03 1.2.1 \u7684\u590D\u67E5\u7533\u8BF7\u901A\u8FC7\u3002
const segments = [['\u5317\u5761', 116, 238], ['\u5C71\u810A', 238, 351], ['\u4E1C\u8C37', 351, 127]]

export function renderProfile(container) {
  const list = document.createElement('ol')
  for (const [name, start, finish] of segments) {
    const row = document.createElement('li')
    row.textContent = \`\${name}\uFF1A\${start} \u81F3 \${finish} \u7C73\uFF08\u65B0\u7248 1.3.0\uFF09\`
    list.append(row)
  }
  container.replaceChildren(list)
}

export const PROFILE_RELEASE = '1.3.0'
`;
var V2_CHUNK_JS = `// \u62C6\u5305\u5206\u7247\u9875\u9762\u9996\u5F00\u5165\u53E3\uFF08\u65B0\u53D1\u5E03 1.3.0\uFF09
import { sharedTag } from './common.js'

export const chunkVersion = '1.3.0'
export function chunkTag() {
  return \`chunk@1.3.0+\${sharedTag()}\`
}
`;
function buildScenarioReleases() {
  return [
    {
      releaseId: OLD_RELEASE_ID,
      version: "1.2.1",
      publishedAt: "2025-11-21T14:10:00+08:00",
      baseUrl: "/pub/v1/",
      current: false,
      cleaned: false,
      scripts: [
        {
          path: "pub/v1/atlas.js",
          name: "atlas.js",
          url: "/pub/v1/atlas.js",
          releaseId: OLD_RELEASE_ID,
          releaseVersion: "1.2.1",
          content: V1_ATLAS_JS,
          treeEntry: "src/pages/Product.ts",
          phase: "first-open",
          importKind: "entry"
        },
        {
          path: "pub/v1/common.js",
          name: "common.js",
          url: "/pub/v1/common.js",
          releaseId: OLD_RELEASE_ID,
          releaseVersion: "1.2.1",
          content: V1_COMMON_JS,
          phase: "first-open",
          importKind: "static"
        },
        {
          path: "pub/v1/profile.js",
          name: "profile.js",
          url: "/pub/v1/profile.js",
          releaseId: OLD_RELEASE_ID,
          releaseVersion: "1.2.1",
          content: V1_PROFILE_JS,
          phase: "on-click",
          importKind: "dynamic",
          trigger: "button#open click"
        },
        {
          path: "pub/v1/chunk.js",
          name: "chunk.js",
          url: "/pub/v1/chunk.js",
          releaseId: OLD_RELEASE_ID,
          releaseVersion: "1.2.1",
          content: V1_CHUNK_JS,
          phase: "first-open",
          importKind: "entry"
        }
      ]
    },
    {
      releaseId: NEW_RELEASE_ID,
      version: "1.3.0",
      publishedAt: "2025-12-01T10:00:00+08:00",
      baseUrl: "/pub/v2/",
      current: true,
      cleaned: false,
      scripts: [
        {
          path: "pub/v2/atlas.js",
          name: "atlas.js",
          url: "/pub/v2/atlas.js",
          releaseId: NEW_RELEASE_ID,
          releaseVersion: "1.3.0",
          content: V2_ATLAS_JS,
          phase: "first-open",
          importKind: "entry"
        },
        {
          path: "pub/v2/common.js",
          name: "common.js",
          url: "/pub/v2/common.js",
          releaseId: NEW_RELEASE_ID,
          releaseVersion: "1.3.0",
          content: V2_COMMON_JS,
          phase: "first-open",
          importKind: "static"
        },
        {
          path: "pub/v2/profile.js",
          name: "profile.js",
          url: "/pub/v2/profile.js",
          releaseId: NEW_RELEASE_ID,
          releaseVersion: "1.3.0",
          content: V2_PROFILE_JS,
          phase: "on-click",
          importKind: "dynamic",
          trigger: "button#open click"
        },
        {
          path: "pub/v2/chunk.js",
          name: "chunk.js",
          url: "/pub/v2/chunk.js",
          releaseId: NEW_RELEASE_ID,
          releaseVersion: "1.3.0",
          content: V2_CHUNK_JS,
          phase: "first-open",
          importKind: "entry"
        }
      ]
    }
  ];
}
function buildScenarioPages() {
  const at = SCENARIO_SEED_AT;
  return [
    {
      pageId: "production-atlas",
      pageName: "\u751F\u4EA7\u56FE\u518C\uFF08\u73B0\u573A\u8DEF\u7EBF\u56FE\u518C\uFF09",
      url: "/pub/v1/atlas.html",
      observedAt: at,
      requests: [
        {
          pageId: "production-atlas",
          url: "/pub/v1/atlas.js",
          path: "pub/v1/atlas.js",
          name: "atlas.js",
          phase: "first-open",
          initiator: 'HTML <script type="module" src="./atlas.js">',
          status: 200,
          fromCache: false,
          obtained: true,
          observedAt: at
        },
        {
          pageId: "production-atlas",
          url: "/pub/v1/common.js",
          path: "pub/v1/common.js",
          name: "common.js",
          phase: "first-open",
          initiator: "atlas.js \u9759\u6001 import",
          status: 200,
          fromCache: false,
          obtained: true,
          observedAt: at
        },
        {
          pageId: "production-atlas",
          url: "/pub/v1/profile.js",
          path: "pub/v1/profile.js",
          name: "profile.js",
          phase: "on-click",
          trigger: "\u70B9\u51FB #open\u300C\u67E5\u770B\u6CBF\u7EBF\u5256\u9762\u300D",
          initiator: 'atlas.js \u52A8\u6001 import("./profile.js")',
          status: 200,
          fromCache: false,
          obtained: true,
          observedAt: "2025-11-21T14:06:10+08:00"
        }
      ]
    },
    {
      pageId: "chunk-shards",
      pageName: "\u62C6\u5305\u5206\u7247\u5DE5\u4F5C\u53F0",
      url: "/chunk",
      observedAt: at,
      requests: [
        {
          pageId: "chunk-shards",
          url: "/pub/v1/chunk.js",
          path: "pub/v1/chunk.js",
          name: "chunk.js",
          phase: "first-open",
          initiator: "\u62C6\u5305\u5206\u7247\u9875\u9996\u5F00\u5165\u53E3",
          status: 200,
          fromCache: false,
          obtained: true,
          observedAt: at
        },
        {
          pageId: "chunk-shards",
          url: "/pub/v1/common.js",
          path: "pub/v1/common.js",
          name: "common.js",
          phase: "first-open",
          initiator: "chunk.js \u9759\u6001 import",
          status: 200,
          fromCache: false,
          obtained: true,
          observedAt: at
        }
      ]
    }
  ];
}

// ../frontend/src/api/review-store.ts
var REVIEW_STORAGE_KEY = "perf-profile-desk:release-review:v1";
function memoryStorage() {
  const map = /* @__PURE__ */ new Map();
  return {
    getItem: (key) => map.has(key) ? map.get(key) : null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key)
  };
}
function createEmptyStore() {
  return {
    seedVersion: "",
    storeRevision: 0,
    releases: [],
    retrievals: [],
    checklist: [],
    applications: [],
    artifacts: {},
    cleanupLedger: [],
    observations: [],
    seq: { retrieval: 0, checklist: 0, application: 0, ledger: 0, snapshot: 0 }
  };
}
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
var ReviewStore = class {
  constructor(storage, key = REVIEW_STORAGE_KEY) {
    this.chain = Promise.resolve();
    this.storage = storage ?? defaultBrowserStorage();
    this.key = key;
    this.lastRaw = this.storage.getItem(this.key);
    this.state = this.parse(this.lastRaw);
  }
  parse(raw) {
    if (!raw) return createEmptyStore();
    try {
      const parsed = JSON.parse(raw);
      return { ...createEmptyStore(), ...parsed, seq: { ...createEmptyStore().seq, ...parsed.seq ?? {} } };
    } catch {
      return createEmptyStore();
    }
  }
  /** 其他标签页 / 办理上下文可能已写入；每个临界区开始前对齐到最新持久化状态。 */
  reloadIfExternalChange() {
    const raw = this.storage.getItem(this.key);
    if (raw !== this.lastRaw) {
      this.lastRaw = raw;
      this.state = this.parse(raw);
    }
  }
  snapshot() {
    return clone(this.state);
  }
  get raw() {
    return this.state;
  }
  /** 排队执行一次读-改-写；mutator 直接修改 draft 并返回结果。 */
  async mutate(mutator) {
    const run = this.chain.then(async () => {
      this.reloadIfExternalChange();
      const draft = clone(this.state);
      const result = await mutator(draft);
      draft.storeRevision += 1;
      this.state = draft;
      this.persist();
      return result;
    });
    this.chain = run.catch(() => void 0);
    return run;
  }
  /** 只读排队，保证看到的是已提交状态。 */
  async read(reader) {
    await this.chain;
    this.reloadIfExternalChange();
    return reader(this.state);
  }
  persist() {
    const raw = JSON.stringify(this.state);
    this.lastRaw = raw;
    try {
      this.storage.setItem(this.key, raw);
    } catch {
    }
  }
  replaceAll(next) {
    this.state = clone(next);
    this.persist();
  }
  reset() {
    const fresh = createEmptyStore();
    this.state = fresh;
    this.lastRaw = null;
    try {
      this.storage.removeItem(this.key);
    } catch {
    }
    return clone(fresh);
  }
};
function defaultBrowserStorage() {
  if (typeof window !== "undefined" && window.localStorage) {
    return {
      getItem: (key) => window.localStorage.getItem(key),
      setItem: (key, value) => window.localStorage.setItem(key, value),
      removeItem: (key) => window.localStorage.removeItem(key)
    };
  }
  return memoryStorage();
}
var ReviewConflictError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "ReviewConflictError";
  }
};
var ReviewGateError = class extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ReviewGateError";
    this.code = code;
  }
};
function nowIso(now) {
  if (!now) return (/* @__PURE__ */ new Date()).toISOString();
  return typeof now === "string" ? new Date(now).toISOString() : now.toISOString();
}
function padSeq(value, width = 4) {
  return String(value).padStart(width, "0");
}

// ../frontend/src/api/review-service.ts
var DEFAULT_APPLICANT = "zhangsan";
function createReviewApi(options = {}) {
  const store = new ReviewStore(options.storage);
  const clock = options.now ?? (() => /* @__PURE__ */ new Date());
  const defaultReader = options.reader ?? createFetchReader();
  function timestamp(value) {
    return nowIso(value ?? clock().toISOString());
  }
  function newId(prefix, seqKey, seq, date = clock()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${prefix}-${y}${m}${d}-${padSeq(seq)}`;
  }
  async function buildSeedShape() {
    const releases = buildScenarioReleases();
    const pages = buildScenarioPages();
    const { retrieval, contents } = await retrievePublishedDependencies({
      input: "src/pages/Product.ts",
      mode: "registry",
      releases,
      pages,
      captureContent: true,
      resultId: "RET-20251121-02",
      revision: 1,
      now: SCENARIO_SEED_AT,
      entryMeta: { moduleKey: "tree", rowId: 2, treeRegistrationId: "TREE-0002" }
    });
    const shape = store.snapshot();
    shape.seedVersion = "scenario-2025-11-21-v1";
    shape.releases = releases;
    shape.observations = pages;
    shape.seq = { retrieval: 2, checklist: 0, application: 0, ledger: 0, snapshot: 0 };
    const snapshotIds = {};
    for (const dep of retrieval.dependencies) {
      const content = contents[dep.depId];
      if (content !== void 0 && dep.sha256) {
        shape.seq.snapshot += 1;
        const snapshotId = `SNAP-${padSeq(shape.seq.snapshot, 4)}`;
        shape.artifacts[snapshotId] = {
          snapshotId,
          sha256: dep.sha256,
          content,
          scriptPath: dep.scriptPath,
          releaseId: dep.releaseId,
          name: dep.name,
          createdAt: timestamp(SCENARIO_SEED_AT),
          via: "seed"
        };
        snapshotIds[dep.depId] = snapshotId;
        dep.snapshotId = snapshotId;
      }
    }
    const record = { retrieval, snapshotIds };
    shape.retrievals = [record];
    const checklist = buildChecklistFromRecord(record, SCENARIO_SEED_AT);
    checklist.forEach((item, index) => {
      item.checklistId = `CHK-${padSeq(index + 1, 4)}`;
    });
    shape.checklist = checklist;
    shape.seq.checklist = checklist.length;
    const selectedIds = retrieval.dependencies.filter((dep) => dep.releaseId === OLD_RELEASE_ID && ["atlas.js", "common.js", "profile.js"].includes(dep.name)).map((dep) => dep.depId);
    const app = buildApplicationFromRecord({
      appId: "REV-20251121-02",
      title: "\u751F\u4EA7\u56FE\u518C\u65E7\u53D1\u5E03\u4F9D\u8D56\u590D\u67E5\uFF081.2.1\uFF09",
      applicant: DEFAULT_APPLICANT,
      createdAt: "2025-11-21T14:20:00+08:00",
      record,
      selectedDepIds: selectedIds,
      checklistByIdDep: new Map(checklist.map((item) => [item.depId, item])),
      snapshotIds,
      artifacts: shape.artifacts,
      revision: 1
    });
    shape.applications = [app];
    shape.seq.application = 2;
    for (const binding of app.bindings) {
      const item = checklist.find((c) => c.checklistId === binding.checklistId);
      if (item) {
        item.status = "\u5DF2\u63D0\u4EA4\u7533\u8BF7";
        item.applicationId = app.applicationId;
        item.selected = true;
        item.updatedAt = app.createdAt;
      }
    }
    return shape;
  }
  async function ensureSeeded() {
    const current = store.snapshot();
    if (current.seedVersion === "scenario-2025-11-21-v1" && current.applications.length > 0) return current;
    const seeded = await buildSeedShape();
    store.replaceAll(seeded);
    return store.snapshot();
  }
  async function resetScenario() {
    store.reset();
    const seeded = await buildSeedShape();
    store.replaceAll(seeded);
    return store.snapshot();
  }
  async function retrieve(input, params = {}) {
    const current = store.snapshot();
    const releases = params.releases ?? current.releases;
    const pages = params.pages ?? (params.attachPages ? current.observations : []);
    const sameEntryRevisions = current.retrievals.filter((r) => r.retrieval.entry.entryModule === input).length;
    const revision = params.revision ?? sameEntryRevisions + 1;
    const mode = params.mode ?? (releases.length ? "registry" : "live");
    const output = await retrievePublishedDependencies({
      input,
      mode,
      releases,
      pages,
      captureContent: params.captureContent ?? true,
      resultId: params.resultId ?? newId("RET", "retrieval", current.seq.retrieval + 1),
      revision,
      now: params.now ?? clock().toISOString(),
      entryMeta: params.entryMeta,
      baseUrl: params.baseUrl,
      reader: params.reader ?? defaultReader
    });
    const record = { retrieval: output.retrieval, snapshotIds: {} };
    await store.mutate((draft) => {
      draft.seq.retrieval += 1;
      for (const dep of output.retrieval.dependencies) {
        const content = output.contents[dep.depId];
        if (content !== void 0 && dep.sha256 && !record.snapshotIds[dep.depId]) {
          draft.seq.snapshot += 1;
          const snapshotId = `SNAP-${padSeq(draft.seq.snapshot, 4)}`;
          draft.artifacts[snapshotId] = {
            snapshotId,
            sha256: dep.sha256,
            content,
            scriptPath: dep.scriptPath,
            releaseId: dep.releaseId,
            name: dep.name,
            createdAt: timestamp(output.retrieval.queriedAt),
            via: "retrieval"
          };
          record.snapshotIds[dep.depId] = snapshotId;
          dep.snapshotId = snapshotId;
        }
      }
      draft.retrievals.push(record);
    });
    const checklistSummary = await syncChecklist(record.retrieval.resultId);
    return { retrieval: output.retrieval, record, checklistSummary };
  }
  async function syncChecklist(resultId) {
    return store.mutate((draft) => {
      const records = resultId ? draft.retrievals.filter((r) => r.retrieval.resultId === resultId) : draft.retrievals;
      let added = 0;
      let updated = 0;
      for (const record of records) {
        const items = buildChecklistFromRecord(record, record.retrieval.queriedAt);
        for (const item of items) {
          const existing = draft.checklist.find((c) => c.depId === item.depId);
          if (!existing) {
            draft.seq.checklist += 1;
            item.checklistId = `CHK-${padSeq(draft.seq.checklist, 4)}`;
            draft.checklist.push(item);
            added += 1;
          } else {
            existing.resultId = item.resultId;
            existing.resultRevision = item.resultRevision;
            existing.scriptName = item.scriptName;
            existing.scriptPath = item.scriptPath;
            existing.releaseId = item.releaseId;
            existing.releaseVersion = item.releaseVersion;
            existing.contentHash = item.contentHash;
            existing.loadPhase = item.loadPhase;
            existing.firstOpenShared = item.firstOpenShared;
            existing.updatedAt = item.updatedAt;
            updated += 1;
          }
        }
      }
      return { added, updated };
    });
  }
  async function submitApplication(req) {
    const applicant = req.applicant?.trim() || DEFAULT_APPLICANT;
    return store.mutate((draft) => {
      const record = draft.retrievals.find((r) => r.retrieval.resultId === req.resultId);
      if (!record) throw new ReviewGateError("RESULT_NOT_FOUND", `\u6CA1\u6709\u627E\u5230\u68C0\u7D22\u7ED3\u679C ${req.resultId}`);
      const selected = req.selectedDepIds.map((depId) => record.retrieval.dependencies.find((d) => d.depId === depId)).filter((d) => Boolean(d));
      if (!selected.length) throw new ReviewGateError("NO_SELECTION", "\u8BF7\u81F3\u5C11\u52FE\u9009\u4E00\u4E2A\u5DF2\u5B9A\u4F4D\u4F9D\u8D56\u518D\u63D0\u4EA4\u590D\u67E5");
      draft.seq.application += 1;
      const appId = `REV-${newId("REV", "application", draft.seq.application).slice(4)}`;
      const checklistByIdDep = new Map(draft.checklist.map((c) => [c.depId, c]));
      const app = buildApplicationFromRecord({
        appId,
        title: req.title?.trim() || `\u5DF2\u9009\u4F9D\u8D56\u590D\u67E5\uFF08\u57FA\u4E8E ${req.resultId}\uFF09`,
        applicant,
        createdAt: timestamp(req.now),
        record,
        selectedDepIds: selected.map((d) => d.depId),
        checklistByIdDep,
        snapshotIds: record.snapshotIds,
        artifacts: draft.artifacts,
        revision: 1
      });
      draft.applications.unshift(app);
      for (const binding of app.bindings) {
        const item = draft.checklist.find((c) => c.checklistId === binding.checklistId);
        if (item) {
          item.status = "\u5DF2\u63D0\u4EA4\u7533\u8BF7";
          item.applicationId = app.applicationId;
          item.selected = true;
          item.updatedAt = app.createdAt;
        }
      }
      return app;
    });
  }
  async function acceptApplication(appId, actor, opts = {}) {
    try {
      return await store.mutate(async (draft) => {
        const app = draft.applications.find((a) => a.applicationId === appId);
        if (!app) return { ok: false, code: "NOT_FOUND", message: `\u6CA1\u6709\u627E\u5230\u539F\u590D\u67E5\u7533\u8BF7 ${appId}` };
        if (opts.expectedRevision !== void 0 && app.revision !== opts.expectedRevision) {
          throw new ReviewConflictError(`\u590D\u67E5\u7533\u8BF7 ${appId} \u5DF2\u88AB\u5176\u4ED6\u529E\u7406\u66F4\u65B0\uFF08\u7248\u672C ${app.revision}\uFF0C\u671F\u671B ${opts.expectedRevision}\uFF09\uFF0C\u8BF7\u5237\u65B0\u540E\u518D\u9A8C\u6536`);
        }
        if (app.status === "\u9A8C\u6536\u901A\u8FC7") {
          return { ok: false, code: "ALREADY_ACCEPTED", message: `\u539F\u590D\u67E5 ${appId} \u5DF2\u9A8C\u6536\u901A\u8FC7\uFF0C\u4E0D\u80FD\u91CD\u590D\u653E\u884C`, application: app };
        }
        if (app.status === "\u5DF2\u64A4\u56DE") {
          return { ok: false, code: "WITHDRAWN", message: `\u539F\u590D\u67E5 ${appId} \u5DF2\u64A4\u56DE`, application: app };
        }
        const at = timestamp(opts.now);
        const pendingBindingIds = [];
        let validated = 0;
        for (const binding of app.bindings) {
          if (binding.reconfirmation) {
            const snap = draft.artifacts[binding.reconfirmation.snapshotId];
            if (snap) {
              const report = await verifyCapturedArtifact(snap.content, binding.reconfirmation.sha256);
              binding.validation = { at, actor, mode: "reconfirmed", sha256: report.sha256, checks: report.checks, ok: report.ok };
              binding.verdict = report.ok ? "pass-reconfirmed" : "reconfirm-required";
              if (report.ok) validated += 1;
              else pendingBindingIds.push(binding.bindingId);
            } else {
              binding.verdict = "reconfirm-required";
              pendingBindingIds.push(binding.bindingId);
            }
            continue;
          }
          if (binding.source.state === "captured" && binding.source.snapshotId) {
            const snap = draft.artifacts[binding.source.snapshotId];
            const hashOk = snap && snap.sha256 === binding.source.sha256 && (!binding.originalHash || snap.sha256 === binding.originalHash);
            if (snap && hashOk) {
              const report = await verifyCapturedArtifact(snap.content, binding.source.sha256);
              binding.validation = { at, actor, mode: "captured", sha256: report.sha256, checks: report.checks, ok: report.ok };
              binding.verdict = report.ok ? "pass-captured" : "reconfirm-required";
              if (report.ok) validated += 1;
              else pendingBindingIds.push(binding.bindingId);
              continue;
            }
          }
          binding.verdict = "reconfirm-required";
          pendingBindingIds.push(binding.bindingId);
        }
        app.revision += 1;
        if (pendingBindingIds.length === 0) {
          app.status = "\u9A8C\u6536\u901A\u8FC7";
          app.acceptedAt = at;
          app.acceptedBy = actor;
          app.events.push({
            at,
            actor,
            type: "accept",
            message: `\u6309\u4E0B\u9A8C\u6536\uFF1A${app.bindings.length} \u4E2A\u4F9D\u8D56\u5747\u6309\u539F\u7533\u8BF7\u7559\u5B58\u7684\u65E7\u8D44\u6E90\u53EF\u6838\u5BF9\u6765\u6E90\uFF08\u6216\u5DF2\u663E\u5F0F\u91CD\u65B0\u786E\u8BA4\u7684\u53D1\u5E03\uFF09\u7EE7\u7EED\u9A8C\u8BC1\u901A\u8FC7`,
            fromStatus: "\u9700\u91CD\u65B0\u786E\u8BA4",
            toStatus: "\u9A8C\u6536\u901A\u8FC7",
            revision: app.revision
          });
          for (const binding of app.bindings) {
            const item = draft.checklist.find((c) => c.checklistId === binding.checklistId);
            if (item && item.applicationId === app.applicationId) {
              item.status = "\u590D\u67E5\u901A\u8FC7";
              item.updatedAt = at;
            }
          }
          return { ok: true, application: app, validatedBindings: validated };
        }
        app.status = "\u9700\u91CD\u65B0\u786E\u8BA4";
        app.events.push({
          at,
          actor,
          type: "accept-need-reconfirm",
          message: `\u6309\u4E0B\u9A8C\u6536\uFF1A${pendingBindingIds.length} \u4E2A\u65E7\u4F9D\u8D56\u5728\u539F\u7533\u8BF7\u4E2D\u6CA1\u6709\u53EF\u6838\u5BF9\u7684\u65E7\u8D44\u6E90\u6765\u6E90\uFF0C\u4E0D\u80FD\u7531\u65B0\u7248\u540C\u540D\u811A\u672C\u66FF\u8FC7\uFF1B\u987B\u91CD\u65B0\u786E\u8BA4\u4E00\u6B21\u53EF\u8BFB\u53D1\u5E03\uFF08${pendingBindingIds.join("\u3001")}\uFF09`,
          fromStatus: "\u5F85\u9A8C\u6536",
          toStatus: "\u9700\u91CD\u65B0\u786E\u8BA4",
          revision: app.revision
        });
        for (const bindingId of pendingBindingIds) {
          const binding = app.bindings.find((b) => b.bindingId === bindingId);
          const item = draft.checklist.find((c) => c.checklistId === binding?.checklistId);
          if (item && item.applicationId === app.applicationId) {
            item.status = "\u9700\u91CD\u65B0\u786E\u8BA4";
            item.updatedAt = at;
          }
        }
        return {
          ok: false,
          code: "RECONFIRM_REQUIRED",
          message: "\u539F\u590D\u67E5\u6682\u4E0D\u80FD\u6309\u65E7\u8D44\u6E90\u901A\u8FC7\uFF1A\u5B58\u5728\u672A\u53D6\u5F97\u53EF\u6838\u5BF9\u6765\u6E90\u7684\u65E7\u4F9D\u8D56\uFF0C\u8BF7\u5BF9\u76F8\u5E94\u4F9D\u8D56\u6267\u884C\u300C\u91CD\u65B0\u786E\u8BA4\u53EF\u8BFB\u53D1\u5E03\u300D\u540E\u518D\u6B21\u6309\u4E0B\u9A8C\u6536",
          application: app,
          pendingBindingIds
        };
      });
    } catch (error) {
      if (error instanceof ReviewConflictError) {
        return { ok: false, code: "CONFLICT", message: error.message };
      }
      throw error;
    }
  }
  async function reconfirmBinding(req) {
    const reader = req.reader ?? defaultReader;
    return store.mutate(async (draft) => {
      const app = draft.applications.find((a) => a.applicationId === req.applicationId);
      if (!app) throw new ReviewGateError("NOT_FOUND", `\u6CA1\u6709\u627E\u5230\u539F\u590D\u67E5\u7533\u8BF7 ${req.applicationId}`);
      const binding = app.bindings.find((b) => b.bindingId === req.bindingId);
      if (!binding) throw new ReviewGateError("BINDING_NOT_FOUND", `\u7533\u8BF7 ${req.applicationId} \u4E2D\u6CA1\u6709\u4F9D\u8D56 ${req.bindingId}`);
      if (app.status === "\u9A8C\u6536\u901A\u8FC7") throw new ReviewGateError("ALREADY_ACCEPTED", "\u7533\u8BF7\u5DF2\u9A8C\u6536\u901A\u8FC7\uFF0C\u65E0\u9700\u91CD\u65B0\u786E\u8BA4");
      const target = pickReconfirmTarget(draft, binding, req.releaseId);
      if (target.script.cleaned) {
        throw new ReviewGateError(
          "SOURCE_CLEANED",
          `\u53D1\u5E03 ${target.release.version}\uFF08${target.release.releaseId}\uFF09\u4E2D\u7684\u540C\u540D\u5206\u7247 ${binding.name} \u5DF2\u88AB\u6E05\u7406\uFF0C\u4E0D\u80FD\u4F5C\u4E3A\u53EF\u8BFB\u53D1\u5E03\u91CD\u65B0\u786E\u8BA4`
        );
      }
      let content = target.script.content;
      let sha = target.script.sha256 ?? null;
      if (content === void 0) {
        const read = await reader.read(target.script.url);
        if (read.status >= 400) {
          throw new ReviewGateError("SOURCE_UNREADABLE", `\u91CD\u65B0\u786E\u8BA4\u7684\u53D1\u5E03\u8D44\u6E90\u4E0D\u53EF\u8BFB\uFF08HTTP ${read.status}\uFF09\uFF1A${target.script.url}`);
        }
        content = read.text;
      }
      const expectedSha = sha ?? await sha256Hex(content);
      const report = await verifyCapturedArtifact(content, expectedSha);
      sha = report.sha256;
      const at = timestamp(req.now);
      draft.seq.snapshot += 1;
      const snapshotId = `SNAP-${padSeq(draft.seq.snapshot, 4)}`;
      draft.artifacts[snapshotId] = {
        snapshotId,
        sha256: sha,
        content,
        scriptPath: target.script.path,
        releaseId: target.release.releaseId,
        name: binding.name,
        createdAt: at,
        via: "reconfirm"
      };
      binding.reconfirmation = {
        at,
        actor: req.actor,
        reason: req.reason?.trim() || "\u539F\u7533\u8BF7\u7F3A\u5C11\u6E05\u7406\u524D\u53D6\u5F97\u7684\u65E7\u8D44\u6E90\u53EF\u6838\u5BF9\u6765\u6E90\uFF0C\u529E\u7406\u4EBA\u663E\u5F0F\u91CD\u65B0\u786E\u8BA4\u53EF\u8BFB\u53D1\u5E03",
        fromReleaseId: binding.releaseId,
        fromVersion: binding.releaseVersion,
        fromHash: binding.originalHash,
        releaseId: target.release.releaseId,
        releaseVersion: target.release.version,
        scriptPath: target.script.path,
        sha256: sha,
        snapshotId
      };
      binding.verdict = report.ok ? "pass-reconfirmed" : "reconfirm-required";
      binding.validation = { at, actor: req.actor, mode: "reconfirmed", sha256: sha, checks: report.checks, ok: report.ok };
      if (app.status === "\u9700\u91CD\u65B0\u786E\u8BA4") app.status = "\u5F85\u9A8C\u6536";
      app.revision += 1;
      app.events.push({
        at,
        actor: req.actor,
        type: "reconfirm",
        message: `\u91CD\u65B0\u786E\u8BA4\u53EF\u8BFB\u53D1\u5E03\uFF1A${binding.name} \u7531\u65E7\u53D1\u5E03 ${binding.releaseVersion}\uFF08${binding.originalHash?.slice(0, 12) ?? "\u65E0\u6307\u7EB9"}\uFF09\u663E\u5F0F\u6539\u7ED1\u5230 ${target.release.version} / ${target.script.path}\uFF08${sha.slice(0, 12)}\uFF09\uFF1B\u65B0\u7248\u540C\u540D\u811A\u672C\u4E0D\u4F1A\u81EA\u52A8\u66FF\u65E7\u7533\u8BF7\u901A\u8FC7`,
        fromStatus: "\u9700\u91CD\u65B0\u786E\u8BA4",
        toStatus: "\u5F85\u9A8C\u6536",
        revision: app.revision
      });
      const item = draft.checklist.find((c) => c.checklistId === binding.checklistId);
      if (item && item.applicationId === app.applicationId) {
        item.status = "\u5DF2\u63D0\u4EA4\u7533\u8BF7";
        item.releaseId = target.release.releaseId;
        item.releaseVersion = target.release.version;
        item.contentHash = sha;
        item.scriptPath = target.script.path;
        item.updatedAt = at;
      }
      return { application: app, binding };
    });
  }
  function reconfirmCandidates(binding) {
    const state = store.snapshot();
    const candidates = [];
    for (const release of state.releases) {
      for (const script of release.scripts) {
        if (script.name !== binding.name) continue;
        candidates.push({
          releaseId: release.releaseId,
          version: release.version,
          scriptPath: script.path,
          url: script.url,
          cleaned: Boolean(script.cleaned || release.cleaned),
          hash: script.sha256 ?? null
        });
      }
    }
    return candidates;
  }
  async function cleanupRelease(req) {
    const actor = req.actor?.trim() || "unknown";
    return store.mutate((draft) => {
      const release = draft.releases.find((r) => r.releaseId === req.releaseId);
      if (!release) throw new ReviewGateError("RELEASE_NOT_FOUND", `\u6CA1\u6709\u627E\u5230\u53D1\u5E03 ${req.releaseId}`);
      const at = timestamp(req.now);
      const targets = req.paths?.length ? release.scripts.filter((s) => req.paths.includes(s.path) || req.paths.includes(s.url)) : release.scripts;
      if (!targets.length) throw new ReviewGateError("NO_SHARDS", `\u53D1\u5E03 ${req.releaseId} \u6CA1\u6709\u53EF\u6E05\u7406\u7684\u5206\u7247`);
      const identities = targets.map((script) => {
        script.cleaned = true;
        script.cleanedAt = at;
        script.cleanedBy = actor;
        return { path: script.path, name: script.name, sha256: script.sha256 ?? null };
      });
      release.cleaned = true;
      release.cleanedAt = at;
      release.cleanedBy = actor;
      release.cleanupNote = req.reason?.trim() || "\u65E7\u53D1\u5E03\u5206\u7247\u6E05\u7406";
      release.cleanedScriptPaths = Array.from(/* @__PURE__ */ new Set([...release.cleanedScriptPaths ?? [], ...targets.map((s) => s.path)]));
      draft.seq.ledger += 1;
      const ledger = {
        ledgerId: `LEDG-${padSeq(draft.seq.ledger, 4)}`,
        releaseId: release.releaseId,
        releaseVersion: release.version,
        actor,
        at,
        reason: release.cleanupNote,
        identities
      };
      draft.cleanupLedger.unshift(ledger);
      return ledger;
    });
  }
  async function ingestObservations(pages) {
    return store.mutate((draft) => {
      for (const page of pages) {
        const idx = draft.observations.findIndex((p) => p.pageId === page.pageId);
        if (idx >= 0) draft.observations[idx] = page;
        else draft.observations.push(page);
      }
      return draft.observations.length;
    });
  }
  async function acquireLock(appId, actor) {
    return store.mutate((draft) => {
      const app = draft.applications.find((a) => a.applicationId === appId);
      if (!app) throw new ReviewGateError("NOT_FOUND", `\u6CA1\u6709\u627E\u5230\u539F\u590D\u67E5\u7533\u8BF7 ${appId}`);
      if (app.lock && app.lock.actor !== actor) {
        throw new ReviewGateError("LOCKED", `\u590D\u67E5 ${appId} \u6B63\u7531\u300C${app.lock.actor}\u300D\u529E\u7406\uFF0C\u4E24\u4E2A\u529E\u7406\u4E0D\u80FD\u5E76\u53D1\u6539\u5199\u540C\u4E00\u4EFD\u539F\u7533\u8BF7`);
      }
      const lock = { actor, token: `lock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, startedAt: timestamp() };
      app.lock = lock;
      app.revision += 1;
      app.events.push({ at: lock.startedAt, actor, type: "lock", message: `${actor} \u5F00\u59CB\u529E\u7406\u8BE5\u590D\u67E5`, revision: app.revision });
      return lock;
    });
  }
  async function releaseLock(appId, token) {
    await store.mutate((draft) => {
      const app = draft.applications.find((a) => a.applicationId === appId);
      if (app?.lock && (!token || app.lock.token === token)) app.lock = null;
    });
  }
  function snapshot() {
    return store.snapshot();
  }
  return {
    store,
    ensureSeeded,
    resetScenario,
    retrieve,
    syncChecklist,
    submitApplication,
    acceptApplication,
    reconfirmBinding,
    reconfirmCandidates,
    cleanupRelease,
    ingestObservations,
    acquireLock,
    releaseLock,
    snapshot,
    // 场景常量便于 UI / 测试使用
    scenarioIds: { OLD_RELEASE_ID, NEW_RELEASE_ID, SEED_APPLICATION_ID: "REV-20251121-02", SEED_RESULT_ID: "RET-20251121-02" }
  };
}
var reviewApi = createReviewApi();
function buildChecklistFromRecord(record, at) {
  return record.retrieval.dependencies.map((dep, index) => ({
    checklistId: `CHK-TMP-${record.retrieval.resultId}-${index}`,
    depId: dep.depId,
    resultId: record.retrieval.resultId,
    resultRevision: record.retrieval.revision,
    scriptName: dep.name,
    scriptPath: dep.scriptPath,
    releaseId: dep.releaseId,
    releaseVersion: dep.releaseVersion,
    contentHash: dep.sha256,
    loadPhase: dep.loadPhase,
    firstOpenShared: dep.firstOpenShared,
    selected: false,
    status: "\u5F85\u590D\u67E5",
    createdAt: at,
    updatedAt: at
  }));
}
function buildApplicationFromRecord(args) {
  const { appId, title, applicant, createdAt, record, selectedDepIds, checklistByIdDep, snapshotIds, artifacts, revision } = args;
  const bindings = selectedDepIds.map((depId, index) => {
    const dep = record.retrieval.dependencies.find((d) => d.depId === depId);
    const checklist = checklistByIdDep.get(depId);
    const snapshotId = record.snapshotIds[depId] ?? snapshotIds[depId];
    const artifact = snapshotId ? artifacts[snapshotId] : void 0;
    const captured = Boolean(dep.obtained && dep.sha256 && artifact);
    return {
      bindingId: `${appId}-B${String(index + 1).padStart(2, "0")}`,
      checklistId: checklist?.checklistId ?? `CHK-TMP-${record.retrieval.resultId}-${depId}`,
      depId,
      name: dep.name,
      scriptPath: dep.scriptPath,
      releaseId: dep.releaseId,
      releaseVersion: dep.releaseVersion,
      originalHash: dep.sha256,
      source: captured ? {
        state: "captured",
        sha256: dep.sha256 ?? artifact?.sha256,
        snapshotId,
        obtainedAt: dep.capturedAt ?? createdAt,
        via: "retrieval"
      } : { state: "not-obtained" },
      verdict: "pending"
    };
  });
  const releaseIds = Array.from(new Set(bindings.map((b) => b.releaseId)));
  return {
    applicationId: appId,
    title,
    applicant,
    createdAt,
    status: "\u5F85\u9A8C\u6536",
    sourceResultId: record.retrieval.resultId,
    sourceResultRevision: record.retrieval.revision,
    sourceEntryModule: record.retrieval.entry.entryModule,
    treeRowId: record.retrieval.entry.rowId,
    bindings,
    releaseIds,
    revision,
    events: [
      {
        at: createdAt,
        actor: applicant,
        type: "submit",
        message: `\u5DE5\u7A0B\u5E08\u57FA\u4E8E\u68C0\u7D22\u7ED3\u679C ${record.retrieval.resultId}\uFF08\u7B2C ${record.retrieval.revision} \u7248\uFF09\u52FE\u9009 ${bindings.length} \u4E2A\u5DF2\u9009\u4F9D\u8D56\u63D0\u4EA4\u590D\u67E5`,
        toStatus: "\u5F85\u9A8C\u6536",
        revision
      }
    ],
    lock: null
  };
}
function pickReconfirmTarget(draft, binding, preferredReleaseId) {
  const sameName = (script) => script.name === binding.name;
  if (preferredReleaseId) {
    const release = draft.releases.find((r) => r.releaseId === preferredReleaseId);
    if (!release) throw new ReviewGateError("RELEASE_NOT_FOUND", `\u6CA1\u6709\u627E\u5230\u53D1\u5E03 ${preferredReleaseId}`);
    const script = release.scripts.find(sameName) ?? release.scripts.find((s) => s.path === binding.scriptPath);
    if (!script) throw new ReviewGateError("SCRIPT_NOT_FOUND", `\u53D1\u5E03 ${release.version} \u4E2D\u6CA1\u6709\u540C\u540D\u811A\u672C ${binding.name}`);
    return { release, script };
  }
  const original = draft.releases.find((r) => r.releaseId === binding.releaseId);
  const originalScript = original?.scripts.find((s) => s.path === binding.scriptPath);
  if (original && originalScript && !originalScript.cleaned && !original.cleaned) {
    return { release: original, script: originalScript };
  }
  const candidates = draft.releases.flatMap((r) => r.scripts.filter(sameName).map((s) => ({ r, s })));
  const readable = candidates.filter(({ r, s }) => !s.cleaned && !r.cleaned);
  const hint = candidates.map(({ r, s }) => `${r.releaseId}@${r.version} ${s.path}${s.cleaned || r.cleaned ? "\uFF08\u5DF2\u6E05\u7406\uFF09" : "\uFF08\u53EF\u8BFB\uFF09"}`).join("\uFF1B");
  throw new ReviewGateError(
    "RECONFIRM_CHOICE_REQUIRED",
    `\u539F\u53D1\u5E03 ${binding.releaseVersion} \u7684\u65E7\u5206\u7247 ${binding.name} \u5DF2\u6E05\u7406\u6216\u4E0D\u53EF\u8BFB\uFF0C\u4E0D\u80FD\u81EA\u52A8\u6539\u7528\u73B0\u6709\u540C\u540D\u811A\u672C\uFF1B\u8BF7\u663E\u5F0F\u9009\u62E9\u4E00\u4E2A\u4ECD\u53EF\u8BFB\u7684\u53D1\u5E03\u91CD\u65B0\u786E\u8BA4\u3002\u5019\u9009\uFF1A${hint || "\u65E0"}`
  );
}

// run-tests.ts
var FIXED_NOW = () => /* @__PURE__ */ new Date("2026-12-09T08:00:00.000Z");
var FRONTEND_ROOT = "/workspace/frontend";
function fsReader(root) {
  return {
    async read(url) {
      const u = new URL(url, "http://127.0.0.1:5173/");
      const file = path.join(root, decodeURIComponent(u.pathname).replace(/^\//, ""));
      try {
        const text = await fs.readFile(file, "utf8");
        return { text, status: 200, url };
      } catch {
        return { text: "", status: 404, url };
      }
    }
  };
}
test("\u5206\u7C7B\u89C4\u5219\uFF1A\u4E24\u9875\u7981\u7F13\u5B58\u89C2\u6D4B\u4E2D\u53EA\u6709 common.js \u662F\u9996\u5F00\u5171\u540C\u4F7F\u7528\uFF0Cprofile.js \u662F\u70B9\u51FB\u540E\u8BF7\u6C42", async () => {
  const releases = buildScenarioReleases();
  const pages = buildScenarioPages();
  const out = await retrievePublishedDependencies({
    input: "src/pages/Product.ts",
    mode: "registry",
    releases,
    pages,
    now: "2025-11-21T14:05:00+08:00"
  });
  const r = out.retrieval;
  const profileV1 = r.dependencies.find((d) => d.scriptPath === "pub/v1/profile.js");
  assert.ok(profileV1, "\u5E94\u5B9A\u4F4D\u5230\u65E7\u7248 profile.js");
  assert.equal(profileV1.loadPhase, "on-click");
  assert.equal(profileV1.importKind, "dynamic");
  assert.equal(profileV1.firstOpenShared, false);
  const common = r.dependencies.find((d) => d.scriptPath === "pub/v1/common.js");
  assert.equal(common.loadPhase, "first-open");
  assert.equal(common.firstOpenShared, true);
  assert.deepEqual(common.sharedPages.sort(), ["chunk-shards", "production-atlas"]);
  assert.equal(r.sharedFirstOpen.length, 1);
  assert.equal(r.sharedFirstOpen[0].name, "common.js");
  assert.ok(r.clickOnly.includes("profile.js"));
  const h1 = await sha256Hex(V1_PROFILE_JS);
  const h2 = await sha256Hex(V2_PROFILE_JS);
  assert.notEqual(h1, h2, "\u4E24\u7248\u540C\u540D profile.js \u5185\u5BB9\u6307\u7EB9\u5FC5\u987B\u4E0D\u540C");
  assert.equal(profileV1.sha256, h1);
});
test("\u79CD\u5B50\u539F\u590D\u67E5\uFF1A\u65E7\u4F9D\u8D56\u5DF2\u53D6\u5F97\u53EF\u6838\u5BF9\u5FEB\u7167\u65F6\uFF0C\u91CD\u5F00\u6309\u4E0B\u9A8C\u6536\u53EF\u6309\u65E7\u8D44\u6E90\u901A\u8FC7", async () => {
  const api = createReviewApi({ storage: memoryStorage(), now: FIXED_NOW });
  const seed = await api.ensureSeeded();
  const app = seed.applications[0];
  assert.equal(app.applicationId, "REV-20251121-02");
  assert.equal(app.sourceResultId, "RET-20251121-02");
  assert.equal(app.status, "\u5F85\u9A8C\u6536");
  assert.equal(app.bindings.length, 3);
  assert.equal(seed.checklist.length, 4, "\u56FE\u518C\u5165\u53E33\u4E2A\u4F9D\u8D56 + \u89C2\u6D4B\u4E2D\u7684 chunk.js");
  for (const binding of app.bindings) {
    assert.equal(binding.source.state, "captured");
    assert.ok(binding.source.snapshotId);
    const artifact = seed.artifacts[binding.source.snapshotId];
    assert.ok(artifact, "\u65E7\u8D44\u6E90\u5FEB\u7167\u5FC5\u987B\u5B58\u5728");
    assert.equal(artifact.sha256, binding.source.sha256);
  }
  const result = await api.acceptApplication("REV-20251121-02", "zhangsan");
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.application.status, "\u9A8C\u6536\u901A\u8FC7");
  const after = api.snapshot();
  const accepted = after.applications.find((a) => a.applicationId === "REV-20251121-02");
  assert.equal(accepted.status, "\u9A8C\u6536\u901A\u8FC7");
  assert.ok(accepted.bindings.every((b) => b.verdict === "pass-captured"));
  assert.ok(accepted.bindings.every((b) => !b.reconfirmation));
  const linked = after.checklist.filter((c) => c.applicationId === "REV-20251121-02");
  assert.equal(linked.length, 3);
  assert.ok(linked.every((c) => c.status === "\u590D\u67E5\u901A\u8FC7"));
  const chunkOnly = after.checklist.find((c) => c.scriptPath === "pub/v1/chunk.js");
  assert.equal(chunkOnly.status, "\u5F85\u590D\u67E5");
  const again = await api.acceptApplication("REV-20251121-02", "zhangsan");
  assert.equal(again.ok, false);
  assert.equal(again.code, "ALREADY_ACCEPTED");
});
test("\u6E05\u7406\u53D1\u751F\u5728\u91CD\u5F00\u9A8C\u6536\u4E4B\u524D\uFF1A\u6709\u5FEB\u7167\u7684\u539F\u7533\u8BF7\u4ECD\u6309\u65E7\u8D44\u6E90\u901A\u8FC7\uFF0C\u7ED1\u5B9A\u4E0D\u88AB\u6362\u6210\u73B0\u6709\u540C\u540D\u811A\u672C", async () => {
  const api = createReviewApi({ storage: memoryStorage(), now: FIXED_NOW });
  await api.ensureSeeded();
  await api.cleanupRelease({ releaseId: OLD_RELEASE_ID, actor: "lisi", reason: "\u65E7\u7248\u4E0B\u7EBF\uFF0C\u6E05\u7406\u65E7\u5206\u7247" });
  const before = api.snapshot().applications[0];
  const profileBefore = before.bindings.find((b) => b.name === "profile.js");
  assert.equal(profileBefore.releaseId, OLD_RELEASE_ID);
  assert.equal(profileBefore.originalHash, await sha256Hex(V1_PROFILE_JS));
  const result = await api.acceptApplication("REV-20251121-02", "zhangsan");
  assert.equal(result.ok, true);
  const after = api.snapshot();
  const app = after.applications.find((a) => a.applicationId === "REV-20251121-02");
  const profileBinding = app.bindings.find((b) => b.name === "profile.js");
  assert.equal(profileBinding.releaseId, OLD_RELEASE_ID, "\u7ED1\u5B9A\u8EAB\u4EFD\u4E0D\u5F97\u6539\u5199\u4E3A\u65B0\u53D1\u5E03");
  assert.equal(profileBinding.scriptPath, "pub/v1/profile.js");
  assert.equal(profileBinding.verdict, "pass-captured");
  assert.equal(profileBinding.reconfirmation, void 0);
  assert.equal(after.cleanupLedger.length, 1);
  assert.ok(after.artifacts[profileBinding.source.snapshotId], "\u6E05\u7406\u4E0D\u5F97\u5220\u9664\u7533\u8BF7\u5F15\u7528\u7684\u4E0D\u53EF\u53D8\u5FEB\u7167");
  const v2 = after.releases.find((r) => r.releaseId === NEW_RELEASE_ID);
  const v2Profile = v2.scripts.find((s) => s.path === "pub/v2/profile.js");
  assert.equal(v2.cleaned, false);
  assert.equal(await sha256Hex(v2Profile.content), await sha256Hex(V2_PROFILE_JS));
});
test("\u6E05\u7406\u524D\u672A\u5B9E\u9645\u53D6\u5F97\u65E7\u6765\u6E90\uFF1A\u9A8C\u6536\u4E0D\u653E\u884C\uFF1B\u987B\u663E\u5F0F\u91CD\u786E\u8BA4\u53EF\u8BFB\u53D1\u5E03\uFF0C\u65B0\u7248\u540C\u540D\u811A\u672C\u4E0D\u80FD\u66FF\u65E7\u7533\u8BF7\u901A\u8FC7", async () => {
  const api = createReviewApi({ storage: memoryStorage(), now: FIXED_NOW });
  await api.ensureSeeded();
  const retrieval = await api.retrieve("src/pages/Product.ts", {
    mode: "registry",
    captureContent: false,
    attachPages: true
  });
  const profileDep = retrieval.retrieval.dependencies.find((d) => d.scriptPath === "pub/v1/profile.js");
  assert.equal(profileDep.obtained, false);
  assert.equal(profileDep.sha256, null);
  const submitted = await api.submitApplication({
    resultId: retrieval.record.retrieval.resultId,
    selectedDepIds: [profileDep.depId],
    applicant: "wangwu"
  });
  const appId = submitted.applicationId;
  const bindingId = submitted.bindings[0].bindingId;
  assert.equal(submitted.bindings[0].source.state, "not-obtained");
  const firstAccept = await api.acceptApplication(appId, "wangwu");
  assert.equal(firstAccept.ok, false);
  assert.equal(firstAccept.code, "RECONFIRM_REQUIRED");
  assert.deepEqual(firstAccept.pendingBindingIds, [bindingId]);
  await api.cleanupRelease({ releaseId: OLD_RELEASE_ID, actor: "lisi" });
  await assert.rejects(
    () => api.reconfirmBinding({ applicationId: appId, bindingId, actor: "wangwu" }),
    (error) => error instanceof ReviewGateError && error.code === "RECONFIRM_CHOICE_REQUIRED"
  );
  const secondAccept = await api.acceptApplication(appId, "wangwu");
  assert.equal(secondAccept.ok, false);
  assert.equal(secondAccept.code, "RECONFIRM_REQUIRED");
  const reconfirm = await api.reconfirmBinding({
    applicationId: appId,
    bindingId,
    actor: "wangwu",
    releaseId: NEW_RELEASE_ID
  });
  assert.equal(reconfirm.binding.reconfirmation.fromReleaseId, OLD_RELEASE_ID);
  assert.equal(reconfirm.binding.reconfirmation.releaseId, NEW_RELEASE_ID);
  assert.equal(reconfirm.binding.reconfirmation.sha256, await sha256Hex(V2_PROFILE_JS));
  const afterReconfirm = api.snapshot().applications.find((a) => a.applicationId === appId);
  const binding = afterReconfirm.bindings[0];
  assert.equal(binding.releaseId, OLD_RELEASE_ID, "\u539F\u7533\u8BF7\u7ED1\u5B9A\u8EAB\u4EFD\u4FDD\u6301\u65E7\u53D1\u5E03");
  assert.equal(binding.scriptPath, "pub/v1/profile.js");
  assert.equal(afterReconfirm.status, "\u5F85\u9A8C\u6536");
  const finalAccept = await api.acceptApplication(appId, "wangwu");
  assert.equal(finalAccept.ok, true);
  const finalApp = api.snapshot().applications.find((a) => a.applicationId === appId);
  assert.equal(finalApp.status, "\u9A8C\u6536\u901A\u8FC7");
  assert.equal(finalApp.bindings[0].verdict, "pass-reconfirmed");
  const checklistItem = api.snapshot().checklist.find((c) => c.applicationId === appId);
  assert.equal(checklistItem.status, "\u590D\u67E5\u901A\u8FC7");
});
test("\u5E76\u53D1\u529E\u7406\uFF1A\u6E05\u7406\u4E0E\u4E24\u4EFD\u9A8C\u6536\u5E76\u53D1\uFF0C\u961F\u5217+CAS \u4FDD\u8BC1\u65E7\u5206\u7247\u8EAB\u4EFD\u4E0D\u88AB\u6362\u6210\u540C\u540D\u811A\u672C\uFF0C\u9501\u4E92\u65A5", async () => {
  const api = createReviewApi({ storage: memoryStorage(), now: FIXED_NOW });
  await api.ensureSeeded();
  const secondRetrieval = await api.retrieve("src/pages/Product.ts", {
    mode: "registry",
    captureContent: true,
    attachPages: true
  });
  assert.equal(secondRetrieval.retrieval.revision, 2);
  const profileDep = secondRetrieval.retrieval.dependencies.find((d) => d.scriptPath === "pub/v1/profile.js");
  const appB = await api.submitApplication({
    resultId: secondRetrieval.record.retrieval.resultId,
    selectedDepIds: [profileDep.depId],
    applicant: "zhao"
  });
  const [cleanupResult, acceptA, acceptB] = await Promise.all([
    api.cleanupRelease({ releaseId: OLD_RELEASE_ID, actor: "li" }),
    api.acceptApplication("REV-20251121-02", "wang"),
    api.acceptApplication(appB.applicationId, "zhao")
  ]);
  assert.equal(cleanupResult.releaseId, OLD_RELEASE_ID);
  assert.equal(acceptA.ok, true);
  assert.equal(acceptB.ok, true);
  const state = api.snapshot();
  assert.equal(state.cleanupLedger.length, 1);
  for (const appId of ["REV-20251121-02", appB.applicationId]) {
    const app = state.applications.find((a) => a.applicationId === appId);
    assert.equal(app.status, "\u9A8C\u6536\u901A\u8FC7");
    for (const binding of app.bindings) {
      assert.equal(binding.releaseId, OLD_RELEASE_ID);
      assert.equal(binding.scriptPath.startsWith("pub/v1/"), true);
      assert.equal(binding.reconfirmation, void 0);
      assert.equal(binding.verdict, "pass-captured");
    }
  }
  await api.acquireLock("REV-20251121-02", "wang");
  await assert.rejects(
    () => api.acquireLock("REV-20251121-02", "li"),
    (error) => error instanceof ReviewGateError && error.code === "LOCKED"
  );
  await api.releaseLock("REV-20251121-02", "");
  const conflict = await api.acceptApplication(appB.applicationId, "zhao", { expectedRevision: 1 });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, "CONFLICT");
});
test("\u6301\u4E45\u5316\u91CD\u8F7D\uFF1A\u5199\u5165\u5B58\u50A8\u540E\u65B0\u5B9E\u4F8B\u80FD\u8BFB\u5230\u5DF2\u9A8C\u6536\u7684\u539F\u7533\u8BF7", async () => {
  const mem = memoryStorage();
  const api1 = createReviewApi({ storage: mem, now: FIXED_NOW });
  await api1.ensureSeeded();
  await api1.acceptApplication("REV-20251121-02", "zhangsan");
  const api2 = createReviewApi({ storage: mem, now: FIXED_NOW });
  const state = await api2.ensureSeeded();
  const app = state.applications.find((a) => a.applicationId === "REV-20251121-02");
  assert.equal(app.status, "\u9A8C\u6536\u901A\u8FC7");
  assert.equal(state.cleanupLedger.length, 0);
});
test("\u5B9E\u65F6 HTTP \u98CE\u683C\u68C0\u7D22\u8BFB\u53D6\u771F\u5B9E public \u53D1\u5E03\u6587\u4EF6\uFF1Av2 \u56FE\u518C\u56FE\u5206\u7C7B\u6B63\u786E\u4E14\u6307\u7EB9\u4E00\u81F4", async () => {
  const reader = fsReader(path.join(FRONTEND_ROOT, "public"));
  const out = await retrievePublishedDependencies({
    input: "/pub/v2/atlas.js",
    mode: "live",
    reader,
    captureContent: true,
    now: "2026-12-09T00:00:00Z"
  });
  const deps = out.retrieval.dependencies;
  assert.ok(deps.some((d) => d.scriptPath === "pub/v2/atlas.js" && d.loadPhase === "first-open"));
  assert.ok(deps.some((d) => d.scriptPath === "pub/v2/common.js" && d.importKind === "static"));
  const profile = deps.find((d) => d.scriptPath === "pub/v2/profile.js");
  assert.equal(profile.loadPhase, "on-click");
  assert.equal(profile.importKind, "dynamic");
  assert.equal(profile.sha256, await sha256Hex(V2_PROFILE_JS));
});
test("\u771F\u5B9E\u64AD\u79CD\u9875 desk.js\uFF1A\u9996\u5F00\u5165\u53E3 + \u70B9\u51FB\u52A8\u6001 profile.js \u7684\u5206\u7C7B\u4E0E\u6839 profile.js \u6307\u7EB9\u4E00\u81F4", async () => {
  const reader = fsReader(FRONTEND_ROOT);
  const out = await retrievePublishedDependencies({
    input: "desk.js",
    mode: "live",
    reader,
    captureContent: true,
    now: "2026-12-09T00:00:00Z"
  });
  const profile = out.retrieval.dependencies.find((d) => d.name === "profile.js");
  assert.equal(profile.loadPhase, "on-click");
  assert.equal(profile.importKind, "dynamic");
  const rootProfile = await fs.readFile(path.join(FRONTEND_ROOT, "profile.js"), "utf8");
  assert.equal(profile.sha256, await sha256Hex(rootProfile));
});
