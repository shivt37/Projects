import { handleApi } from "./api.js";
import { handleProject } from "./projects.js";
import {
  checkSession,
  handleLogin,
  handleLogout,
  isAuthEnabled,
  loginPageHtml,
  noStore,
} from "./auth.js";

const HTML_HEADERS = noStore({ "content-type": "text/html; charset=utf-8" });

function loginResponse(env, error = "") {
  return new Response(loginPageHtml(env, error), { status: 401, headers: HTML_HEADERS });
}

function methodNotAllowed(allow) {
  return new Response("Method not allowed", { status: 405, headers: { Allow: allow, ...noStore() } });
}

async function noStoreAsset(response) {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "private, no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function assetFetch(request, env, path) {
  return env.ASSETS.fetch(new Request(new URL(path, request.url), request));
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/login") {
      if (request.method === "GET") {
        return new Response(loginPageHtml(env, url.searchParams.get("error") || ""), {
          headers: noStore({ "content-type": "text/html; charset=utf-8" }),
        });
      }
      if (request.method === "POST") {
        return handleLogin(request, env);
      }
      return methodNotAllowed("GET, POST");
    }

    if (url.pathname === "/logout") {
      if (request.method !== "POST") return methodNotAllowed("POST");
      return handleLogout(request);
    }

    if (url.pathname.startsWith("/p/")) {
      if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed("GET, HEAD");
      const [slug, ...rest] = url.pathname.slice(3).split("/").filter(Boolean);
      return handleProject(request, env, slug, rest.join("/"));
    }

    if (isAuthEnabled(env)) {
      const ok = await checkSession(request, env);
      if (!ok) {
        if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
          return new Response(JSON.stringify({ error: "Sign in required" }), {
            status: 401,
            headers: noStore({ "content-type": "application/json; charset=utf-8" }),
          });
        }
        return loginResponse(env);
      }
    }

    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      return handleApi(request, env, url);
    }

    if (url.pathname === "/") {
      if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed("GET, HEAD");
      return noStoreAsset(await assetFetch(request, env, "/index.html"));
    }

    if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed("GET, HEAD");
    return noStoreAsset(await env.ASSETS.fetch(request));
  },
};
