// 에이전트·채팅 앱 전용 배치 (Claude 데스크톱, Codex 등 ProseMirror 입력칸을 쓰는 웹 기반 앱)
//  - 대화: 화면에 안 보이는 차례 표식("입력 내용:", "Claude 응답:", "내가 한 말:", "ChatGPT 답변:")으로 말풍선을 나눈다
//  - 세션 목록: 왼쪽 사이드바에서 폭 전체를 쓰는 줄만 골라 서랍에 넣는다
//  - 보내기: 입력칸에 UIA SetValue로 글을 넣고 보내기 버튼을 누른다. PC 창을 앞으로 가져오지 않는다
import { h, flatten, has, rect, textOf, clean, openSheet, closeSheet, submitDraft, sleep } from "./ui.js";

const USER_MARK = /^(입력 내용|내가 한 말|You said|User input)\s*[:：]/i;
const ASSISTANT_MARK = /^(Claude 응답|Claude responded|ChatGPT 답변|ChatGPT said|Assistant)\s*[:：]/i;
const TRANSCRIPT_NAME = /^(채팅 메시지|Chat messages|대화|Conversation|Messages)$/i;
const SEND_NAME = /^(보내기|전송|메시지 보내기|Send|Send message|Submit)$/i;
const STOP_NAME = /^(중지|응답 중지|Stop|Stop generating|Stop response)$/i;
const LOADER_NAME = /(이전 메시지 불러오기|나머지 부분 불러오기|Load (earlier|more))/i;
// 키보드 사용자용 안내처럼 휴대폰에서는 의미 없는 글
const KEYBOARD_HINT = /(화살표 키를 사용하여|arrow keys to)/i;
const TIME_TEXT = /^((오전|오후)\s?\d{1,2}:\d{2}|\d{1,2}:\d{2}(\s?[AP]M)?|\d+\s?(초|분|시간|일)\s?전|어제|방금)$/i;
// 메시지마다 붙는 작업 중 휴대폰에서 쓸 만한 것만 남긴다
const TURN_ACTION = /^(복사|메시지 복사|편집|메시지 편집|Copy|Edit|다시 시도|Retry)$/i;

const isSrOnly = (n) => /(^|\s)sr-only(\s|$)/.test(n.cls ?? "");
const isComposer = (n) => n.t === "Edit" && /ProseMirror/.test(n.cls ?? "") && has(n, "value");

/** 이 배치를 쓸 창인가: ProseMirror 입력칸과 대화 영역이 함께 있는 창 */
export function isChat(root) {
  const all = flatten(root);
  return all.some(isComposer) && !!findTranscript(all);
}

export function findTranscript(all) {
  return all.find((n) => (n.t === "Group" || n.t === "Pane") && TRANSCRIPT_NAME.test(n.n ?? ""))
    ?? all.find((n) => /thread-scroll-container/.test(n.cls ?? ""));
}

/** 앱 문서 범위: 입력칸을 품은 가장 안쪽 Document. Claude 창 안의 브라우저 패널 같은 다른 문서를 빼기 위해서다. */
function appScope(root, composer) {
  let p = composer.parent;
  while (p && p !== root && p.t !== "Document") p = p.parent;
  return p ?? root;
}

function findSidebar(scope) {
  const S = rect(scope);
  return flatten(scope).find((n) => {
    if (n === scope || !n.c || (n.t !== "Group" && n.t !== "Pane")) return false;
    const r = rect(n);
    const leftish = r.x - S.x < S.w * 0.08 + 80;
    const shape = r.w >= 150 && r.w <= S.w * 0.36 && r.h >= S.h * 0.5;
    const named = /사이드바|sidebar|navigation|홈|탐색/i.test(`${n.n ?? ""} ${n.cls ?? ""}`);
    return leftish && shape && named;
  });
}

