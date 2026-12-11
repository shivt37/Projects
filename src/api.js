import { getConfig, hasTraversal, saveConfig } from "./store.js";

const ICONIFY = "https://api.iconify.design";
const FALLBACK_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#06b6d4" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="M7 12h10M12 7v10"/></svg>';

function json(payload, status = 200, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store",
      ...headers,
    },
  });
}

export function sanitizeSvg(svg) {
  return String(svg || "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript:/gi, "")
    .trim();
}

function normalizeSvgSize(svg) {
  return svg.replace(/^<svg([^>]*)>/, (_match, attrs) => {
    const cleaned = attrs.replace(/\s(?:width|height)="[^"]*"/g, "");
    return `<svg${cleaned} width="24" height="24">`;
  });
}

async function pickRandomIcon() {
  try {
    const collectionsResponse = await fetch(`${ICONIFY}/collections`, { signal: AbortSignal.timeout(4000) });
    const collections = await collectionsResponse.json();
    const prefixes = Object.entries(collections)
      .filter(([, value]) => value && value.palette === false && value.total >= 20 && value.total <= 1500)
      .map(([prefix]) => prefix);
    if (!prefixes.length) throw new Error("no suitable icon sets");

    const prefix = prefixes[Math.floor(Math.random() * prefixes.length)];
    const collectionResponse = await fetch(`${ICONIFY}/collection?prefix=${encodeURIComponent(prefix)}`, { signal: AbortSignal.timeout(4000) });
    const collection = await collectionResponse.json();
    const hidden = new Set(collection.hidden || []);
    const aliases = new Set(Object.keys(collection.aliases || {}));
    const names = [...(collection.uncategorized || []), ...Object.values(collection.categories || {}).flat()]
      .filter((name) => !hidden.has(name) && !aliases.has(name));
    if (!names.length) throw new Error("no icons in set");

    const name = names[Math.floor(Math.random() * names.length)];
    const id = `${prefix}:${name}`;
    const svgUrl = `${ICONIFY}/${prefix}/${name}.svg?color=%2306b6d4`;
    const svgResponse = await fetch(svgUrl, { signal: AbortSignal.timeout(4000) });
    if (!svgResponse.ok) throw new Error(`iconify ${svgResponse.status}`);
    const svgText = normalizeSvgSize(sanitizeSvg(await svgResponse.text()));
    if (!svgText.startsWith("<svg")) throw new Error("invalid svg");
    return {
      mode: "inline",
      id,
      svgUrl,
      svgText,
      license: collections[prefix]?.license?.spdx || "",
    };
  } catch {
    return { mode: "inline", id: "fallback:plus", svgUrl: null, svgText: FALLBACK_SVG, license: "" };
  }
}

function errorPayload(e) {
  if (e && e.code === "CONFIG_CORRUPT") return { error: "Stored config is corrupt — restore from backup; dashboard data was NOT overwritten.", code: "CONFIG_CORRUPT" };
  if (e && e.code === "STORAGE_MISSING") return { error: "Storage is not configured (GATEWAY binding missing). See wrangler.toml.", code: "STORAGE_MISSING" };
  if (e && e.code === "CONFIG_CONFLICT") return { error: e.message || "Config conflict", code: "CONFIG_CONFLICT" };
  if (e && e.code === "CONFIG_TOO_LARGE") return { error: e.message || "Config too large", code: "CONFIG_TOO_LARGE" };
  if (e && e.code === "CONFIG_INVALID") return { error: e.message || "Invalid config", code: "CONFIG_INVALID" };
  return { error: "Internal error", code: "INTERNAL" };
}

export async function handleApi(request, env, url) {
  const { pathname } = url;

  if (pathname === "/api/state" && request.method === "GET") {
    try {
      return json(await getConfig(env));
    } catch (e) {
      return json(errorPayload(e), e?.status || 500);
    }
  }

  if (pathname === "/api/config" && request.method === "POST") {
    if (!(request.headers.get("content-type") || "").includes("application/json")) {
      return json({ error: "Expected application/json" }, 415);
    }
    if (Number(request.headers.get("content-length") || 0) > 20 * 1024 * 1024) {
      return json({ error: "Request too large" }, 413);
    }
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
    if (body && Array.isArray(body.projects)) {
      for (const p of body.projects) {
        if (p && typeof p === "object" && p.entry && hasTraversal(String(p.entry).replace(/^\/+/, ""))) {
          return json({ error: "Entry path contains traversal sequences" }, 400);
        }
      }
    }
    let config;
    try {
      config = await saveConfig(env, body);
    } catch (e) {
      return json(errorPayload(e), e?.status || 500);
    }
    return json({ ok: true, config });
  }

  if (pathname === "/api/random-icon" && request.method === "POST") {
    return json(await pickRandomIcon());
  }

  if (pathname === "/api/state") return json({ error: "Method not allowed" }, 405, { Allow: "GET" });
  if (pathname === "/api/config") return json({ error: "Method not allowed" }, 405, { Allow: "POST" });
  if (pathname === "/api/random-icon") return json({ error: "Method not allowed" }, 405, { Allow: "POST" });

  return json({ error: "Not found" }, 404);
}
