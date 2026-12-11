const DEFAULT_ICON = { mode: "iconify", id: "mdi:pencil", svgUrl: "https://api.iconify.design/mdi/pencil.svg", license: "Apache-2.0" };
const FALLBACK_ICON_DATA = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#06b6d4" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="M7 12h10M12 7v10"/></svg>')}`;
const X_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
const ACCENT_STORAGE_KEY = "projects_accent";
const ACCENT_COLORS = [
  { name: 'Amber', hex: '#fb923c' }, { name: 'Gold', hex: '#f59e0b' },
  { name: 'Rose', hex: '#f43f5e' }, { name: 'Magenta', hex: '#e63d64' },
  { name: 'Sky Blue', hex: '#60a5fa' }, { name: 'Ice Blue', hex: '#38bdf8' },
  { name: 'Indigo', hex: '#818cf8' }, { name: 'Violet', hex: '#7570ff' },
  { name: 'Cyan', hex: '#06b6d4' }, { name: 'Emerald', hex: '#19be81' },
  { name: 'Pure White', hex: '#e2e8f0' }, { name: 'Slate', hex: '#94a3b8' },
];

const state = { v: undefined, groups: [], projects: [] };
let activeGroup = "all";
let editingId = null;
let originalIcon = null;
let iconTouched = false;
let generatedIcon = null;
let pendingDelete = null;
let dirty = false;
let formSnapshot = null;
let filterQuery = "";

const $ = (selector) => document.querySelector(selector);
const cards = $("#cards");
const nav = $("#group-nav");
const drawerNav = $("#drawer-nav");
const drawer = $("#drawer");
const menuBtn = $("#menuBtn");
const statusEl = $("#status");
const projectDialog = $("#project-dialog");
const groupDialog = $("#group-dialog");
const confirmDialog = $("#confirm-dialog");

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function announce(message) {
  statusEl.textContent = message;
  statusEl.classList.add("show");
  clearTimeout(announce.timer);
  announce.timer = setTimeout(() => statusEl.classList.remove("show"), 3200);
}

function setDialogStatus(message) {
  const el = $("#project-dialog-status");
  if (el) el.textContent = message;
}

document.addEventListener("click", (event) => {
  const btn = event.target.closest?.(".info-btn");
  document.querySelectorAll(".info-btn.show-tip").forEach((b) => { if (b !== btn) b.classList.remove("show-tip"); });
  if (btn) btn.classList.toggle("show-tip");
});

function markDirty() {
  dirty = true;
  $("#save").classList.add("dirty");
}

function sanitizeSvg(svg) {
  return String(svg || "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript:/gi, "")
    .trim();
}

function iconSrc(icon) {
  if (!icon) return FALLBACK_ICON_DATA;
  if (icon.mode === "url") return icon.url || FALLBACK_ICON_DATA;
  if (icon.mode === "inline" || icon.mode === "upload") {
    return icon.svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(icon.svg)}` : FALLBACK_ICON_DATA;
  }
  if (icon.svgUrl && /^https:\/\/api\.iconify\.design\/[^/]*:/.test(icon.svgUrl)) {
    const [prefix, ...name] = String(icon.id || "mdi:pencil").split(":");
    return `https://api.iconify.design/${prefix}/${name.join("-")}.svg`;
  }
  return icon.svgUrl || FALLBACK_ICON_DATA;
}

function safeHref(u) {
  if (!u) return "#";
  const s = String(u);
  if (s.startsWith("/p/")) return s;
  try {
    const parsed = new URL(s);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? s : "#";
  } catch {
    return "#";
  }
}

