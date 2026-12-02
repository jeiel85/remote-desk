// 화면 조각 만들기, 에이전트 API 호출, 시트·알림 같은 공용 도구.

export class AuthError extends Error {}

const TOKEN_KEY = "remote-desk-token";
let token = null;

/**
 * 접근 토큰을 준비한다. 주소에 연결 코드(?c=)가 있으면 에이전트에 내고 접근 토큰으로 바꾼다.
 * 연결 코드는 한 번만 쓸 수 있으므로 주소 표시줄에서 바로 지운다(방문 기록에 남아도 다시 쓸 수 없다).
 * 반환: { ok, error } — ok가 false면 error에 사용자에게 보여 줄 이유가 들어 있을 수 있다.
 */
export async function loadToken() {
  const url = new URL(location.href);
  const code = url.searchParams.get("c");
  let stored = null;
  try { stored = localStorage.getItem(TOKEN_KEY); } catch { stored = null; }
  if (!code) {
    token = stored;
    return { ok: !!token };
  }
  url.searchParams.delete("c");
  history.replaceState(null, "", url.pathname + url.search + url.hash);
  let res;
  try {
    res = await fetch("/pair", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
  } catch (err) {
    token = stored;
    return { ok: !!token, error: `PC 에이전트에 연결하지 못했습니다. (${err.message})` };
  }
  const data = await res.json().catch(() => null);
  if (res.ok && data?.token) {
    token = data.token;
    try { localStorage.setItem(TOKEN_KEY, token); } catch { /* 저장소를 못 쓰면 이번 방문 동안만 쓴다 */ }
    return { ok: true };
  }
  // 이미 쓴 연결 코드(예전 QR을 다시 찍은 경우)라도 이 휴대폰에 맞는 토큰이 남아 있으면 그대로 쓴다.
  // 토큰이 맞지 않으면 첫 API 호출이 401을 받아 다시 연결하라고 안내한다.
  token = stored;
  return { ok: !!token, error: data?.error ?? `연결 코드를 확인하지 못했습니다 (${res.status}).` };
}

export async function api(path, { method = "GET", body, keepalive = false } = {}) {
  const res = await fetch(path, {
    method,
    keepalive,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) throw new AuthError("접근 토큰이 맞지 않습니다.");
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.error ?? `에이전트 응답 오류 (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

/** h("button", { class: "chip", onclick }, "텍스트", 자식요소…) */
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.setAttribute("style", v);
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value") el.value = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === undefined || kid === null || kid === false) continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}

let toastTimer = 0;
export function toast(msg, isError = false) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.toggle("err", isError);
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), isError ? 4200 : 2200);
}

const sheetEl = () => document.getElementById("sheet");

export function openSheet({ title, body, drawer = false, onClose }) {
  const d = sheetEl();
  // 같은 시트를 새 내용으로 다시 그릴 때는 스크롤 위치를 지킨다.
  const keepScroll = d.open && d.dataset.title === title ? d.querySelector(".sheet-body")?.scrollTop ?? 0 : 0;
  d.className = drawer ? "drawer" : "";
  d.dataset.title = title;
  const bodyEl = h("div", { class: "sheet-body" }, body);
  d.replaceChildren(
    h("div", { class: "sheet-head" },
      h("h2", {}, title),
      h("button", { class: "icon-btn", "aria-label": "닫기", onclick: () => closeSheet() }, "✕")),
    bodyEl,
  );
  bodyEl.scrollTop = keepScroll;
  // close 이벤트는 비동기로 온다. 시트를 닫자마자 새 시트를 열었으면 늦게 온 이전 close가 새 시트를 지우지 않게 한다.
  d.onclose = () => {
    if (d.open) return;
    d.replaceChildren();
    delete d.dataset.title;
    onClose?.();
  };
  if (!d.open) d.showModal();
  d.onclick = (e) => { if (e.target === d) closeSheet(); };
}

export function closeSheet() {
  const d = sheetEl();
  if (d.open) d.close();
}

/** 지금 열린 시트의 제목. 닫혀 있으면 null. */
export const openSheetTitle = () => (sheetEl().open ? sheetEl().dataset.title ?? null : null);

/** 글자 입력을 받는 시트. 취소하면 null. */
export function askText({ title, note, value = "", okLabel = "확인", multiline = false }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); closeSheet(); } };
    const input = multiline
      ? h("textarea", { rows: 4, value })
      : h("input", { type: "text", value, autocomplete: "off", autocapitalize: "off", spellcheck: "false" });
    const form = h("form", { class: "field", onsubmit: (e) => { e.preventDefault(); finish(input.value); } },
      input, h("button", { class: "btn", type: "submit" }, okLabel));
    openSheet({ title, body: [note ? h("p", { class: "sheet-note" }, note) : null, form], onClose: () => { if (!done) { done = true; resolve(null); } } });
    setTimeout(() => { input.focus(); if (!multiline) input.select(); }, 60);
  });
}

export function confirmSheet({ title, note, okLabel, danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); closeSheet(); } };
    openSheet({
      title,
      body: [
        note ? h("p", { class: "sheet-note" }, note) : null,
        h("div", { class: "field" },
          h("button", { class: "btn ghost", style: "flex:1", onclick: () => finish(false) }, "취소"),
          h("button", { class: `btn${danger ? " danger" : ""}`, style: "flex:1", onclick: () => finish(true) }, okLabel)),
      ],
      onClose: () => { if (!done) { done = true; resolve(false); } },
    });
  });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * PC로 보낸 입력칸의 "쓰다 만 글자" 표시를 지운다. 다시 그릴 때 이전 글자가 되살아나지 않게 한다.
 * clear가 true면 칸도 비운다(명령·메시지처럼 보내고 나면 비우는 칸).
 */
export function sent(el, clear = false) {
  if (clear) el.value = "";
  delete el.dataset.dirty;
}

/**
 * 입력칸의 글을 보낸다. 보내는 동안 화면이 다시 그려질 수 있으므로(그러면 입력칸이 새로 만들어진다)
 * 먼저 칸을 비우고, 보내기에 실패했을 때만 그때 화면에 있는 같은 칸(selector)에 글을 되돌린다.
 * 이렇게 해야 보낸 글이 입력칸에 남아 두 번 보내지는 일이 없다.
 */
export async function submitDraft(el, selector, send) {
  const text = el.value;
  if (!text.trim()) return false;
  sent(el, true);
  const ok = await send(text);
  if (!ok) {
    const cur = document.querySelector(selector) ?? el;
    if (!cur.value) {
      cur.value = text;
      cur.dataset.dirty = "1";
    }
  }
  return ok;
}

/** 트리를 평탄하게 펼치고 부모·깊이를 붙인다. */
export function flatten(root) {
  const out = [];
  (function walk(n, parent, depth) {
    n.parent = parent;
    n.depth = depth;
    out.push(n);
    for (const c of n.c ?? []) walk(c, n, depth + 1);
  })(root, null, 0);
  return out;
}

export const has = (n, action) => !!n.a?.includes(action);
export const rect = (n) => {
  const [x, y, w, hh] = n.r ?? [0, 0, 0, 0];
  return { x, y, w, h: hh, r: x + w, b: y + hh, cx: x + w / 2, cy: y + hh / 2 };
};

// 아이콘 글꼴이 쓰는 사설 영역 문자(예: VS Code codicon)는 휴대폰에서 깨진 네모로 보이므로 지운다.
export const clean = (s) => (s ?? "").replace(/[-]/g, "").replace(/\s+/g, " ").trim();
// 'Files.App.Data.Items.WidgetContainerItem'처럼 개발용 타입 이름이 그대로 이름으로 나오는 앱이 있다.
const looksLikeTypeName = (s) => /^[A-Za-z_]\w*(\.[A-Za-z_]\w*){2,}$/.test(s);
// 웹 기반 앱은 UIA ClassName에 HTML class가 들어온다. 아이콘 클래스에서 이름을 추론한다.
const ICON_CLASS = /(?:^|\s)(?:codicon|lucide|icon|fa|bi|mdi|ti|ph)-([a-z0-9-]+)/i;
// 사람이 읽을 수 없는 자동화 ID(숫자, GUID, 해시)는 이름표로 쓰지 않는다.
const readableId = (s) => !!s && !/^[\d.\-:]+$/.test(s) && !/^[0-9a-f-]{16,}$/i.test(s) && s.length <= 40;
const humanize = (s) => s.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ").trim();

function descendantText(n, limit = 120) {
  let s = "";
  (function walk(x) {
    if (s.length > limit) return;
    const name = clean(x.n);
    if (x !== n && name && !looksLikeTypeName(name) && (x.t === "Text" || x.t === "Hyperlink")) { s += (s ? " " : "") + name; return; }
    for (const c of x.c ?? []) walk(c);
  })(n);
  return s.trim();
}

/** 버튼·목록 줄에 붙일 이름표. 이름 → 안쪽 글자 → 아이콘 클래스 → 자동화 ID 순으로 찾는다. 못 찾으면 "". */
export function textOf(n) {
  const name = clean(n.n);
  if (name && !looksLikeTypeName(name)) return name;
  const inner = descendantText(n);
  if (inner) return inner;
  const icon = ICON_CLASS.exec(n.cls ?? "");
  if (icon) return humanize(icon[1]);
  if (readableId(n.aid)) return humanize(n.aid);
  return "";
}

/** 공용 키 시트: 어떤 앱에서든 키보드로 할 수 있는 일은 여기서 할 수 있다. */
export function openKeySheet(sendKey) {
  const keys = [
    ["Esc", "Esc"], ["Tab", "Tab"], ["⇧Tab", "Shift+Tab"], ["Enter", "Enter"],
    ["←", "Left"], ["↑", "Up"], ["↓", "Down"], ["→", "Right"],
    ["⌫", "Backspace"], ["Del", "Delete"], ["PgUp", "PageUp"], ["PgDn", "PageDown"],
    ["전체 선택", "Ctrl+A"], ["복사", "Ctrl+C"], ["붙여넣기", "Ctrl+V"], ["실행 취소", "Ctrl+Z"],
    ["뒤로", "Alt+Left"], ["새로 고침", "F5"], ["찾기", "Ctrl+F"], ["창 닫기", "Ctrl+W"],
  ];
  const custom = h("input", { type: "text", placeholder: "예: Ctrl+Shift+T", autocomplete: "off", autocapitalize: "off", spellcheck: "false" });
  openSheet({
    title: "키 보내기",
    body: [
      h("p", { class: "sheet-note" }, "PC의 이 창을 앞으로 가져와 키를 누릅니다."),
      h("div", { class: "keys" }, keys.map(([label, chord]) => h("button", { onclick: () => sendKey(chord) }, label))),
      h("form", { class: "field", style: "margin-top:14px", onsubmit: (e) => { e.preventDefault(); if (custom.value.trim()) sendKey(custom.value.trim()); } },
        custom, h("button", { class: "btn", type: "submit" }, "보내기")),
    ],
  });
}
