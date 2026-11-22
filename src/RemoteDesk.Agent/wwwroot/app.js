// remote-desk 휴대폰 화면: 창 목록 → 창 하나를 골라 휴대폰 배치로 다시 그리고, 탭·입력을 PC로 돌려보낸다.
import { h, api, AuthError, loadToken, toast, openKeySheet, openSheetTitle } from "./ui.js";
import { isExplorer, renderExplorer } from "./explorer.js";
import { renderGeneric } from "./generic.js";

const POLL_MS = 1500;
const app = document.getElementById("app");

let current = null;      // { hwnd, title, process }
let snapshot = null;     // 마지막으로 받은 트리
let pollTimer = 0;
let pollSeq = 0;
let liveDot = null;
let sheetRefresher = null; // 열린 서랍이 새 트리로 다시 그려지도록 등록한 함수

if (!loadToken()) {
  showNoToken();
} else {
  window.addEventListener("hashchange", route);
  route();
}

function route() {
  stopPolling();
  const m = /^#w=(\d+)$/.exec(location.hash);
  if (m) openWindow(Number(m[1]));
  else showWindowList();
}

function showNoToken(message) {
  app.replaceChildren(h("div", { class: "empty", style: "padding-top:20vh" },
    h("b", {}, "PC 에이전트의 주소로 열어 주세요"),
    message ?? "PC에서 remote-desk 에이전트를 실행하면 나오는 주소(또는 QR)에 접근 토큰이 들어 있습니다."));
}

function handleError(err) {
  if (err instanceof AuthError) {
    stopPolling();
    showNoToken("접근 토큰이 맞지 않습니다. 에이전트를 다시 실행했다면 새 주소로 여세요.");
    return true;
  }
  return false;
}

// ---------- 창 목록 ----------
const BADGE_COLORS = ["#4B2EF0", "#0F7B6C", "#C2410C", "#2563EB", "#9333EA", "#B45309", "#0E7490"];
const badgeColor = (s) => BADGE_COLORS[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % BADGE_COLORS.length];

async function showWindowList() {
  current = null;
  snapshot = null;
  document.title = "remote-desk";
  const refreshBtn = h("button", { class: "icon-btn", "aria-label": "새로 고침", onclick: showWindowList }, "⟳");
  const bar = h("header", { class: "bar" }, h("h1", { style: "margin-left:12px" }, "PC 창", h("small", {}, "remote-desk")), refreshBtn);
  app.replaceChildren(bar, h("main", {}, h("p", { class: "empty" }, "창 목록을 읽는 중…")));
  try {
    const wins = await api("/api/windows");
    const explorer = wins.filter((w) => w.process.toLowerCase() === "explorer");
    const others = wins.filter((w) => w.process.toLowerCase() !== "explorer");
    const card = (w, supported) => h("button", { class: "win", onclick: () => { location.hash = `#w=${w.hwnd}`; } },
      h("span", { class: "badge", style: `background:${badgeColor(w.process)}`, "aria-hidden": "true" }, (w.process[0] ?? "?").toUpperCase()),
      h("span", { class: "meta" }, h("b", {}, w.title), h("span", {}, w.process + (w.minimized ? " · 최소화됨" : ""))),
      h("span", { class: `tag ${supported ? "ok" : "exp"}` }, supported ? "휴대폰용" : "실험적"));
    app.replaceChildren(bar, h("main", {},
      h("p", { class: "section-label" }, "휴대폰용 화면"),
      explorer.length ? explorer.map((w) => card(w, true)) : h("p", { class: "status", style: "text-align:left;margin:0 4px 8px" }, "열린 파일 탐색기 창이 없습니다. PC에서 탐색기를 열고 새로 고침하세요."),
      others.length > 0 && h("p", { class: "section-label" }, "범용 재배치 (실험적)"),
      others.map((w) => card(w, false))));
  } catch (err) {
    if (handleError(err)) return;
    app.replaceChildren(bar, h("main", {}, h("div", { class: "empty" }, h("b", {}, "PC 에이전트에 연결하지 못했습니다"), err.message)));
  }
}