function isHttpUrl(s) {
  try {
    const u = new URL(String(s).trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

const loadStateEl = $("#load-state");
const loadMessageEl = $("#load-message");
const loadSpinnerEl = $("#load-spinner");
const retryLoadBtn = $("#retry-load");

function setLoadState(mode, message = "") {
  if (!loadStateEl) return;
  if (mode === "idle") { loadStateEl.hidden = true; return; }
  loadStateEl.hidden = false;
  if (loadMessageEl) loadMessageEl.textContent = message;
  if (loadSpinnerEl) loadSpinnerEl.hidden = mode !== "loading";
  if (retryLoadBtn) retryLoadBtn.hidden = mode !== "error";
}

async function load() {
  setLoadState("loading", "Loading projects…");
  try {
    const response = await (window.__statePromise || fetch("/api/state", { headers: { Accept: "application/json" } }));
    window.__statePromise = null;
    if (!response) throw new Error("State request failed (network)");
    if (!response.ok) {
      let code = "";
      try { code = (await response.json()).code || ""; } catch {}
      const err = new Error(`State request failed (${response.status})`);
      err.status = response.status;
      err.code = code;
      throw err;
    }
    const config = await response.json();
    state.v = config.v;
    state.groups = config.groups || [];
    state.projects = config.projects || [];
    setLoadState("idle");
    render();
  } catch (error) {
    const message = error.code === "CONFIG_CORRUPT"
      ? "Stored config is corrupt. Restore it from backup (see README), then retry."
      : `Couldn’t load your projects (${error.message}). Check your connection and retry.`;
    setLoadState("error", message);
    announce(message);
  }
}

if (retryLoadBtn) retryLoadBtn.addEventListener("click", () => load());

function renderNavInto(container, isDrawer) {
  container.replaceChildren();
  const choose = (id) => { activeGroup = id; if (isDrawer) closeDrawer(); render(); };

  const all = el("button", "group-btn");
  all.type = "button";
  all.dataset.fid = "group-all";
  all.append(el("span", null, "All projects"), el("span", "count", String(state.projects.length)));
  all.setAttribute("aria-current", activeGroup === "all" ? "true" : "false");
  all.addEventListener("click", () => choose("all"));
  container.append(all);

  for (const group of [...state.groups].sort((a, b) => a.order - b.order)) {
    const count = state.projects.filter((p) => p.groupId === group.id).length;
    const row = el("div", "group-row");
    const button = el("button", "group-btn");
    button.type = "button";
    button.append(el("span", null, group.name), el("span", "count", String(count)));
    button.dataset.fid = `group-${group.id}`;
    button.setAttribute("aria-current", activeGroup === group.id ? "true" : "false");
    button.addEventListener("click", () => choose(group.id));

    const remove = el("button", "group-del");
    remove.type = "button";
    remove.dataset.fid = `group-del-${group.id}`;
    remove.innerHTML = X_SVG;
    remove.title = `Remove ${group.name}`;
    remove.setAttribute("aria-label", `Remove group ${group.name}`);
    remove.addEventListener("click", () => {
      askConfirm(`Remove group “${group.name}”? Its projects will move to the first group.`, () => {
        state.groups = state.groups.filter((g) => g.id !== group.id);
        if (!state.groups.length) state.groups.push({ id: "g1", name: "Projects", order: 1 });
        for (const project of state.projects) {
          if (project.groupId === group.id) project.groupId = state.groups[0].id;
        }
        if (activeGroup === group.id) activeGroup = "all";
        markDirty();
        render();
      });
    });
    row.append(button, remove);
    container.append(row);
  }
}

function syncNavInert() {
  const open = drawer.open;
  nav.inert = open;
  drawerNav.inert = !open;
  nav.setAttribute("aria-hidden", String(open));
  drawerNav.setAttribute("aria-hidden", String(!open));
}

function renderNav() {
  renderNavInto(nav, false);
  renderNavInto(drawerNav, true);
  syncNavInert();
}

function cardFor(project) {
  const card = el("article", "card");
  const href = project.kind === "external" ? project.url : `/p/${encodeURIComponent(project.slug)}`;

  const icon = el("img", "icon");
  icon.src = iconSrc(project.icon);
  icon.alt = "";
  icon.width = 16;
  icon.height = 16;
  icon.addEventListener("error", () => { icon.src = FALLBACK_ICON_DATA; });
  const head = el("div", "card-head");
  head.append(icon);

  const heading = el("h3");
  const link = el("a", "card-link", project.name);
  link.append(el("span", "visually-hidden", " (opens in new tab)"));
  link.dataset.fid = `card-${project.id}`;
  link.href = safeHref(href);
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  heading.append(link);
  if (project.kind === "repo" && project.public) heading.append(el("span", "badge-public", "public"));
  head.append(heading);
  card.append(head);
  card.append(el("p", "meta", project.kind === "repo" ? project.assetPath : project.url));

  const footer = el("footer");
  if (project.kind === "repo" && project.url) {
    const extra = el("a", "ghost", project.linkLabel || "Open link");
    extra.append(el("span", "visually-hidden", " (opens in new tab)"));
    extra.dataset.fid = `extra-${project.id}`;
    extra.href = safeHref(project.url);
    extra.target = "_blank";
    extra.rel = "noopener noreferrer";
    footer.append(extra);
  }
  const edit = el("button", "ghost", "Edit");
  edit.type = "button";
  edit.dataset.fid = `edit-${project.id}`;
  edit.addEventListener("click", () => openProject(project));
  const remove = el("button", "danger", "Delete");
  remove.type = "button";
  remove.dataset.fid = `delete-${project.id}`;
  remove.addEventListener("click", () => askConfirm(`Delete “${project.name}”?`, () => {
    state.projects = state.projects.filter((p) => p.id !== project.id);
    card.remove();
    if (!cards.querySelector(".card")) cards.append(el("p", "hint empty-hint", "No projects here yet. Use “Add project” to create one."));
    $("#count").textContent = String(cards.querySelectorAll(".card").length);
    renderNav();
    markDirty();
    $("#section-title")?.focus({ preventScroll: true });
  }));
  footer.append(edit, remove);
  card.append(footer);
  return card;
}

function render() {
  const ae = document.activeElement;
  const fid = ae?.dataset?.fid;
  const scope = ae?.closest?.("#group-nav,#drawer-nav,#cards")?.id;
  const selStart = ae && "selectionStart" in ae ? ae.selectionStart : null;
  renderNav();
  const q = filterQuery.trim().toLowerCase();
  const visible = state.projects.filter((p) => (activeGroup === "all" || p.groupId === activeGroup) && (!q || p.name.toLowerCase().includes(q) || p.slug.includes(q)));
  $("#section-title").textContent = activeGroup === "all"
    ? "All projects"
    : state.groups.find((g) => g.id === activeGroup)?.name || "Projects";
  $("#count").textContent = String(visible.length);
  cards.replaceChildren(...visible.map(cardFor));
  if (!visible.length) cards.append(el("p", "hint empty-hint", q ? `No projects match “${filterQuery.trim()}”. Try a different filter.` : "No projects here yet. Use “Add project” to create one."));
  if (fid) {
    const root = scope ? document.getElementById(scope) : document;
    const esc = window.CSS?.escape ? CSS.escape(fid) : fid;
    const target = root?.querySelector(`[data-fid="${esc}"]`);
    if (target) {
      target.focus({ preventScroll: true });
      if (selStart != null && "setSelectionRange" in target) { try { target.setSelectionRange(selStart, selStart); } catch {} }
    } else {
      $("#section-title")?.focus({ preventScroll: true });
    }
  }
}

$("#project-filter")?.addEventListener("input", (event) => {
  filterQuery = event.target.value;
  render();
});

function askConfirm(message, onConfirm) {
  $("#confirm-message").textContent = message;
  pendingDelete = onConfirm;
  confirmDialog.showModal();
}

$("#confirm-cancel").addEventListener("click", () => { pendingDelete = null; confirmDialog.close(); });
$("#confirm-delete").addEventListener("click", () => {
  const action = pendingDelete;
  pendingDelete = null;
  confirmDialog.close();
  if (action) action();
});
confirmDialog.addEventListener("close", () => { pendingDelete = null; });

for (const button of document.querySelectorAll("[data-close]")) {
  button.addEventListener("click", () => button.closest("dialog").close());
}

function snapshotForm() {
  const entries = [...new FormData($("#project-form")).entries()].map(([k, v]) => [k, v instanceof File ? v.name : v]);
  return JSON.stringify(entries);
}

function formDirty() {
  try { return formSnapshot !== null && snapshotForm() !== formSnapshot; } catch { return false; }
}

projectDialog.addEventListener("cancel", (event) => {
  if (!formDirty()) return;
  event.preventDefault();
  askConfirm("Discard changes to this project?", () => projectDialog.close());
});
projectDialog.addEventListener("click", (event) => {
  if (event.target !== projectDialog || !formDirty()) return;
  const rect = projectDialog.getBoundingClientRect();
  const inside = rect.top <= event.clientY && event.clientY <= rect.top + rect.height && rect.left <= event.clientX && event.clientX <= rect.left + rect.width;
  if (!inside) {
    event.preventDefault();
    event.stopImmediatePropagation();
    askConfirm("Discard changes to this project?", () => projectDialog.close());
  }
});

function setFieldError(input, invalid) {
  input.setAttribute("aria-invalid", invalid ? "true" : "false");
  const error = document.getElementById(input.dataset.error);
  if (error) error.hidden = !invalid;
  const id = input.dataset.error;
  const current = (input.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean);
  const ids = invalid ? [...new Set([...current, id])] : current.filter((value) => value !== id);
  if (ids.length) input.setAttribute("aria-describedby", ids.join(" "));
  else input.removeAttribute("aria-describedby");
}

function clearSlugDup() {
  const dupError = $("#p-slug-dup-error");
  if (dupError) dupError.hidden = true;
  const slugField = $("#p-slug");
  if (!slugField) return;
  const ids = (slugField.getAttribute("aria-describedby") || "").split(/\s+/).filter((v) => v && v !== "p-slug-dup-error");
  if (ids.length) slugField.setAttribute("aria-describedby", ids.join(" "));
  else slugField.removeAttribute("aria-describedby");
}

for (const input of document.querySelectorAll("input[data-error]")) {
  input.addEventListener("blur", () => { if (input.value) setFieldError(input, !input.checkValidity()); });
  input.addEventListener("input", () => { if (input.getAttribute("aria-invalid") === "true" && input.checkValidity()) setFieldError(input, false); });
}
$("#p-slug").addEventListener("input", () => clearSlugDup());
for (const field of [$("#p-extra-url"), $("#p-icon-url")]) {
  field?.addEventListener("input", () => {
    if (!field.value.trim() || (field.checkValidity() && isHttpUrl(field.value))) field.setAttribute("aria-invalid", "false");
  });
}

function fillGroups() {
  const select = $("#p-group");
  select.replaceChildren();
  for (const group of [...state.groups].sort((a, b) => a.order - b.order)) {
    const option = el("option", null, group.name);
    option.value = group.id;
    select.append(option);
  }
}

function showKindFields(kind) {
  for (const field of document.querySelectorAll("[data-when]")) {
    const visible = field.dataset.when === kind;
    field.hidden = !visible;
    const input = field.querySelector("input, select, textarea");
    if (input && (input.id === "p-path" || input.id === "p-url")) input.required = visible;
  }
  const slugField = $("#p-slug-field");
  if (slugField) slugField.hidden = kind !== "repo";
  const slugInput = $("#p-slug");
  if (slugInput) slugInput.required = kind === "repo";
  syncEntryVisibility(kind);
}

function syncEntryVisibility(kind) {
  const kindValue = kind || document.querySelector('input[name="kind"]:checked')?.value || "repo";
  const path = $("#p-path").value.trim();
  const field = $("#p-entry-field");
  if (field) field.hidden = !(kindValue === "repo" && (!path || path.endsWith("/")));
}

function showIconFields(mode) {
  for (const field of document.querySelectorAll("[data-icon]")) {
    field.hidden = field.dataset.icon !== mode;
  }
}

function previewIcon(icon) {
  const image = $("#icon-preview");
  const source = iconSrc(icon);
  if (!source) { image.hidden = true; image.removeAttribute("src"); return; }
  image.onerror = () => { image.hidden = true; setDialogStatus("That file isn’t a usable SVG image."); };
  image.src = source;
  image.alt = "Selected icon preview";
  image.hidden = false;
}

function setIconMode(mode) {
  const radio = document.querySelector(`input[name="iconMode"][value="${mode}"]`);
  if (radio) radio.checked = true;
  showIconFields(mode);
}

async function generateIcon() {
  setDialogStatus("Choosing an icon…");
  announce("Choosing an icon…");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch("/api/random-icon", { method: "POST", signal: controller.signal });
    if (!response.ok) throw new Error(`Icon request failed (${response.status})`);
    const icon = await response.json();
    iconTouched = true;
    generatedIcon = { svg: icon.svgText || "", id: icon.id || "", license: icon.license || "", svgUrl: icon.svgUrl || null };
    $("#p-icon-code").value = icon.svgText || "";
    $("#p-icon-code").dataset.license = icon.license || "";
    $("#p-icon-code").dataset.iconId = icon.id || "";
    previewIcon({ mode: "inline", svg: icon.svgText });
    setDialogStatus("Icon chosen.");
    announce("Icon chosen.");
  } catch {
    setDialogStatus("Could not reach the icon service. You can paste or upload an SVG instead.");
    announce("Could not reach the icon service. You can paste or upload an SVG instead.");
  } finally {
    clearTimeout(timer);
  }
}

$("#random-icon").addEventListener("click", generateIcon);

$("#p-icon-file").addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  if (file.size > 512 * 1024) {
    setDialogStatus(`That SVG is ${Math.round(file.size / 1024)} KB — pick one under 512 KB.`);
    announce("That SVG file is too large (over 512 KB).");
    event.target.value = "";
    return;
  }
  const svg = sanitizeSvg(await file.text());
  if (svg.length > 200000) {
    setDialogStatus("That SVG is over the 200,000-character limit — trim it down before uploading.");
    announce("That SVG is over the 200,000-character limit.");
    event.target.value = "";
    return;
  }
  iconTouched = true;
  generatedIcon = null;
  $("#p-icon-code").value = svg;
  setIconMode("inline");
  previewIcon({ mode: "inline", svg });
});

