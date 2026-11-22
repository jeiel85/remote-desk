// 범용 재배치기(실험적): 앱별 규칙이 없는 창을 위치 정보로 영역을 나눠 휴대폰 배치로 다시 그린다.
//  - 왼쪽·오른쪽의 길쭉한 영역 → 서랍
//  - 창 맨 위 띠의 버튼 → 상단 메뉴
//  - 아래쪽 입력칸 → 하단 입력 막대
//  - 나머지 → 트리 순서대로 한 줄 흐름
import { h, flatten, has, rect, textOf, openSheet, closeSheet } from "./ui.js";

const PRESS = ["invoke", "toggle", "select", "expand", "default"];
const ROW_TYPES = new Set(["ListItem", "TreeItem", "DataItem", "MenuItem", "TabItem", "RadioButton", "CheckBox"]);
const BUTTON_TYPES = new Set(["Button", "SplitButton", "Hyperlink", "ComboBox", "MenuItem"]);
const CAPTION_TYPES = new Set(["List", "Tree", "ToolBar", "Tab", "Group", "StatusBar", "Menu", "DataGrid", "Table", "Header"]);
const CHROME_AIDS = new Set(["Minimize-Restore", "Maximize-Restore", "Close"]);

const pressable = (n) => PRESS.some((a) => has(n, a));
const editable = (n) => n.t === "Edit" && !n.s?.ro && !n.s?.dis;
const isUnit = (n) => editable(n) || (pressable(n) && (ROW_TYPES.has(n.t) || BUTTON_TYPES.has(n.t) || !n.c));

function isChrome(n) {
  return n.t === "TitleBar" || CHROME_AIDS.has(n.aid) || n.cls === "WinCaptionButton" || n.cls === "WinCaptionButtonContainer"
    || n.cls === "Intermediate D3D Window" || (n.t === "MenuBar" && n.parent?.t === "TitleBar");
}

function countUnits(n) {
  let k = 0;
  (function walk(x) { if (isUnit(x)) { k++; return; } for (const c of x.c ?? []) walk(c); })(n);
  return k;
}

