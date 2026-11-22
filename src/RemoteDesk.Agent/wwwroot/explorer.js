// 파일 탐색기 전용 배치: 탐색기가 내놓는 자동화 ID를 기준으로 휴대폰 파일 앱처럼 다시 그린다.
import { h, flatten, has, rect, askText, confirmSheet, openSheet, closeSheet, sleep, sent } from "./ui.js";

// 제어판도 같은 창 클래스(CabinetWClass)를 쓰므로, 파일 목록(UIItemsView)이 있을 때만 탐색기 배치를 쓴다.
export const isExplorer = (root) => root.cls === "CabinetWClass" && flatten(root).some((n) => n.cls === "UIItemsView");

const CELL = {
  name: "System.ItemNameDisplay",
  date: "System.DateModified",
  type: "System.ItemTypeText",
  size: "System.Size",
};

function cells(item) {
  const out = {};
  // 칸의 Name은 열 제목("크기")이고 실제 내용은 Value에 있다.
  for (const c of item.c ?? []) if (c.aid) out[c.aid] = c.v ?? "";
  return out;
}

function kindOf(item, cell) {
  const type = (cell[CELL.type] ?? "").toLowerCase();
  if (/폴더|folder/.test(type)) return "dir";
  if (/디스크|드라이브|drive|disk/.test(type) || /\([A-Z]:\)$/.test(item.n ?? "")) return "drive";
  if (!cell[CELL.type] && !cell[CELL.size] && !/\.[A-Za-z0-9]{1,5}$/.test(item.n ?? "")) return "dir";
  return "file";
}

function svgIcon(path) {
  const span = h("span", { "aria-hidden": "true" });
  span.innerHTML = `<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">${path}</svg>`;
  return span.firstChild;
}

const FOLDER = '<path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h3.6c.7 0 1.3.3 1.8.8L12.3 6.3h6.2A2.5 2.5 0 0 1 21 8.8v8.7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/>';
const DRIVE = '<path d="M4 14.5 6.3 6a2.5 2.5 0 0 1 2.4-2h6.6a2.5 2.5 0 0 1 2.4 2L20 14.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zm13.2 2.2a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4z"/>';

function fileIcon(item, kind) {
  if (kind === "dir") return h("span", { class: "ficon dir" }, svgIcon(FOLDER));
  if (kind === "drive") return h("span", { class: "ficon drive" }, svgIcon(DRIVE));
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(item.n ?? "");
  return h("span", { class: "ficon", "aria-hidden": "true" }, m ? m[1].toUpperCase() : "파일");
}