for (const radio of document.querySelectorAll('input[name="kind"]')) {
  radio.addEventListener("change", () => showKindFields(radio.value));
}
$("#p-path").addEventListener("input", () => syncEntryVisibility());
for (const radio of document.querySelectorAll('input[name="iconMode"]')) {
  radio.addEventListener("change", () => {
    iconTouched = true;
    showIconFields(radio.value);
    if (radio.value === "random") {
      if (generatedIcon?.svg) previewIcon({ mode: "inline", svg: generatedIcon.svg });
      else if (originalIcon) { iconTouched = false; previewIcon(originalIcon); }
      else { const img = $("#icon-preview"); if (img) { img.hidden = true; img.removeAttribute("src"); } }
    }
  });
}
for (const id of ["p-icon-url", "p-icon-code"]) {
  $(`#${id}`).addEventListener("input", () => { iconTouched = true; });
}
$("#p-icon-code").addEventListener("input", (event) => {
  const len = event.target.value.length;
  if (len > 200000) {
    setDialogStatus("That SVG is over the 200,000-character limit and will not save correctly — trim it down.");
  } else {
    const st = $("#project-dialog-status");
    if (st && st.textContent.startsWith("That SVG is over")) st.textContent = "";
    if (event.target.value.trim()) previewIcon({ mode: "inline", svg: event.target.value });
    else { const img = $("#icon-preview"); if (img) { img.hidden = true; img.removeAttribute("src"); } }
  }
});

