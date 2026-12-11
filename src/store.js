const CONFIG_KEY = "config";

const DEFAULT_CONFIG = {
  v: 1,
  groups: [
    { id: "g1", name: "Projects", order: 1 },
  ],
  projects: [
    {
      id: "p1", groupId: "g1", name: "SVG Composer", slug: "svg-composer",
      icon: { mode: "iconify", id: "mdi:pencil", svgUrl: "https://api.iconify.design/mdi/pencil.svg?color=%2306b6d4", license: "Apache-2.0" },
      kind: "repo", assetPath: "projects/svg-composer/", entry: "index.html", public: false, url: null,
    },
    {
      id: "p2", groupId: "g1", name: "Boxy SVG Editor", slug: "boxy-svg-editor",
      icon: { mode: "iconify", id: "mdi:vector-square", svgUrl: "https://api.iconify.design/mdi/vector-square.svg?color=%2306b6d4", license: "Apache-2.0" },
      kind: "repo", assetPath: "projects/boxy-svg-editor.html", entry: null, public: false, url: null,
    },
    {
      id: "p3", groupId: "g1", name: "Nuvio Badge Patterns", slug: "nuvio-badge-patterns",
      icon: { mode: "iconify", id: "mdi:view-grid", svgUrl: "https://api.iconify.design/mdi/view-grid.svg?color=%2306b6d4", license: "Apache-2.0" },
      kind: "repo", assetPath: "projects/nuvio-badge-patterns.html", entry: null, public: false, url: null,
    },
    {
      id: "p4", groupId: "g1", name: "Nuvio Badge Studio", slug: "nuvio-badge-studio",
      icon: { mode: "iconify", id: "mdi:star", svgUrl: "https://api.iconify.design/mdi/star.svg?color=%2306b6d4", license: "Apache-2.0" },
      kind: "repo", assetPath: "projects/nuvio-badge-studio.html", entry: null, public: false, url: null,
    },
  ],
};

const SLUG_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;

function normalizeIcon(icon) {
  if (!icon || typeof icon !== "object") {
    return { mode: "iconify", id: "mdi:pencil", svgUrl: "https://api.iconify.design/mdi/pencil.svg", license: "Apache-2.0" };
  }
  const mode = ["upload", "url", "inline", "iconify"].includes(icon.mode) ? icon.mode : "iconify";
  const out = { mode };
  if (mode === "inline" || mode === "upload") out.svg = String(icon.svg || icon.svgText || "").slice(0, 200000);
  if (mode === "url") out.url = String(icon.url || "").slice(0, 2000);
  if (mode === "iconify") {
    out.id = String(icon.id || "mdi:pencil").slice(0, 200);
    out.svgUrl = String(icon.svgUrl || `https://api.iconify.design/${out.id.replace(":", "/")}.svg`).slice(0, 2000);
    out.license = String(icon.license || "").slice(0, 100);
  }
  return out;
}

export function hasTraversal(p) {
  let decoded = String(p || "");
  try { decoded = decodeURIComponent(decoded); } catch { /* keep raw value */ }
  return /(^|\/)\.\.(\/|$)/.test(decoded) || decoded.includes("\\");
}

function safeHttpUrl(value) {
  const s = String(value || "").slice(0, 2000);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? s : null;
  } catch {
    return null;
  }
}

function configError(message, code, status) {
  return Object.assign(new Error(message), { code, status });
}

function uniqueId(raw, fallback, seen) {
  let id = String(raw || fallback).slice(0, 64);
  if (!seen.has(id)) { seen.add(id); return id; }
  const base = id.slice(0, 60);
  let n = 2;
  do { id = `${base}-${n++}`; } while (seen.has(id));
  seen.add(id);
  return id;
}

