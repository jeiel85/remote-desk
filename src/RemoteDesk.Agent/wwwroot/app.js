// remote-desk 휴대폰 화면: 창 목록 → 창 하나를 골라 휴대폰 배치로 다시 그리고, 탭·입력을 PC로 돌려보낸다.
import { h, api, AuthError, loadToken, toast, openKeySheet, openSheetTitle } from "./ui.js";
import { isExplorer, renderExplorer } from "./explorer.js";
import { renderGeneric } from "./generic.js";
import { isTerminal, renderTerminal } from "./terminal.js";
import { isChat, renderChat } from "./chat.js";

const POLL_MS = 1500;
const app = document.getElementById("app");

let current = null;      // { hwnd, title, process }
let snapshot = null;     // 마지막으로 받은 트리
let pollTimer = 0;
let pollSeq = 0;
let liveDot = null;
let sheetRefresher = null; // 열린 서랍이 새 트리로 다시 그려지도록 등록한 함수
let renderedHwnd = null;   // 마지막으로 그린 창(처음 그리는지 판단용)
let truncatedNotice = null; // 요소가 너무 많아 잘렸다고 이미 알린 창

const access = await loadToken();
if (!access.ok) {
  showNoToken(access.error);
} else {
  window.addEventListener("hashchange", route);
  route();
}

function route() {
  stopPolling();
  const leaving = current?.hwnd;
  if (leaving && location.hash !== `#w=${leaving}`) releaseWindow(leaving);
  const m = /^#w=(\d+)$/.exec(location.hash);
  if (m) openWindow(Number(m[1]));
  else showWindowList();
}

/** 창에서 나갈 때 에이전트가 복원했던 최소화 창을 PC에서 다시 최소화하게 한다(실패해도 화면 흐름은 막지 않는다). */
function releaseWindow(hwnd, keepalive = false) {
  api(`/api/windows/${hwnd}/release`, { method: "POST", keepalive }).catch((err) => console.warn("창 되돌리기 실패", err));
}

window.addEventListener("pagehide", () => { if (current?.hwnd) releaseWindow(current.hwnd, true); });

function showNoToken(message) {
  app.replaceChildren(h("div", { class: "empty", style: "padding-top:20vh" },
    h("b", {}, "PC 에이전트의 주소로 열어 주세요"),
    message ?? "PC에서 remote-desk 에이전트를 실행하면 나오는 주소(또는 QR)로 여세요. 주소에 든 연결 코드는 한 번만 쓸 수 있습니다."));
}