// ---------- 창 하나 ----------
function openWindow(hwnd) {
  current = { hwnd };
  snapshot = null;
  app.replaceChildren(h("header", { class: "bar" }, backButton(), h("h1", {}, "창을 읽는 중…")), h("main", {}, h("p", { class: "empty" }, "UI 트리를 읽는 중…")));
  poll(true);
}

function backButton() {
  return h("button", { class: "icon-btn", "aria-label": "창 목록으로", onclick: () => { location.hash = ""; } }, "‹");
}

function stopPolling() {
  clearTimeout(pollTimer);
  pollSeq++;
  sheetRefresher = null;
}

async function poll(first = false) {
  clearTimeout(pollTimer);
  if (!current) return;
  const seq = ++pollSeq;
  const hwnd = current.hwnd;
  try {
    const since = snapshot ? `?since=${snapshot.hash}` : "";
    const data = await api(`/api/windows/${hwnd}/tree${since}`);
    if (seq !== pollSeq || current?.hwnd !== hwnd) return;
    liveDot?.classList.remove("err");
    liveDot?.classList.add("on");
    if (data) {
      if (data.restored) toast("최소화된 창을 PC에서 복원했습니다");
      snapshot = data;
      render();
    }
  } catch (err) {
    if (handleError(err)) return;
    if (seq !== pollSeq) return;
    if (err.status === 404) {
      toast("PC에서 창이 닫혔습니다", true);
      location.hash = "";
      return;
    }
    liveDot?.classList.add("err");
    if (first) app.replaceChildren(h("header", { class: "bar" }, backButton(), h("h1", {}, "연결 실패")), h("main", {}, h("div", { class: "empty" }, h("b", {}, "창을 읽지 못했습니다"), err.message)));
  }
  if (seq === pollSeq) pollTimer = setTimeout(() => poll(), POLL_MS);
}

/** 동작 직후에는 PC 화면이 바뀌므로 잠깐 뒤에 바로 다시 읽는다. */
function refreshSoon() {
  setTimeout(() => poll(), 250);
}

function render() {
  // 입력 중인 칸이 있으면 다시 그리지 않는다(글자가 날아가지 않게). 입력을 마치면 다음 주기에 반영된다.
  const active = document.activeElement;
  if (active && app.contains(active) && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) return;

  const root = snapshot.root;
  document.title = `${root.n ?? "창"} · remote-desk`;
  const y = window.scrollY;
  const view = (isExplorer(root) ? renderExplorer : renderGeneric)(root, ctx);
  app.replaceChildren(view.bar, view.main, view.dock ?? "");
  window.scrollTo(0, y);
  if (sheetRefresher && openSheetTitle() === sheetRefresher.title) sheetRefresher.fn(root);
}

const ctx = {
  toast,
  bar({ title, sub, menu, extra = [] }) {
    liveDot = h("span", { class: "live on", title: "PC와 연결됨", "aria-label": "PC와 연결됨" });
    return h("header", { class: "bar" },
      backButton(),
      menu && h("button", { class: "icon-btn", "aria-label": "메뉴", onclick: menu }, "☰"),
      h("h1", {}, title, sub && h("small", {}, sub)),
      extra, liveDot);
  },
  /** 동작을 PC로 보낸다. 성공하면 true. */
  async act(action, node, extra = {}, { quiet = false } = {}) {
    if (!current) return false;
    try {
      const res = await api(`/api/windows/${current.hwnd}/act`, { method: "POST", body: { action, id: node?.id ?? null, ...extra } });
      if (res?.pending) toast("PC에서 처리 중입니다. PC 화면에 확인 창이 떴을 수 있습니다");
      else if (!quiet && action !== "default" && action !== "invoke" && action !== "select" && action !== "type") toast("보냈습니다");
      refreshSoon();
      return true;
    } catch (err) {
      if (handleError(err)) return false;
      toast(err.message, true);
      refreshSoon();
      return false;
    }
  },
  keys() {
    openKeySheet(async (chord) => { if (await ctx.act("key", null, { value: chord }, { quiet: true })) toast(`${chord} 보냄`); });
  },
  scrollTop() { window.scrollTo({ top: 0 }); },
  /** 제목이 title인 시트가 열려 있는 동안, 새 트리가 오면 fn(root)으로 다시 그린다. */
  keepSheetFresh(title, fn) { sheetRefresher = { title, fn }; },
};