export function renderGeneric(root, ctx) {
  const all = flatten(root);
  const W = rect(root);
  const valid = W.w > 0 && W.h > 0;
  const region = new Map(); // 노드 → "left" | "right" | "top" | "composer"

  const mark = (n, name) => { for (const x of flatten(n)) if (!region.has(x)) region.set(x, name); };

  if (valid) {
    // 1) 옆 서랍: 창 높이의 절반 넘게 걸친 좁은 세로 영역 중 가장 바깥 것
    const sideOf = (n) => {
      if (n === root || !n.c || isChrome(n)) return null;
      const r = rect(n);
      if (r.w < 120 || r.w > W.w * 0.36 || r.h < W.h * 0.5) return null;
      if (r.x - W.x < W.w * 0.06 + 16) return "left";
      if (W.r - r.r < W.w * 0.06 + 16) return "right";
      return null;
    };
    for (const n of all) {
      if (region.has(n)) continue;
      const side = sideOf(n);
      if (side && countUnits(n) >= 3) mark(n, side);
    }
    // 2) 하단 입력 막대: 창 아래쪽 절반의 가장 큰 입력칸 하나와, 그 줄에 있는 버튼들
    const composer = all
      .filter((n) => editable(n) && !region.has(n) && rect(n).cy > W.y + W.h * 0.55)
      .sort((a, b) => rect(b).w * rect(b).h - rect(a).w * rect(a).h)[0];
    if (composer) {
      region.set(composer, "composer");
      const cr = rect(composer);
      for (const n of all) {
        if (region.has(n) || !isUnit(n)) continue;
        const r = rect(n);
        if (r.y >= cr.y - 90 && r.b <= W.b + 4 && r.x >= cr.x - 60 && r.r <= cr.r + 200) region.set(n, "composer");
      }
    }
    // 3) 상단 메뉴: 창 맨 위 띠에 있는 버튼
    const topH = Math.min(Math.max(W.h * 0.11, 56), 120);
    for (const n of all) {
      if (region.has(n) || !isUnit(n) || isChrome(n)) continue;
      const r = rect(n);
      if (r.w > 0 && r.b <= W.y + topH) region.set(n, "top");
    }
  }

  const composerNode = all.find((n) => region.get(n) === "composer" && editable(n));
  const composerTools = all.filter((n) => region.get(n) === "composer" && n !== composerNode && isUnit(n));
  const topUnits = all.filter((n) => region.get(n) === "top" && isUnit(n));
  const left = all.find((n) => region.get(n) === "left" && region.get(n.parent) !== "left");
  const right = all.find((n) => region.get(n) === "right" && region.get(n.parent) !== "right");

  const stream = (start, allowed) => {
    const out = [];
    emit(start, out, ctx, (n) => n === start || allowed(region.get(n)), root.n);
    return groupChips(out);
  };

  const drawer = (node, title) => () => openSheet({ title, drawer: true, body: stream(node, (r) => r !== undefined) });
  const topSheet = () => openSheet({
    title: "상단 메뉴",
    body: topUnits.map((n) => h("button", { class: "row", onclick: () => { closeSheet(); ctx.act("default", n); } },
      h("span", { class: "txt" }, h("span", { class: "t1" }, textOf(n) || "이름 없는 버튼"), h("span", { class: "t2" }, n.t)))),
  });

  const bar = ctx.bar({
    title: root.n || "창",
    sub: "범용 재배치 · 실험적",
    menu: left ? drawer(left, "왼쪽 영역") : null,
    extra: [
      right && h("button", { class: "icon-btn", "aria-label": "오른쪽 영역", onclick: drawer(right, "오른쪽 영역") }, "▤"),
      topUnits.length > 0 && h("button", { class: "icon-btn", "aria-label": "상단 메뉴", onclick: topSheet }, "⋯"),
    ],
  });

  const body = stream(root, (r) => r === undefined);
  const main = h("main", {}, body.length ? body : h("div", { class: "empty" }, h("b", {}, "다시 그릴 내용이 없습니다"), "이 창은 UI 정보를 거의 내놓지 않습니다."));

  let dock;
  if (composerNode) {
    const ta = h("textarea", { rows: 1, placeholder: composerNode.n || "입력", oninput: () => { ta.style.height = "auto"; ta.style.height = `${ta.scrollHeight}px`; } });
    dock = h("div", {},
      h("div", { class: "dock", style: "flex-direction:column;align-items:stretch" },
        composerTools.length > 0 && h("div", { class: "chips" }, composerTools.map((n) => unitButton(n, ctx))),
        h("form", {
          class: "field", style: "margin:0",
          onsubmit: async (e) => { e.preventDefault(); if (!ta.value.trim()) return; if (await ctx.act("type", composerNode, { value: ta.value, replace: true, submit: true })) ta.value = ""; },
        }, ta, h("button", { class: "btn", type: "submit" }, "보내기"),
        h("button", { class: "btn ghost", type: "button", "aria-label": "키 보내기", onclick: ctx.keys }, "⌨"))));
  } else {
    dock = h("nav", { class: "dock" },
      left && h("button", { class: "dock-btn", onclick: drawer(left, "왼쪽 영역") }, h("b", {}, "☰"), "왼쪽 영역"),
      h("button", { class: "dock-btn", onclick: ctx.keys }, h("b", {}, "⌨"), "키"));
  }
  return { bar, main, dock };
}

function unitButton(n, ctx) {
  const label = textOf(n);
  const exp = n.s?.exp;
  return h("button", {
    class: `chip${!label ? " unnamed" : ""}${n.s?.tog === 1 || n.s?.sel ? " on" : ""}`,
    disabled: n.s?.dis,
    onclick: () => ctx.act("default", n),
  }, label || "이름 없는 버튼", exp === 0 ? " ▾" : exp === 1 ? " ▴" : "");
}