export function normalizeConfig(input) {
  const source = input && typeof input === "object" ? input : {};
  const groups = Array.isArray(source.groups) ? source.groups.filter((g) => g && typeof g === "object").slice(0, 100) : [];
  const projects = Array.isArray(source.projects) ? source.projects.filter((p) => p && typeof p === "object").slice(0, 500) : [];
  const seenGroupIds = new Set();
  const cleanGroups = groups.map((group, index) => ({
    id: uniqueId(group.id, `g${index + 1}`, seenGroupIds),
    name: String(group.name || `Group ${index + 1}`).slice(0, 80),
    order: Number.isFinite(Number(group.order)) ? Number(group.order) : index + 1,
  }));
  const groupIds = new Set(cleanGroups.map((group) => group.id));
  const seenSlugs = new Set();
  const seenProjectIds = new Set();
  const cleanProjects = projects.map((project, index) => {
    if (project.public !== undefined && typeof project.public !== "boolean") throw configError("public must be a boolean", "CONFIG_INVALID", 400);
    if (project.kind !== undefined && project.kind !== "repo" && project.kind !== "external") throw configError("kind must be repo or external", "CONFIG_INVALID", 400);
    const kind = project.kind === "external" ? "external" : "repo";
    let slug = String(project.slug || "").toLowerCase().trim();
    if (!SLUG_RE.test(slug) || seenSlugs.has(slug)) slug = `project-${index + 1}`;
    if (seenSlugs.has(slug) || !SLUG_RE.test(slug)) {
      const base = slug.slice(0, 60);
      let n = 2;
      do { slug = `${base}-${n++}`; } while (seenSlugs.has(slug) || !SLUG_RE.test(slug));
    }
    seenSlugs.add(slug);
    let assetPath = null;
    if (kind === "repo") {
      assetPath = String(project.assetPath || `projects/${slug}/`).replace(/^\/+/, "").slice(0, 500);
      if (hasTraversal(assetPath)) throw configError("assetPath contains traversal sequences", "CONFIG_INVALID", 400);
    }
    const entryRaw = kind === "repo" && project.entry ? String(project.entry).replace(/^\/+/, "").slice(0, 200) : null;
    const entry = entryRaw && !hasTraversal(entryRaw) ? entryRaw : null;
    return {
      id: uniqueId(project.id, `p${index + 1}`, seenProjectIds),
      groupId: groupIds.has(project.groupId) ? project.groupId : (cleanGroups[0]?.id || "g1"),
      name: String(project.name || slug).slice(0, 120),
      slug,
      icon: normalizeIcon(project.icon),
      kind,
      assetPath,
      entry,
      public: Boolean(project.public),
      url: safeHttpUrl(project.url),
      linkLabel: project.linkLabel ? String(project.linkLabel).slice(0, 80) : null,
    };
  });
  return { v: Number.isFinite(Number(source.v)) && Number(source.v) > 0 ? Math.floor(Number(source.v)) : 1, groups: cleanGroups, projects: cleanProjects };
}

export async function getConfig(env) {
  if (!env.GATEWAY) throw configError("GATEWAY binding missing", "STORAGE_MISSING", 500);
  const raw = await env.GATEWAY.get(CONFIG_KEY);
  if (raw == null) {
    const initial = normalizeConfig(DEFAULT_CONFIG);
    await env.GATEWAY.put(CONFIG_KEY, JSON.stringify(initial));
    return initial;
  }
  try {
    return normalizeConfig(JSON.parse(raw));
  } catch {
    throw configError("Stored config is corrupt", "CONFIG_CORRUPT", 500);
  }
}

export async function saveConfig(env, config) {
  if (!env.GATEWAY) throw configError("GATEWAY binding missing", "STORAGE_MISSING", 500);
  if (config && Array.isArray(config.groups) && config.groups.length > 100) {
    throw configError("Group ceiling is 100", "CONFIG_INVALID", 400);
  }
  if (config && Array.isArray(config.projects) && config.projects.length > 500) {
    throw configError("Project ceiling is 500", "CONFIG_INVALID", 400);
  }
  const clean = normalizeConfig(config);
  if (new TextEncoder().encode(JSON.stringify(clean)).length > 20 * 1024 * 1024) {
    throw configError("Config exceeds the 20 MiB storage budget", "CONFIG_TOO_LARGE", 413);
  }
  const raw = await env.GATEWAY.get(CONFIG_KEY);
  let currentV = 0;
  if (raw != null) {
    try {
      const current = JSON.parse(raw);
      const nv = Number(current?.v);
      currentV = Number.isFinite(nv) && nv > 0 ? Math.floor(nv) : 1;
    } catch {
      throw configError("Stored config is corrupt", "CONFIG_CORRUPT", 500);
    }
  }
  const expectedV = config && Number.isFinite(Number(config.v)) ? Math.floor(Number(config.v)) : undefined;
  if (raw && expectedV !== undefined && expectedV !== currentV) {
    throw configError("Config was changed elsewhere; reload before saving again", "CONFIG_CONFLICT", 409);
  }
  clean.v = currentV + 1;
  await env.GATEWAY.put(CONFIG_KEY, JSON.stringify(clean));
  return clean;
}
