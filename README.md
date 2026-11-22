<div align="center">

# remote-desk

### 화면을 보내지 않습니다. 다시 그립니다.

Windows 앱의 **UI Automation 트리**를 읽어서, 휴대폰에서 쓰기 좋은 **네이티브 화면으로 다시 그리는** 원격 접속 실험

[![Status](https://img.shields.io/badge/status-개념_검증-FFD43B?style=flat-square)](#진행-상황)
[![Platform](https://img.shields.io/badge/PC-Windows_11-0078D4?style=flat-square&logo=windows11&logoColor=white)](#)
[![.NET](https://img.shields.io/badge/.NET-10-512BD4?style=flat-square&logo=dotnet&logoColor=white)](tools/UiaProbe)
[![Landing](https://img.shields.io/badge/소개_페이지-열기-4B2EF0?style=flat-square)](https://jeiel85.github.io/remote-desk/)

[소개 페이지](https://jeiel85.github.io/remote-desk/) · [동작 방식](#동작-방식) · [실측 결과](#실측-결과) · [아직 안 되는 것](#아직-안-되는-것) · [직접 측정해 보기](#직접-측정해-보기)

<br>

<img src="docs/assets/preview-pc.png" width="49%" alt="PC 원본 배치의 UI 노드">
<img src="docs/assets/preview-mobile.png" width="49%" alt="같은 노드를 휴대폰 배치로 다시 그린 모습">

<sub>왼쪽: Windows가 알려 주는 UI 트리 그대로의 배치 · 오른쪽: <b>같은 노드</b>를 휴대폰 문법으로 재배치</sub>

</div>

---

## 왜 만드나

지금의 원격 데스크톱은 PC 화면을 **영상으로** 휴대폰에 보냅니다. 해상도를 조절해도 PC용 배치는 그대로라서, 휴대폰에서는 확대하고, 끌고, 작은 버튼을 겨눠야 합니다.

remote-desk는 화면을 찍지 않습니다. Windows가 스크린 리더에게 알려 주는 정보, 즉 **어떤 버튼·목록·입력칸이 있고 각각 무엇을 할 수 있는지**를 읽어서 휴대폰 화면에 맞게 다시 배치합니다.

| | 기존 원격 데스크톱 | remote-desk |
|---|---|---|
| 보내는 것 | 화면 프레임 (픽셀) | UI 요소의 종류·이름·가능한 동작 (구조) |
| 휴대폰에서 보이는 모습 | PC 배치를 축소한 화면 | 휴대폰용으로 다시 배치한 화면 |
| 글자 | 네트워크 상태에 따라 뭉개짐 | 휴대폰 글꼴로 항상 선명 |
| 입력 | 좌표를 계산한 마우스 클릭 | 요소에 직접 명령 (`Invoke`, `SetValue`) |
| 다시 그릴 수 없는 앱 | — | 그 창만 영상으로 보내는 대체 경로 |

> 💡 이 아이디어는 새로운 원리가 아닙니다. 스크린 리더(NVDA, 내레이터)는 이미 같은 정보로 PC 앱을 **음성**으로 다시 표현합니다. remote-desk는 그 출력을 음성 대신 **휴대폰 화면**으로 바꾸는 시도입니다.

## 동작 방식

```mermaid
flowchart LR
    subgraph PC["🖥️ Windows PC"]
        A["대상 앱<br/>Claude · Codex · 탐색기 …"] -- "UI Automation" --> B["PC 에이전트<br/>트리 읽기 · 변경 감지"]
    end
    subgraph Phone["📱 휴대폰"]
        C["렌더러<br/>앱별 배치 규칙"] --> D["네이티브 화면"]
    end
    B -- "트리 / 바뀐 부분만" --> C
    D -- "탭 · 입력 · 펼치기" --> B
    B -- "Invoke · SetValue · ExpandCollapse" --> A
```

1. **UI 트리 읽기**: PC 에이전트가 창 하나의 모든 요소를 캐시 요청 **한 번**으로 가져옵니다. 이후에는 바뀐 부분만 보냅니다.
2. **휴대폰 문법으로 재배치**: 사이드바는 칩 줄이나 서랍으로 바꾸고, 창 제어 버튼은 버리고, 입력칸은 엄지가 닿는 아래로 옮깁니다. 앱마다 배치 규칙을 기억해 둡니다.
3. **동작을 그대로 실행**: 탭은 `Invoke`, 입력은 `SetValue`, 펼치기는 `ExpandCollapse`로 보냅니다. 마우스를 흉내 내지 않고 요소에 직접 명령합니다.

## 실측 결과

> 2026-11-23 · Windows 11 Pro · .NET 10 · UIA COM 캐시 요청(`TreeScope_Subtree`, `ControlView`)으로 창 전체를 3회 읽음

평소에 쓰는 **에이전트 앱 4개**와 **파일 탐색기**를 대상으로, 다시 그릴 재료가 충분한지 측정했습니다.

| 앱 | UI 기술 | 요소 수 | 이름 있는 요소 | 이름 있는 조작 요소 | 전체 읽기 | 판단 |
|---|---|---:|---:|---:|---:|---|
| **Claude 데스크톱** | Chromium | 444 | 67% | 69% | 72–93ms | ✅ 재구성 가능 · 대화 본문 텍스트 노출 |
| **Codex** (ChatGPT 앱) | Chromium | 447 | 74% | 88% | 95–215ms | ✅ 재구성 가능 |
| **Antigravity** | Chromium | 102 | 78% | 93% | 29–45ms | 🟡 시작 화면만 측정, 재측정 필요 |
| **OpenCode** | Chromium | 48 | 67% | 100% | 22–31ms | 🟡 조작부만 노출, 대화 본문 없음 |
| **파일 탐색기** | DirectUI · XAML · Win32 | 213 | 87% | 97% | 411–648ms | ✅ 가장 풍부 · ⚠️ 가장 느림 |

- **이름 있는 조작 요소**: 누를 수 있는 요소(Invoke·Toggle·ExpandCollapse·SelectionItem·입력칸) 중 이름이 붙은 비율입니다. 이름이 있어야 휴대폰에서 버튼에 글자를 달 수 있습니다.
- **전체 읽기**: 창 하나의 서브트리 전체를 한 번에 가져오는 데 걸린 시간의 범위(3회)입니다.

### 알게 된 것

| | 발견 | 다음 행동 |
|---|---|---|
| 🟢 | Electron 기반 에이전트 앱은 **100ms 안팎**에 창 전체 구조를 내놓고, 대화 본문 텍스트도 트리에 들어 있다 (Claude: 40자 넘는 텍스트 노드 28개) | 이 계열을 첫 지원 대상으로 |
| 🟢 | 파일 탐색기는 파일마다 **이름·수정한 날짜·유형·크기** 칸이 따로 나와서 휴대폰 파일 목록으로 그대로 옮길 수 있다 | 첫 번째 네이티브 앱 대상 |
| 🟡 | 탐색기는 한 번 읽는 데 **0.4–0.6초**가 걸린다 | 전체 재조회 대신 변경 이벤트로 증분 갱신 |
| 🟡 | Claude 조작 요소의 **31%는 이름이 없는** 아이콘 버튼 | 아이콘 인식 + 앱별 이름표 사전 |
| 🔴 | **최소화된 창은 아무것도 내놓지 않는다.** OpenCode 최소화 상태에서 15개 → 복원 후 48개 (창 좌표 `-32000`) | 에이전트가 대상 창을 복원 상태로 유지 |
| 🔴 | OpenCode는 복원해도 **대화 본문이 트리에 없다** | 앱 자체 API를 쓰는 어댑터 |

## 아직 안 되는 것

모든 앱을 다시 그릴 수는 없습니다. 그래서 대체 경로를 같이 설계합니다.

- **UI를 직접 그리는 앱** (예: 카카오톡): 트리에 내용이 거의 나오지 않습니다 → 앱 API 어댑터, 없으면 화면 인식
- **캔버스·게임** (그림판 캔버스, 포토샵, 게임): 다시 그릴 구조 자체가 없습니다 → **그 창만 잘라서 영상으로 전송**
- **관리자 권한 창, UAC 확인창, 잠금 화면**: 일반 권한 에이전트로는 조작할 수 없습니다
- **마우스를 올려야 나오는 메뉴, 드래그 앤 드롭, 한글 입력기(IME)**: 휴대폰 동작으로 옮기는 방식을 따로 설계해야 합니다

## 진행 상황

- [x] UIA 트리 측정 도구 [`UiaProbe`](tools/UiaProbe)와 5개 앱 실측
- [ ] 변경 이벤트 구독으로 바뀐 부분만 보내기
- [ ] 휴대폰 렌더러: 트리를 받아 앱별 규칙으로 배치
- [ ] 되돌려 보내는 입력: `Invoke` · `SetValue` · 한글 입력
- [ ] 다시 그릴 수 없는 창은 창 단위 영상으로 대체
- [ ] 안전한 연결: 기기 인증, 종단 간 암호화, 집 밖에서의 접속

## 직접 측정해 보기

필요한 것: Windows 10/11, [.NET 10 SDK](https://dotnet.microsoft.com/download)

```powershell
dotnet build tools/UiaProbe -c Release
```

```powershell
dotnet tools/UiaProbe/bin/Release/net10.0-windows/UiaProbe.dll probe-output claude ChatGPT Antigravity OpenCode explorer
```

인자는 `<출력 폴더> <프로세스 이름…>`입니다. 프로세스의 최상위 창마다 다음을 남깁니다.

- `probe-output/<프로세스>_<창핸들>.tree.json`: 요소 종류·이름·위치·가능한 동작이 담긴 전체 트리
- `probe-output/summary.json`: 위 표의 지표와 이름 없는 조작 요소 표본

> ⚠️ 트리에는 화면에 떠 있는 **대화 내용과 파일 이름이 그대로** 담깁니다. `probe-output/`은 `.gitignore`에 들어 있으니 결과를 공유할 때는 내용을 먼저 확인하세요.
>
> 대상 창이 **최소화돼 있으면** 거의 빈 트리가 나옵니다. 측정 전에 창을 복원해 두세요.

## 저장소 구성

```
remote-desk/
├── docs/                 # 소개 페이지 (GitHub Pages)
│   ├── index.html
│   └── assets/
└── tools/
    └── UiaProbe/         # UIA 트리 측정 도구 (C# · .NET 10)
```

<div align="center">
<br>
<sub>개념 검증 단계의 개인 실험 프로젝트입니다.</sub>
</div>
