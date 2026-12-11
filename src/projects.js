import { proxyBoxy } from "./boxy-proxy.js";
import { GATEWAY_CSP, checkSession, isAuthEnabled, loginPageHtml } from "./auth.js";
import { getConfig } from "./store.js";

function notFound(headers) {
  return new Response("Not found", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8", ...headers },
  });
}

function withCache(response, isPublic) {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", isPublic ? "public, max-age=60, stale-while-revalidate=300" : "private, no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function safeAssetPath(project) {
  const path = String(project.assetPath || "");
  if (!path || path.startsWith("/") || path.includes("..") || path.includes("\\")) return null;
  return path;
}

export async function handleProject(request, env, slug, subpath) {
  const config = await getConfig(env);
  const project = config.projects.find((p) => p.slug === String(slug || "").toLowerCase() && p.kind === "repo");
  const privateHeaders = { "Cache-Control": "private, no-store" };
  const reqUrl = new URL(request.url);
  const login401 = () => new Response(loginPageHtml(env, "", reqUrl.pathname + reqUrl.search), {
    status: 401,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "Content-Security-Policy": GATEWAY_CSP,
      "Permissions-Policy": "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()",
      ...privateHeaders,
    },
  });

  if (!project) {
    if (isAuthEnabled(env) && !(await checkSession(request, env))) return login401();
    return notFound(privateHeaders);
  }

  if (!project.public && isAuthEnabled(env)) {
    const ok = await checkSession(request, env);
    if (!ok) return login401();
  }

  if (project.slug === "boxy-svg-editor" && subpath.startsWith("boxy/")) {
    return proxyBoxy(request, subpath.slice("boxy/".length), Boolean(project.public));
  }

  const assetPath = safeAssetPath(project);
  if (!assetPath) return notFound(privateHeaders);

  const isDirectory = assetPath.endsWith("/");
  if (!isDirectory && subpath) return notFound(privateHeaders);
  const target = isDirectory
    ? assetPath + (subpath || project.entry || "index.html")
    : assetPath;

  let decoded;
  try {
    decoded = decodeURIComponent(new URL("/" + target, reqUrl).pathname.replace(/^\/+/, ""));
  } catch {
    return notFound(privateHeaders);
  }
  if (decoded.includes("\\") || /%2f|%5c/i.test(decoded)) return notFound(privateHeaders);
  const contained = new URL("/" + decoded, reqUrl).pathname.replace(/^\/+/, "");
  if (isDirectory && !contained.startsWith(assetPath)) return notFound(privateHeaders);
  if (!isDirectory && contained !== assetPath) return notFound(privateHeaders);

  const assetUrl = new URL("/" + contained, reqUrl);
  assetUrl.search = reqUrl.search;
  const assetResponse = await env.ASSETS.fetch(
    new Request(assetUrl, request),
  );
  if (!assetResponse.ok) return notFound(privateHeaders);

  let response = withCache(assetResponse, Boolean(project.public));
  const type = response.headers.get("content-type") || "";
  if (isDirectory && !subpath && type.includes("text/html")) {
    // Entries without a <head> get no <base>: HTMLRewriter's head handler never fires (documented limitation).
    const entryRel = project.entry && project.entry.includes("/")
      ? project.entry.slice(0, project.entry.lastIndexOf("/") + 1)
      : "";
    response = new HTMLRewriter()
      .on("head", {
        element(head) {
          head.prepend(`<base href="/p/${project.slug}/${entryRel}">`, { html: true });
        },
      })
      .transform(response);
  }
  return response;
}