/** 대화 영역을 순서대로 훑어 말풍선 목록으로 만든다. (저장된 트리로 검증할 수 있게 내보낸다) */
export function parseTurns(transcript) {
  const turns = [];
  const loaders = [];
  let cur = null;
  const start = (role) => { cur = { role, blocks: [], actions: [], meta: [], activity: [] }; turns.push(cur); };
  // 첫 차례 표식 앞의 내용(세션 시작 위치 같은 안내)은 말풍선이 아니라 안내 줄로 둔다
  const ensure = () => { if (!cur) start("info"); return cur; };
  const C = rect(transcript);

  (function walk(n) {
    if (n !== transcript) {
      const name = clean(n.n);
      if (isSrOnly(n)) {
        if (USER_MARK.test(name)) start("user");
        else if (ASSISTANT_MARK.test(name)) start("assistant");
        else if (n.t === "Button" && LOADER_NAME.test(name)) loaders.push(n);
        return;
      }
      if (n.t === "StatusBar" || n.t === "Image") return;
      if (n.t === "Button" && LOADER_NAME.test(name)) { loaders.push(n); return; }

      // 도구 실행·생각 같은 진행 상태 줄 (Claude: group/status)
      if (/group\/status(\s|$)/.test(n.cls ?? "") || (n.t === "Button" && has(n, "expand") && name.length > 14 && !name.includes("열기"))) {
        const label = n.t === "Button" ? name : clean(flatten(n).find((x) => x.t === "StatusBar")?.c?.[0]?.n) || textOf(n);
        const toggle = n.t === "Button" ? n : flatten(n).find((x) => x.t === "Button" && has(x, "expand"));
        if (label) ensure().activity.push({ label, node: toggle });
        return;
      }
      if (n.t === "ToolBar") {
        for (const x of flatten(n)) {
          const xn = clean(x.n);
          if (x.t === "Button" && TURN_ACTION.test(xn)) ensure().actions.push({ label: xn, node: x });
          else if (x.t === "Text" && TIME_TEXT.test(xn)) ensure().meta.push(xn);
        }
        return;
      }
      if (n.t === "List") {
        const items = (n.c ?? []).filter((x) => x.t === "ListItem").map((x) => textOf(x)).filter(Boolean);
        if (items.length) { ensure().blocks.push({ kind: "list", items }); return; }
      }
      if (n.t === "Text" && name && !n.c?.some((x) => x.t === "Text")) {
        if (TIME_TEXT.test(name)) { ensure().meta.push(name); return; }
        if (KEYBOARD_HINT.test(name)) return;
        // 표식이 앞 글자와 한 덩어리로 노출되는 앱도 있다("내가 한 말:안녕하세요"). 표식을 떼고 차례를 바꾼다.
        let text = n.n ?? "";
        const mark = text.match(USER_MARK) ?? text.match(ASSISTANT_MARK);
        if (mark) {
          start(USER_MARK.test(text) ? "user" : "assistant");
          text = text.slice(mark[0].length).trimStart();
          if (!text) return;
        }
        ensure().blocks.push({ kind: "run", text, r: rect(n) });
        return;
      }
      if ((n.t === "Button" || n.t === "Hyperlink") && name) {
        if (TURN_ACTION.test(name)) { ensure().actions.push({ label: name, node: n }); return; }
        if (/응답 평가|소리 내어 읽기|추가 작업|피드백 보내기|여기서 포크|여기로 되감기/.test(name)) return;
        ensure().blocks.push({ kind: "button", label: name, node: n });
        return;
      }
    }
    for (const c of n.c ?? []) walk(c);
  })(transcript);

  // 표식이 없는 앱: 대화 영역 오른쪽에서 시작하는 글을 사용자 말풍선으로 본다
  if (!turns.some((t) => t.role === "user")) {
    for (const t of turns) {
      const runs = t.blocks.filter((b) => b.kind === "run");
      if (runs.length && runs.every((b) => b.r.x > C.x + C.w * 0.45)) t.role = "user";
    }
  }
  for (const t of turns) t.paras = toParagraphs(t.blocks, t.role === "user");
  return { turns: turns.filter((t) => t.paras.length || t.activity.length), loaders };
}

