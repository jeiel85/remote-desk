// 저장된 UI 트리(JSON)에 채팅 배치의 대화 파서를 돌려, 말풍선이 어떻게 나뉘는지 출력한다.
// 사용법: node tools/chat-check/check.mjs <트리.json>
// 렌더러 모듈(wwwroot/*.js)은 ES 모듈이라 임시 폴더에 복사해 불러온다.
import { readFileSync, mkdtempSync, copyFileSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const www = join(here, "..", "..", "src", "RemoteDesk.Agent", "wwwroot");
const tmp = mkdtempSync(join(tmpdir(), "rd-chat-"));
for (const f of readdirSync(www).filter((f) => f.endsWith(".js"))) copyFileSync(join(www, f), join(tmp, f));
writeFileSync(join(tmp, "package.json"), '{"type":"module"}');

const { flatten } = await import(pathToFileURL(join(tmp, "ui.js")));
const { parseTurns, findTranscript } = await import(pathToFileURL(join(tmp, "chat.js")));

const file = process.argv[2];
if (!file) { console.error("사용법: node check.mjs <트리.json>"); process.exit(2); }
const snap = JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, ""));
const all = flatten(snap.root);
const transcript = findTranscript(all);
if (!transcript) { console.error("대화 영역을 찾지 못했습니다."); process.exit(1); }
const { turns, loaders } = parseTurns(transcript);
console.log(`말풍선 ${turns.length}개 · 불러오기 버튼 ${loaders.length}개`);
for (const t of turns) {
  const first = t.paras.find((p) => p.kind === "para")?.text ?? t.paras[0]?.label ?? t.paras[0]?.items?.[0] ?? "";
  console.log(`[${t.role.padEnd(9)}] 문단 ${String(t.paras.length).padStart(2)} · 진행 ${t.activity.length} · 동작 ${t.actions.map((a) => a.label).join("/") || "-"} · ${first.replace(/\s+/g, " ").slice(0, 40)}`);
}