function openProject(project = null) {
  editingId = project?.id || null;
  const form = $("#project-form");
  form.reset();
  for (const input of form.querySelectorAll("input[data-error]")) setFieldError(input, false);
  clearSlugDup();
  $("#p-extra-url")?.setAttribute("aria-invalid", "false");
  $("#p-icon-url")?.setAttribute("aria-invalid", "false");
  fillGroups();
  $("#project-title").textContent = project ? "Edit project" : "Add project";
  $("#delete-project").hidden = !project;
  originalIcon = project?.icon || null;
  iconTouched = false;
  generatedIcon = null;

  if (project) {
    $("#p-name").value = project.name;
    $("#p-slug").value = project.slug;
    $("#p-group").value = project.groupId || state.groups[0]?.id || "";
    document.querySelector(`input[name="kind"][value="${project.kind}"]`).checked = true;
    $("#p-path").value = project.assetPath || "";
    $("#p-entry").value = project.entry || "";
    $("#p-url").value = project.kind === "external" ? (project.url || "") : "";
    $("#p-extra-url").value = project.kind === "repo" ? (project.url || "") : "";
    $("#p-link-label").value = project.linkLabel || "";
    $("#p-public").checked = Boolean(project.public);
    const icon = project.icon || {};
    const mode = icon.mode === "url" ? "url" : (["inline", "upload"].includes(icon.mode) ? "inline" : "random");
    setIconMode(mode);
    if (mode === "url") $("#p-icon-url").value = icon.url || "";
    else if (mode === "inline") {
      $("#p-icon-code").value = icon.svg || "";
      $("#p-icon-code").dataset.license = icon.license || "";
      $("#p-icon-code").dataset.iconId = icon.id || "";
    }
    previewIcon(icon);
  } else {
    $("#p-icon-code").dataset.license = "";
    $("#p-icon-code").dataset.iconId = "";
    showIconFields("random");
    $("#icon-preview").hidden = true;
  }
  showKindFields(project?.kind === "external" ? "external" : "repo");
  setDialogStatus("");
  formSnapshot = snapshotForm();
  projectDialog.showModal();
}