/** 글 조각을 화면 위치로 문단으로 묶는다: 같은 줄이거나 줄바꿈된 이어짐이면 붙이고, 왼쪽 끝에서 새로 시작하면 새 문단. */
function toParagraphs(blocks, lineIsParagraph = false) {
  const paras = [];
  let cur = null;
  let left = Infinity;
  for (const b of blocks) {
    if (b.kind !== "run") { cur = null; paras.push(b); continue; }
    const r = b.r;
    const sameLine = cur && Math.abs(r.y - cur.lastY) < 6;
    // 사용자 말풍선은 오른쪽 정렬이라 왼쪽 끝으로 판단할 수 없다. 줄이 바뀌면 새 문단으로 본다.
    const newLineAtLeft = cur && r.y > cur.lastY + 4 && (lineIsParagraph || r.x <= left + 8);
    if (!cur || (!sameLine && newLineAtLeft)) {
      cur = { kind: "para", text: "", lastY: r.y };
      left = r.x;
      paras.push(cur);
    }
    cur.text += b.text;
    cur.lastY = r.y + Math.max(0, r.h - 22);
    left = Math.min(left, r.x);
  }
  for (const p of paras) if (p.kind === "para") p.text = p.text.replace(/[ \t]+\n/g, "\n").trim();
  return paras.filter((p) => p.kind !== "para" || p.text);
}

export function renderChat(root, ctx) {
  const all = flatten(root);
  const composer = all.filter(isComposer).sort((a, b) => rect(b).y - rect(a).y)[0];
  const scope = appScope(root, composer);
  const inScope = flatten(scope);
  const transcript = findTranscript(inScope) ?? findTranscript(all);
  const sidebar = findSidebar(scope);

  // 입력칸 주변 버튼: 보내기·중지와, 모델·권한·첨부 같은 도구
  let box = composer.parent;
  while (box && box !== scope && flatten(box).filter((n) => n.t === "Button").length < 3) box = box.parent;
  const boxButtons = box ? flatten(box).filter((n) => n.t === "Button" && clean(n.n)) : [];
  // 입력칸과 같은 가로 범위(조금 여유)에서, 세로로 가까운 버튼만 입력 막대 도구로 본다(사이드바 프로필 버튼 등 제외)
  const CR = rect(composer);
  const inComposerColumn = (n) => { const r = rect(n); return r.cx >= CR.x - 80 && r.cx <= CR.r + 120 && Math.abs(r.cy - CR.cy) < 120; };
  const nearby = inScope.filter((n) => n.t === "Button" && clean(n.n) && inComposerColumn(n) && !(sidebar && flatten(sidebar).includes(n)));
  const pool = [...new Set([...boxButtons.filter(inComposerColumn), ...nearby])];
  const sendBtn = pool.find((n) => SEND_NAME.test(clean(n.n)));
  const stopBtn = pool.find((n) => STOP_NAME.test(clean(n.n)));
  const tools = pool.filter((n) => n !== sendBtn && n !== stopBtn
    && !/^(녹음|음성 입력|길게 눌러 녹음)/.test(clean(n.n))
    && !/(생각 중|실행 중|응답 중)/.test(clean(n.n))).slice(0, 6);

  const docTitle = clean(scope.n).replace(/\s[-–—]\s(Claude( Code)?|ChatGPT|Codex)$/i, "");
  const title = docTitle || clean(root.n) || "대화";
  const statusText = inScope.filter((n) => n.t === "Text" && /응답 중|생각 중|is responding|thinking/i.test(n.n ?? "")).map((n) => clean(n.n))[0];
  const newChat = sidebar && flatten(sidebar).find((n) => n.t === "Button" && /^(새 채팅|새로 만들기|새 세션|New chat|New session)$/i.test(clean(n.n)));

  const bar = ctx.bar({
    title,
    sub: stopBtn ? "응답하는 중…" : statusText || clean(root.n),
    menu: sidebar ? () => sessionDrawer(sidebar, ctx) : null,
    extra: [newChat && h("button", { class: "icon-btn", "aria-label": clean(newChat.n), onclick: () => ctx.act("invoke", newChat) }, "✎")],
  });

  const { turns, loaders } = transcript ? parseTurns(transcript) : { turns: [], loaders: [] };
  const main = h("main", { class: "chat" },
    loaders.map((l) => h("button", { class: "pager", onclick: () => ctx.act("invoke", l) }, `↑ ${clean(l.n)}`)),
    turns.length ? turns.map((t) => turnView(t, ctx)) : h("div", { class: "empty" }, h("b", {}, "대화가 비어 있습니다"), "아래에 메시지를 쓰면 PC 앱으로 보냅니다."),
    openMenus(scope, ctx));

  // 처음 열었을 때와, 맨 아래를 보고 있을 때 새 내용이 오면 맨 아래로 내린다
  const atBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 120;
  if (ctx.firstRender || atBottom) requestAnimationFrame(() => window.scrollTo(0, document.body.scrollHeight));

  const ta = h("textarea", { rows: 1, placeholder: clean(composer.n) || "메시지", enterkeyhint: "send",
    oninput: () => { ta.style.height = "auto"; ta.style.height = `${Math.min(ta.scrollHeight, 200)}px`; } });
  const submit = (e) => {
    e?.preventDefault();
    submitDraft(ta, ".dock textarea", (text) => sendMessage(ctx, composer, sendBtn, text));
  };
  const dock = h("div", { class: "dock", style: "flex-direction:column;align-items:stretch" },
    tools.length > 0 && h("div", { class: "chips" }, tools.map((n) =>
      h("button", { class: "chip", onclick: () => ctx.act("default", n) }, clean(n.n), has(n, "expand") ? " ▾" : ""))),
    h("form", { class: "field", style: "margin:0", onsubmit: submit },
      ta,
      stopBtn
        ? h("button", { class: "btn danger", type: "button", onclick: () => ctx.act("invoke", stopBtn) }, "중지")
        : h("button", { class: "btn", type: "submit" }, "보내기"),
      h("button", { class: "btn ghost", type: "button", "aria-label": "키 보내기", onclick: ctx.keys }, "⌨")));

  return { bar, main, dock };
}