export function renderExplorer(root, ctx) {
  const all = flatten(root);
  const byAid = (aid) => all.find((n) => n.aid === aid);
  const editIn = (groupAid) => all.find((n) => n.t === "Edit" && n.parent?.aid === groupAid);

  const back = byAid("backButton");
  const fwd = byAid("forwardButton");
  const up = byAid("upButton");
  const refresh = byAid("refreshButton");
  const crumbs = all.filter((n) => n.cls === "FileExplorerExtensions.BreadcrumbBarItemControl");
  const address = editIn("PART_AutoSuggestBox");
  const search = editIn("FileExplorerSearchBox");
  const tree = all.find((n) => n.t === "Tree" && n.cls === "SysTreeView32");
  const itemsView = all.find((n) => n.cls === "UIItemsView");
  const tabs = all.filter((n) => n.t === "TabItem");
  const statusBar = all.find((n) => n.t === "StatusBar");
  // 탐색기는 선택·포커스된 항목을 스크롤 밖에서도 트리에 남겨 두므로, 목록 영역 안에 보이는 것만 화면 순서대로 쓴다.
  const view = itemsView ? rect(itemsView) : null;
  const items = all
    .filter((n) => n.t === "ListItem" && n.cls === "UIItem")
    .filter((n) => !view || view.h === 0 || (rect(n).cy >= view.y && rect(n).cy <= view.b))
    .sort((a, b) => rect(a).y - rect(b).y || rect(a).x - rect(b).x);

  const title = (root.n ?? "파일 탐색기").replace(/ - (파일 탐색기|File Explorer)$/, "");

  // ---- 동작 ----
  const openItem = (item) => ctx.act("invoke", item);
  const withSelection = async (item, chord, msg) => {
    if (!(await ctx.act("select", item, {}, { quiet: true }))) return;
    if (await ctx.act("key", item, { value: chord }, { quiet: true })) ctx.toast(msg);
  };
  const rename = async (item) => {
    const name = await askText({ title: "이름 바꾸기", value: item.n ?? "", okLabel: "바꾸기", note: "확장자까지 포함한 전체 이름입니다." });
    if (name === null || name.trim() === "" || name === item.n) return;
    if (!(await ctx.act("select", item, {}, { quiet: true }))) return;
    if (!(await ctx.act("key", item, { value: "F2" }, { quiet: true }))) return;
    await sleep(450);
    if (await ctx.act("type", null, { value: name, replace: true, submit: true }, { quiet: true })) ctx.toast("이름을 바꿨습니다");
  };
  const remove = async (item) => {
    const ok = await confirmSheet({ title: `'${item.n}' 삭제`, note: "PC의 휴지통으로 옮깁니다. PC 설정에 따라 PC 화면에 확인 창이 뜰 수 있습니다.", okLabel: "휴지통으로", danger: true });
    if (ok) await withSelection(item, "Delete", "휴지통으로 옮겼습니다");
  };
  const newFolder = async () => {
    const name = await askText({ title: "새 폴더", value: "새 폴더", okLabel: "만들기", note: `'${title}' 안에 만듭니다.` });
    if (name === null || name.trim() === "") return;
    if (!(await ctx.act("key", itemsView ?? null, { value: "Ctrl+Shift+N" }, { quiet: true }))) return;
    await sleep(700);
    if (await ctx.act("type", null, { value: name, replace: true, submit: true }, { quiet: true })) ctx.toast("폴더를 만들었습니다");
  };
  const paste = async () => {
    if (await ctx.act("key", itemsView ?? null, { value: "Ctrl+V" }, { quiet: true })) ctx.toast(`'${title}'에 붙여 넣었습니다`);
  };
  const goPath = async () => {
    if (!address) return ctx.toast("주소 표시줄을 찾지 못했습니다", true);
    const path = await askText({ title: "경로로 이동", value: "", okLabel: "이동", note: "예: D:\\Project 또는 %USERPROFILE%\\Downloads" });
    if (path?.trim()) await ctx.act("type", address, { value: path.trim(), replace: true, submit: true });
  };

  const itemSheet = (item, kind) => {
    const row = (label, fn, danger = false) =>
      h("button", { class: `row${danger ? " danger" : ""}`, onclick: () => { closeSheet(); fn(); } }, h("span", { class: "txt" }, h("span", { class: "t1" }, label)));
    openSheet({
      title: item.n ?? "항목",
      body: [
        row(kind === "file" ? "PC에서 열기" : "열기", () => openItem(item)),
        row("복사", () => withSelection(item, "Ctrl+C", "복사했습니다. 붙여 넣을 폴더에서 '붙여넣기'를 누르세요")),
        row("잘라내기", () => withSelection(item, "Ctrl+X", "잘라냈습니다. 옮길 폴더에서 '붙여넣기'를 누르세요")),
        row("이름 바꾸기", () => rename(item)),
        row("삭제", () => remove(item), true),
      ],
    });
  };

  // ---- 상단 막대 ----
  const bar = ctx.bar({ title, sub: "파일 탐색기", menu: tree ? () => navDrawer(tree, ctx) : null });

  // ---- 본문 ----
  const nav = h("div", { class: "nav-row" },
    [["‹", back, "뒤로"], ["›", fwd, "앞으로"], ["⤴", up, "상위 폴더"], ["⟳", refresh, "새로 고침"]].map(([icon, node, label]) =>
      h("button", { class: "icon-btn", "aria-label": label, disabled: !node || node.s?.dis, onclick: () => ctx.act("invoke", node) }, icon)),
  );
  const crumbRow = h("div", { class: "chips", "aria-label": "현재 경로" },
    crumbs.map((c) => h("button", { class: "chip crumb", onclick: () => ctx.act("invoke", c) }, c.n)),
    h("button", { class: "chip", "aria-label": "경로 입력", onclick: goPath }, "✎ 경로"));
  requestAnimationFrame(() => { crumbRow.scrollLeft = crumbRow.scrollWidth; });

  const searchInput = h("input", { type: "search", placeholder: search?.n?.trim() || "검색", value: search?.v ?? "", enterkeyhint: "search" });
  const searchForm = search && h("form", {
    class: "search",
    onsubmit: async (e) => {
      e.preventDefault();
      searchInput.blur();
      if (await ctx.act("type", search, { value: searchInput.value, replace: true, submit: true })) sent(searchInput);
    },
  }, searchInput);

  const tabRow = tabs.length > 1 && h("div", { class: "chips" },
    tabs.map((t) => h("button", { class: `chip${t.s?.sel ? " on" : ""}`, onclick: () => ctx.act("select", t) }, t.n || "탭")));

  // 항목을 이름 있는 묶음(내 PC의 '장치 및 드라이브' 등)별로 나눈다.
  const groups = new Map();
  for (const it of items) {
    let g = it.parent;
    while (g && g !== itemsView && !(g.t === "Group" && g.n)) g = g.parent;
    const key = g && g !== itemsView ? g.n : "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }

  const vs = itemsView?.s?.vs;
  const scrollable = itemsView && has(itemsView, "scroll") && typeof vs === "number" && vs >= 0;
  const pageUp = scrollable && vs > 0 && h("button", { class: "pager", onclick: async () => { if (await ctx.act("scroll", itemsView, { value: "up" })) ctx.scrollTop(); } }, "↑ 앞 항목 보기");
  const pageDown = scrollable && vs < 100 && h("button", { class: "pager", onclick: async () => { if (await ctx.act("scroll", itemsView, { value: "down" })) ctx.scrollTop(); } }, "더 보기 ↓");

  const listBlocks = [];
  for (const [name, list] of groups) {
    if (name) listBlocks.push(h("p", { class: "group-cap" }, name));
    listBlocks.push(h("div", { class: "list" }, list.map((it) => {
      const cell = cells(it);
      const kind = kindOf(it, cell);
      const meta = [cell[CELL.date], kind === "file" ? cell[CELL.type] : null, cell[CELL.size]]
        .concat(Object.entries(cell).filter(([k]) => !Object.values(CELL).includes(k)).map(([, v]) => v))
        .filter((v) => v && v !== it.n).slice(0, 3).join(" · ");
      const main = h("button", {
        class: "row" + (it.s?.sel ? " sel" : ""), style: "border-bottom:0;flex:1;min-width:0",
        onclick: () => (kind === "file" ? itemSheet(it, kind) : openItem(it)),
      }, fileIcon(it, kind), h("span", { class: "txt" }, h("span", { class: "t1" }, it.n), meta && h("span", { class: "t2" }, meta)));
      const more = h("button", { class: "icon-btn", "aria-label": `${it.n} 메뉴`, onclick: () => itemSheet(it, kind) }, "⋯");
      return h("div", { style: "display:flex;align-items:center;border-bottom:1px solid var(--rule)" }, main, more);
    })));
  }

  const statusText = statusBar ? flatten(statusBar).filter((n) => n.t === "Text" && n.n).map((n) => n.n).join(" · ") : "";
  const empty = items.length === 0 && h("div", { class: "empty" },
    h("b", {}, itemsView ? "이 폴더는 비어 있습니다" : "이 화면에는 파일 목록이 없습니다"),
    itemsView ? "PC에서 새 파일이 생기면 바로 나타납니다." : "홈·갤러리 화면은 아직 휴대폰용 배치가 없습니다. 위의 경로나 탐색 창으로 폴더를 여세요.");

  const main = h("main", {}, nav, crumbRow, searchForm, tabRow, pageUp, listBlocks, empty, pageDown, statusText && h("p", { class: "status" }, statusText));

  // ---- 하단 막대 ----
  const dockBtn = (icon, label, fn, disabled) => h("button", { class: "dock-btn", onclick: fn, disabled }, h("b", {}, icon), label);
  const dock = h("nav", { class: "dock", "aria-label": "탐색기 동작" },
    dockBtn("☰", "탐색 창", () => tree && navDrawer(tree, ctx), !tree),
    dockBtn("＋", "새 폴더", newFolder, !itemsView),
    dockBtn("⧉", "붙여넣기", paste, !itemsView),
    dockBtn("⌨", "키", ctx.keys));

  return { bar, main, dock };
}

function navDrawer(tree, ctx) {
  ctx.keepSheetFresh("탐색 창", (root) => {
    const fresh = flatten(root).find((n) => n.t === "Tree" && n.cls === "SysTreeView32");
    if (fresh) navDrawer(fresh, ctx);
  });
  const items = flatten(tree).filter((n) => n.t === "TreeItem");
  const level = (n) => { let l = 0, p = n.parent; while (p && p !== tree) { if (p.t === "TreeItem") l++; p = p.parent; } return l; };
  openSheet({
    title: "탐색 창",
    drawer: true,
    body: h("div", {}, items.map((it) => {
      const exp = it.s?.exp;
      const toggle = (exp === 0 || exp === 1) && h("button", {
        class: "exp", "aria-label": exp === 1 ? "접기" : "펼치기",
        onclick: (e) => { e.stopPropagation(); ctx.act(exp === 1 ? "collapse" : "expand", it); },
      }, exp === 1 ? "▾" : "▸");
      return h("div", { class: "row tree-row" + (it.s?.sel ? " sel" : ""), style: `--lvl:${level(it)};min-height:48px;padding-top:4px;padding-bottom:4px` },
        toggle || h("span", { style: "width:32px;flex:none" }),
        h("button", {
          class: "txt", style: "border:0;background:none;text-align:left;padding:8px 0",
          onclick: async () => { closeSheet(); await ctx.act("select", it); },
        }, h("span", { class: "t1" }, it.n)));
    })),
  });
}