$("#add-project").addEventListener("click", () => openProject());
$("#add-group").addEventListener("click", () => {
  $("#group-form").reset();
  setFieldError($("#group-name"), false);
  groupDialog.showModal();
});

$("#group-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = $("#group-name");
  if (!input.checkValidity()) { setFieldError(input, true); input.focus(); return; }
  const name = input.value.trim();
  const group = { id: `g-${crypto.randomUUID()}`, name, order: state.groups.length + 1 };
  state.groups.push(group);
  activeGroup = group.id;
  markDirty();
  render();
  groupDialog.close();
  announce("Group added. Save changes to keep it.");
});

$("#project-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const kind = form.querySelector('input[name="kind"]:checked').value;
  const fields = [$("#p-name")];
  if (kind === "repo") fields.push($("#p-slug"));
  fields.push(kind === "repo" ? $("#p-path") : $("#p-url"));
  let valid = true;
  for (const field of fields) {
    if (!field.checkValidity() || !field.value.trim()) { setFieldError(field, true); valid = false; }
  }
  if (!valid) { fields.find((f) => f.getAttribute("aria-invalid") === "true")?.focus(); return; }

  const slugValue = $("#p-slug").value.trim().toLowerCase();
  const duplicate = state.projects.some((p) => p.slug === slugValue && p.id !== editingId);
  if (kind === "repo" && duplicate) {
    const slugField = $("#p-slug");
    setFieldError(slugField, false);
    const dupError = $("#p-slug-dup-error");
    if (dupError) dupError.hidden = false;
    const described = new Set((slugField.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean));
    described.add("p-slug-dup-error");
    slugField.setAttribute("aria-describedby", [...described].join(" "));
    slugField.setAttribute("aria-invalid", "true");
    announce("That slug is already used by another project.");
    setDialogStatus("That slug is already used by another project.");
    slugField.focus();
    return;
  }

  let icon;
  const iconMode = form.querySelector('input[name="iconMode"]:checked').value;
  const extraUrlField = $("#p-extra-url");
  const iconUrlField = $("#p-icon-url");
  const entryField = $("#p-entry");
  const badExtra = kind === "repo" && extraUrlField.value.trim() && (!extraUrlField.checkValidity() || !isHttpUrl(extraUrlField.value));
  const badIconUrl = iconMode === "url" && iconUrlField.value.trim() && (!iconUrlField.checkValidity() || !isHttpUrl(iconUrlField.value));
  const badEntry = kind === "repo" && entryField.value.trim() && /(^|\/)\.\.(\/|$)/.test(entryField.value.trim().replace(/\\/g, "/"));
  const badPaste = iconMode === "inline" && $("#p-icon-code").value.length > 200000;
  if (badPaste) {
    setDialogStatus("That SVG is over the 200,000-character limit — trim it down before saving.");
    $("#p-icon-code").focus();
    return;
  }
  if (badExtra || badIconUrl || badEntry) {
    if (badEntry) setFieldError(entryField, true);
    if (badExtra) extraUrlField.setAttribute("aria-invalid", "true");
    if (badIconUrl) iconUrlField.setAttribute("aria-invalid", "true");
    setDialogStatus("Check the highlighted fields: links must be valid http(s) URLs and the entry path must not contain “..”.");
    (badEntry ? entryField : badExtra ? extraUrlField : iconUrlField).focus();
    return;
  }
  if (iconMode === "random" && originalIcon && !iconTouched) {
    icon = originalIcon;
  } else if (iconMode === "random" && iconTouched && generatedIcon?.svg) {
    icon = { mode: "inline", svg: generatedIcon.svg, id: generatedIcon.id || "custom:icon", license: generatedIcon.license || "", svgUrl: generatedIcon.svgUrl || null };
  } else if (iconMode === "random") {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch("/api/random-icon", { method: "POST", signal: controller.signal });
        if (!response.ok) throw new Error(`Icon request failed (${response.status})`);
        const data = await response.json();
        icon = {
          mode: "inline",
          svg: data.svgText,
          id: data.id,
          license: data.license,
          svgUrl: data.svgUrl,
        };
      } finally {
        clearTimeout(timer);
      }
    } catch {
      icon = originalIcon || DEFAULT_ICON;
    }
  } else if (iconMode === "url") {
    const iconUrl = $("#p-icon-url").value.trim();
    icon = iconUrl ? { mode: "url", url: iconUrl } : (originalIcon && !iconTouched ? originalIcon : DEFAULT_ICON);
  } else {
    const code = $("#p-icon-code").value;
    if (code.trim()) {
      icon = {
        mode: "inline",
        svg: sanitizeSvg(code),
        id: $("#p-icon-code").dataset.iconId || "custom:icon",
        license: $("#p-icon-code").dataset.license || "",
        svgUrl: null,
      };
    } else {
      icon = originalIcon && !iconTouched ? originalIcon : DEFAULT_ICON;
    }
  }

  const existing = state.projects.find((p) => p.id === editingId);
  const url = kind === "external" ? $("#p-url").value.trim() : ($("#p-extra-url").value.trim() || null);
  const linkLabel = kind === "repo" ? ($("#p-link-label").value.trim() || null) : null;
  const project = {
    id: existing?.id || `p-${crypto.randomUUID()}`,
    groupId: $("#p-group").value || state.groups[0]?.id || null,
    name: $("#p-name").value.trim(),
    slug: slugValue,
    icon,
    kind,
    assetPath: kind === "repo" ? $("#p-path").value.trim().replace(/^\/+/, "") : null,
    entry: kind === "repo" && $("#p-path").value.trim().endsWith("/") && $("#p-entry").value.trim() ? $("#p-entry").value.trim() : null,
    public: kind === "repo" ? $("#p-public").checked : false,
    url,
    linkLabel,
  };

  if (existing) state.projects[state.projects.indexOf(existing)] = project;
  else state.projects.push(project);
  markDirty();
  render();
  projectDialog.close();
  announce("Project updated. Save changes to keep it.");
});