function emit(n, out, ctx, inRegion, windowTitle) {
  if (!inRegion(n) || isChrome(n)) return;
  const label = n.n?.trim();

  if (editable(n)) {
    const input = h("input", { type: "text", value: n.v ?? "", placeholder: label || "입력", autocomplete: "off" });
    out.push(h("form", { class: "field", onsubmit: (e) => { e.preventDefault(); ctx.act("type", n, { value: input.value, replace: true, submit: true }); } },
      input, h("button", { class: "btn", type: "submit" }, "입력")));
    return;
  }
  if (pressable(n) && (ROW_TYPES.has(n.t) || (n.t === "MenuItem"))) {
    const text = textOf(n);
    const sub = [n.v && n.v !== text ? n.v : null].filter(Boolean).join(" · ");
    const isToggle = n.t === "CheckBox" || (has(n, "toggle") && !has(n, "invoke"));
    out.push(h("button", { class: `row${n.s?.sel ? " sel" : ""}`, disabled: n.s?.dis, onclick: () => ctx.act(isToggle ? "toggle" : "default", n) },
      h("span", { class: "txt" }, h("span", { class: "t1" }, text || n.t), sub && h("span", { class: "t2" }, sub)),
      isToggle ? h("span", { class: `switch${n.s?.tog === 1 ? " on" : ""}` }) : h("span", { class: "chev" }, "›")));
    out.at(-1).dataset.kind = "row";
    return;
  }
  if (pressable(n) && (BUTTON_TYPES.has(n.t) || !n.c)) {
    const b = unitButton(n, ctx);
    b.dataset.kind = "btn";
    out.push(b);
    return;
  }
  if (n.t === "Text" && !n.c) {
    if (label) out.push(para([label], n));
    return;
  }
  if (n.t === "Image") return;
  if (n.c?.length) {
    if (isInline(n)) {
      const p = inlinePara(n, ctx);
      if (p) out.push(p);
      return;
    }
    const inner = [];
    for (const c of n.c) emit(c, inner, ctx, inRegion, windowTitle);
    if (!inner.length) return;
    const caption = CAPTION_TYPES.has(n.t) && label && label !== windowTitle && label.length <= 40 && inner[0]?.textContent?.trim() !== label ? label : null;
    if (caption) out.push(h("p", { class: "group-cap" }, caption));
    if (n.t === "List" || n.t === "Tree" || n.t === "Menu") {
      const rows = inner.filter((x) => x.dataset?.kind === "row");
      if (rows.length === inner.length) { out.push(h("div", { class: "list" }, inner)); return; }
    }
    out.push(...inner);
    return;
  }
  if (label && n.t !== "Pane" && n.t !== "Group") out.push(para([label], n));
}

function isInline(n) {
  let texts = 0, ok = true, count = 0;
  (function walk(x) {
    if (!ok) return;
    if (++count > 80) { ok = false; return; }
    if (x !== n) {
      if (x.t === "Text") { if (x.n) texts++; }
      else if (x.t === "Hyperlink") { /* 문단 안 링크는 허용 */ }
      else if ((x.t === "Group" || x.t === "Custom" || x.t === "Pane") && !pressable(x)) { /* 감싸개 */ }
      else { ok = false; return; }
    }
    for (const c of x.c ?? []) walk(c);
  })(n);
  return ok && texts > 0;
}

function inlinePara(n, ctx) {
  const parts = [];
  (function walk(x) {
    if (x !== n && x.t === "Hyperlink") {
      parts.push(h("button", { class: "link", onclick: () => ctx.act("default", x) }, textOf(x) || "링크"));
      return;
    }
    if (x !== n && x.t === "Text" && x.n) { parts.push(x.n); return; }
    for (const c of x.c ?? []) walk(c);
  })(n);
  return parts.length ? para(parts, n) : null;
}

function para(parts, n) {
  const heading = /제목|heading/i.test(n.lt ?? "");
  const p = h("p", { class: `para${heading ? " h" : ""}` }, parts);
  p.dataset.kind = "text";
  return p;
}

/** 연달아 나오는 버튼을 칩 한 줄로 묶는다. */
function groupChips(blocks) {
  const out = [];
  let run = [];
  const flush = () => {
    if (!run.length) return;
    out.push(h("div", { class: "chips wrap" }, run));
    run = [];
  };
  for (const b of blocks) {
    if (b.dataset?.kind === "btn") run.push(b);
    else { flush(); out.push(b); }
  }
  flush();
  return out;
}