/**
 * 메시지 보내기: 입력칸에 SetValue로 글을 넣고(ProseMirror 상태에 반영됨을 확인함) 보내기 버튼을 누른다.
 * 보내기 버튼은 글이 들어가야 켜지므로, 실패하면 잠깐 기다렸다 한 번 더 누른다.
 * 버튼이 눌려도 앱이 빈 입력으로 보고 무시할 수 있으므로, 마지막에 PC 입력칸이 비워졌는지 확인한다.
 */
async function sendMessage(ctx, composer, sendBtn, text) {
  if (!(await ctx.act("setValue", composer, { value: text }, { quiet: true }))) return false;
  let pressed;
  if (!sendBtn) {
    ctx.toast("보내기 버튼을 찾지 못해 Enter로 보냅니다");
    pressed = await ctx.act("key", composer, { value: "Enter" }, { quiet: true });
  } else {
    await sleep(250);
    pressed = await ctx.act("invoke", sendBtn, {}, { quiet: true, silentError: true });
    if (!pressed) {
      await sleep(600);
      pressed = await ctx.act("invoke", sendBtn, {}, { quiet: true });
    }
  }
  if (!pressed) return false;
  if (await stillInComposer(ctx, composer, text)) {
    ctx.toast("PC 앱이 메시지를 받지 않았습니다. PC 입력칸에 글이 그대로 남아 있으니 다시 보내 주세요", true);
    return false;
  }
  return true;
}

/**
 * 보낸 뒤에도 PC 입력칸에 보낸 글이 그대로 있는지. 앱은 보내면 입력칸을 비우므로, 잠깐씩 두 번 확인해
 * 끝까지 그대로면 전송되지 않은 것으로 본다. 입력칸을 다시 찾지 못하거나 읽지 못하면 판단하지 않는다(false).
 */
export async function stillInComposer(ctx, composer, text, waits = [800, 1200]) {
  for (const ms of waits) {
    await sleep(ms);
    const root = await ctx.readTree().catch(() => null);
    const now = root && flatten(root).find((n) => n.id === composer.id);
    if (!now || !sameComposerText(now.v ?? "", text)) return false;
  }
  return true;
}

// 에이전트는 값(v)을 2,000자에서 자르고 "…"를 붙여 보낸다(UiaService.Str). 잘린 값이면 앞부분이 같은지로 본다.
const VALUE_MAX = 2000;
function sameComposerText(v, text) {
  if (v.trim() === text.trim()) return true;
  return v.length >= VALUE_MAX && v.endsWith("…") && text.length > VALUE_MAX - 1 && text.startsWith(v.slice(0, -1));
}