$("#delete-project").addEventListener("click", () => {
  const id = editingId;
  if (!id) return;
  askConfirm("Delete this project?", () => {
    state.projects = state.projects.filter((p) => p.id !== id);
    markDirty();
    render();
    projectDialog.close();
  });
});

$("#save").addEventListener("click", async () => {
  const button = $("#save");
  button.disabled = true;
  try {
    const response = await fetch("/api/config", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(state),
    });
    if (response.status === 409) {
      announce("Another tab saved first — reload the page to get the latest version.");
      return;
    }
    if (!response.ok) throw new Error(`Save failed (${response.status})`);
    const result = await response.json();
    state.v = result.config.v;
    state.groups = result.config.groups;
    state.projects = result.config.projects;
    dirty = false;
    $("#save").classList.remove("dirty");
    render();
    announce("Saved.");
  } catch (error) {
    announce(error.message);
  } finally {
    button.disabled = false;
  }
});

/* Mobile groups drawer */
function openDrawer() {
  drawer.showModal();
  menuBtn.setAttribute("aria-expanded", "true");
  syncNavInert();
}
function closeDrawer() {
  if (drawer.open) drawer.close();
  menuBtn.setAttribute("aria-expanded", "false");
  syncNavInert();
}
menuBtn.addEventListener("click", openDrawer);
$("#drawer-close").addEventListener("click", closeDrawer);
drawer.addEventListener("close", () => {
  menuBtn.setAttribute("aria-expanded", "false");
  syncNavInert();
});
drawer.addEventListener("click", (event) => {
  const sheet = drawer.querySelector(".drawer-sheet");
  if (sheet && !sheet.contains(event.target)) closeDrawer();
});