function handleError(err) {
  if (err instanceof AuthError) {
    stopPolling();
    showNoToken("접근 토큰이 맞지 않습니다. 에이전트를 다시 실행했다면 PC 에이전트 창에 나온 새 주소(QR)로 여세요.");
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
    // 전용 배치가 있는 앱: 파일 탐색기(CabinetWClass 중 파일 목록이 있는 창), 터미널, Claude·Codex(채팅 배치)
    const DEDICATED = { explorer: "파일 탐색기", windowsterminal: "터미널", claude: "Claude", chatgpt: "Codex" };
    const dedicated = wins.filter((w) => DEDICATED[w.process.toLowerCase()] && !w.elevated);
    const others = wins.filter((w) => !dedicated.includes(w));
    const card = (w, supported) => h("button", { class: "win", onclick: () => { location.hash = `#w=${w.hwnd}`; } },
      h("span", { class: "badge", style: `background:${badgeColor(w.process)}`, "aria-hidden": "true" }, (w.process[0] ?? "?").toUpperCase()),
      h("span", { class: "meta" }, h("b", {}, w.title), h("span", {}, w.process + (w.minimized ? " · 최소화됨" : ""))),
      w.elevated
        ? h("span", { class: "tag exp", title: "관리자 권한 창은 일반 권한 에이전트가 읽거나 조작할 수 없습니다" }, "관리자 권한")
        : h("span", { class: `tag ${supported ? "ok" : "exp"}` }, supported ? "휴대폰용" : "실험적"));
    app.replaceChildren(bar, h("main", {},
      h("p", { class: "section-label" }, "휴대폰용 화면"),
      dedicated.length ? dedicated.map((w) => card(w, true)) : h("p", { class: "status", style: "text-align:left;margin:0 4px 8px" }, "열린 파일 탐색기·터미널 창이 없습니다. PC에서 열고 새로 고침하세요."),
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
      // 두 안내가 같은 트리에 함께 올 수 있다(최소화된 큰 창). 내용이 그대로면 다음부터는 204만 오므로 한 번에 알린다.
      const notices = [];
      if (data.restored) notices.push("최소화된 창을 PC에서 복원했습니다. 이 창에서 나가면 다시 최소화합니다");
      if (data.truncated && truncatedNotice !== hwnd) {
        truncatedNotice = hwnd;
        notices.push(`요소가 너무 많아 앞쪽 ${data.nodes}개만 보여 줍니다`);
      }
      if (notices.length) toast(notices.join(" · "));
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

// ---------- 쓰다 만 글자 지키기 ----------
// PC 화면이 바뀌면 휴대폰 화면을 통째로 다시 그린다. 사용자가 입력칸에 써 두고 아직 보내지 않은 글자는
// 다시 그린 뒤 같은 자리(같은 placeholder·name을 가진 칸)에 되돌려 놓는다.
app.addEventListener("input", (e) => {
  if (e.target.matches?.("input, textarea")) e.target.dataset.dirty = "1";
});

const draftKey = (el) => `${el.tagName}|${el.name || ""}|${el.placeholder || ""}|${el.className}`;

function saveDrafts() {
  const out = new Map();
  for (const el of app.querySelectorAll("input[data-dirty], textarea[data-dirty]")) out.set(draftKey(el), el.value);
  return out;
}

function restoreDrafts(drafts) {
  if (!drafts.size) return;
  for (const el of app.querySelectorAll("input, textarea")) {
    const key = draftKey(el);
    if (drafts.has(key)) {
      el.value = drafts.get(key);
      el.dataset.dirty = "1";
      drafts.delete(key);
    }
  }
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
  const drafts = saveDrafts();
  const renderer = isExplorer(root) ? renderExplorer : isTerminal(root) ? renderTerminal : isChat(root) ? renderChat : renderGeneric;
  ctx.firstRender = renderedHwnd !== current.hwnd;
  renderedHwnd = current.hwnd;
  const view = renderer(root, ctx);
  app.replaceChildren(view.bar, view.main, view.dock ?? "");
  restoreDrafts(drafts);
  if (!ctx.firstRender) window.scrollTo(0, y);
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
  async act(action, node, extra = {}, { quiet = false, silentError = false } = {}) {
    if (!current) return false;
    try {
      const res = await api(`/api/windows/${current.hwnd}/act`, { method: "POST", body: { action, id: node?.id ?? null, ...extra } });
      if (res?.pending) toast("PC에서 처리 중입니다. PC 화면에 확인 창이 떴을 수 있습니다");
      else if (!quiet && action !== "default" && action !== "invoke" && action !== "select" && action !== "type") toast("보냈습니다");
      refreshSoon();
      return true;
    } catch (err) {
      if (handleError(err)) return false;
      if (!silentError) toast(err.message, true);
      refreshSoon();
      return false;
    }
  },
  keys() {
    openKeySheet(async (chord) => { if (await ctx.act("key", null, { value: chord }, { quiet: true })) toast(`${chord} 보냄`); });
  },
  scrollTop() { window.scrollTo({ top: 0 }); },
  /** 지금 창의 트리를 바로 다시 읽어 root를 돌려준다(화면은 다시 그리지 않는다). */
  async readTree() {
    if (!current) return null;
    return (await api(`/api/windows/${current.hwnd}/tree`))?.root ?? null;
  },
  /** 제목이 title인 시트가 열려 있는 동안, 새 트리가 오면 fn(root)으로 다시 그린다. */
  keepSheetFresh(title, fn) { sheetRefresher = { title, fn }; },
};