function turnView(t, ctx) {
  const body = t.paras.map((p) =>
    p.kind === "para" ? h("p", {}, p.text)
      : p.kind === "list" ? h("ul", {}, p.items.map((i) => h("li", {}, i)))
        : h("button", { class: "chip attach", onclick: () => ctx.act("default", p.node) }, p.label));
  return h("section", { class: `turn ${t.role}` },
    t.activity.length > 0 && h("div", { class: "activity" }, t.activity.map((a) =>
      h("button", { class: "act-line", disabled: !a.node, onclick: () => a.node && ctx.act("default", a.node) }, "⚙ ", a.label))),
    body.length > 0 && h("div", { class: "bubble" }, body),
    (t.actions.length > 0 || t.meta.length > 0) && h("div", { class: "turn-foot" },
      t.meta.slice(0, 1).map((m) => h("span", {}, m)),
      t.actions.slice(0, 3).map((a) => h("button", { class: "mini", onclick: () => ctx.act("invoke", a.node).then((ok) => ok && /복사|Copy/i.test(a.label) && ctx.toast("PC 클립보드에 복사했습니다")) }, a.label))));
}

/** 앱에서 열린 팝업 메뉴(모델 선택 등)를 입력 막대 위에 띄운다. */
function openMenus(scope, ctx) {
  const menus = flatten(scope).filter((n) => (n.t === "Menu" || (n.t === "List" && /listbox|menu/i.test(n.cls ?? ""))) && rect(n).w > 0);
  const items = menus.flatMap((m) => flatten(m).filter((x) => (x.t === "MenuItem" || x.t === "ListItem" || x.t === "RadioButton" || x.t === "CheckBox") && textOf(x)));
  if (!items.length) return null;
  return h("div", { class: "popup" },
    h("p", { class: "group-cap", style: "margin-top:0" }, "열린 메뉴"),
    h("div", { class: "list" }, items.map((x) =>
      h("button", { class: `row${x.s?.sel || x.s?.tog === 1 ? " sel" : ""}`, onclick: () => ctx.act("default", x) },
        h("span", { class: "txt" }, h("span", { class: "t1" }, textOf(x)))))),
    h("button", { class: "pager", onclick: () => ctx.act("key", null, { value: "Esc" }) }, "메뉴 닫기 (Esc)"));
}

/** 세션 서랍: 사이드바에서 폭 전체를 쓰는 줄(세션·프로젝트·주요 메뉴)만 고른다. 줄마다 붙은 작은 아이콘 버튼은 뺀다. */
function sessionDrawer(sidebar, ctx) {
  ctx.keepSheetFresh("세션", (root) => {
    const composer = flatten(root).filter(isComposer).sort((a, b) => rect(b).y - rect(a).y)[0];
    const fresh = composer && findSidebar(appScope(root, composer));
    if (fresh) sessionDrawer(fresh, ctx);
  });
  const S = rect(sidebar);
  const rows = flatten(sidebar).filter((n) => {
    if (n.t !== "Button" || !textOf(n)) return false;
    if (!(has(n, "invoke") || has(n, "expand"))) return false;
    return rect(n).w >= S.w * 0.6;
  });
  openSheet({
    title: "세션",
    drawer: true,
    body: h("div", {}, rows.map((n) => {
      const isSection = has(n, "expand") && !has(n, "invoke");
      const label = textOf(n);
      const running = /실행 중|running/i.test(label);
      const unread = /읽지 않은/.test(label);
      return h("button", {
        class: `row${isSection ? " section-row" : ""}`,
        onclick: async () => { if (!isSection) closeSheet(); await ctx.act("default", n); },
      },
        h("span", { class: "txt" },
          h("span", { class: "t1" }, label.replace(/\s*(실행 중|읽지 않은 응답)$/, "")),
          (running || unread) && h("span", { class: "t2" }, running ? "● 실행 중" : "● 읽지 않은 응답")),
        isSection ? h("span", { class: "chev" }, n.s?.exp === 1 ? "▾" : "▸") : null);
    })),
  });
}