/* Light-dismiss fallback for browsers without <dialog closedby> support */
if (!("closedBy" in HTMLDialogElement.prototype)) {
  for (const dialog of document.querySelectorAll("dialog[closedby='any']")) {
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside = rect.top <= event.clientY && event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX && event.clientX <= rect.left + rect.width;
      if (!inside) dialog.close();
    });
  }
}

/* Header more-actions menu */
const moreBtn = $("#moreBtn");
const moreMenu = $("#more-menu");
function setMoreMenu(open) {
  if (!moreBtn || !moreMenu) return;
  moreMenu.hidden = !open;
  moreBtn.setAttribute("aria-expanded", String(open));
}
function closeMoreMenu() { setMoreMenu(false); }
moreBtn?.addEventListener("click", () => setMoreMenu(moreMenu.hidden));
moreBtn?.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || moreMenu.hidden) return;
  event.preventDefault();
  closeMoreMenu();
});
moreMenu?.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  event.preventDefault();
  closeMoreMenu();
  moreBtn.focus();
});
document.addEventListener("click", (event) => {
  if (!moreMenu || moreMenu.hidden) return;
  if (!moreMenu.contains(event.target) && !moreBtn.contains(event.target)) closeMoreMenu();
});
for (const id of ["add-group", "add-project"]) {
  document.getElementById(id)?.addEventListener("click", () => closeMoreMenu());
}

