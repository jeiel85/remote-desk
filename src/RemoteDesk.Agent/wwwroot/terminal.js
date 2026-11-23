// Windows 터미널 전용 배치: 화면에 보이는 콘솔 글자를 그대로 보여 주고, 아래 입력 막대로 명령을 보낸다.
// 터미널 본문(TermControl)은 Value가 없어서 글자는 키 입력으로 들어간다(에이전트가 전면 창을 확인하며 보낸다).
import { h, flatten, submitDraft } from "./ui.js";

export const isTerminal = (root) => flatten(root).some((n) => n.cls === "TermControl");

export function renderTerminal(root, ctx) {
  const all = flatten(root);
  const term = all.find((n) => n.cls === "TermControl");
  const tabs = all.filter((n) => n.t === "TabItem");
  const active = tabs.find((t) => t.s?.sel);

  const bar = ctx.bar({ title: active?.n || term?.n || root.n || "터미널", sub: "터미널" });

  const screen = h("pre", { class: "term", "aria-label": "터미널 화면" }, term?.txt || "(화면에 보이는 글자가 없습니다)");
  requestAnimationFrame(() => window.scrollTo(0, document.body.scrollHeight));

  const main = h("main", {},
    tabs.length > 1 && h("div", { class: "chips" }, tabs.map((t) => h("button", { class: `chip${t.s?.sel ? " on" : ""}`, onclick: () => ctx.act("select", t) }, t.n || "탭"))),
    screen);

  const send = (chord) => ctx.act("key", term, { value: chord }, { quiet: true });
  const input = h("input", { type: "text", placeholder: "명령 입력", autocomplete: "off", autocapitalize: "off", spellcheck: "false", enterkeyhint: "send" });
  const dock = h("div", { class: "dock", style: "flex-direction:column;align-items:stretch" },
    h("div", { class: "quick" },
      [["Ctrl+C", "Ctrl+C"], ["↑", "Up"], ["↓", "Down"], ["Tab", "Tab"], ["Esc", "Esc"], ["Enter", "Enter"]].map(([label, chord]) =>
        h("button", { onclick: () => send(chord) }, label))),
    h("form", {
      class: "field", style: "margin:0",
      onsubmit: (e) => {
        e.preventDefault();
        submitDraft(input, ".dock input[type=text]", (text) => ctx.act("type", term, { value: text, submit: true }, { quiet: true }));
      },
    }, input, h("button", { class: "btn", type: "submit" }, "보내기"), h("button", { class: "btn ghost", type: "button", "aria-label": "키 보내기", onclick: ctx.keys }, "⌨")));

  return { bar, main, dock };
}