/* Accent selector */
function applyAccent(hex) {
  const color = ACCENT_COLORS.find((entry) => entry.hex === hex) || ACCENT_COLORS[8];
  const value = parseInt(color.hex.slice(1), 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  const pale = color.name === "Pure White" || color.name === "Slate";
  const root = document.documentElement;
  root.style.setProperty("--accent", color.hex);
  root.style.setProperty("--accent-dim", `rgba(${r},${g},${b},${pale ? 0.08 : 0.10})`);
  root.style.setProperty("--accent-glow", `rgba(${r},${g},${b},${pale ? 0.14 : 0.18})`);
  root.style.setProperty("--accent-soft", `rgba(${r},${g},${b},0.06)`);
  for (const swatch of document.querySelectorAll(".swatch")) {
    const selected = swatch.dataset.hex === color.hex;
    swatch.classList.toggle("selected", selected);
    swatch.setAttribute("aria-checked", selected ? "true" : "false");
    swatch.tabIndex = selected ? 0 : -1;
  }
}

function initAccent() {
  const popup = $("#accent-popup");
  const button = $("#accentBtn");
  const grid = el("div", "swatches");
  popup.append(el("p", "accent-popup-title", "Accent colour"), grid);

  for (const color of ACCENT_COLORS) {
    const swatch = el("button", "swatch");
    swatch.type = "button";
    swatch.style.background = color.hex;
    swatch.dataset.hex = color.hex;
    swatch.title = color.name;
    swatch.setAttribute("role", "radio");
    swatch.setAttribute("aria-label", `Accent colour: ${color.name}`);
    swatch.addEventListener("click", () => {
      applyAccent(color.hex);
      try { localStorage.setItem(ACCENT_STORAGE_KEY, color.hex); } catch {}
      popup.hidden = true;
      button.setAttribute("aria-expanded", "false");
      button.focus();
    });
    swatch.addEventListener("keydown", (event) => {
      const items = [...grid.children];
      const index = items.indexOf(swatch);
      const steps = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
      let next = null;
      if (event.key in steps) next = (index + steps[event.key] + items.length) % items.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = items.length - 1;
      if (next === null) return;
      event.preventDefault();
      items.forEach((item, i) => { item.tabIndex = i === next ? 0 : -1; });
      items[next].focus();
    });
    grid.append(swatch);
  }

  let saved = "#06b6d4";
  try { saved = localStorage.getItem(ACCENT_STORAGE_KEY) || saved; } catch {}
  applyAccent(saved);

  button.addEventListener("click", () => {
    popup.hidden = !popup.hidden;
    button.setAttribute("aria-expanded", popup.hidden ? "false" : "true");
    if (!popup.hidden) {
      const cur = document.documentElement.style.getPropertyValue("--accent").trim().toLowerCase();
      const entry = ACCENT_COLORS.find((c) => c.hex.toLowerCase() === cur);
      if (entry) applyAccent(entry.hex);
    }
  });
  button.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || popup.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    popup.hidden = true;
    button.setAttribute("aria-expanded", "false");
  });
  popup.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    popup.hidden = true;
    button.setAttribute("aria-expanded", "false");
    button.focus();
  });
  document.addEventListener("click", (event) => {
    if (!popup.hidden && !popup.contains(event.target) && !button.contains(event.target)) {
      popup.hidden = true;
      button.setAttribute("aria-expanded", "false");
    }
  });
}
initAccent();

window.addEventListener("beforeunload", (event) => {
  if (!dirty) return;
  event.preventDefault();
  event.returnValue = "";
});

load();
