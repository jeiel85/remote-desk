<#
.SYNOPSIS
  설치된 앱을 하나씩 실행해 remote-desk 에이전트로 UI 트리를 읽고, 휴대폰 재구성에 쓸 지표를 남긴다.

.DESCRIPTION
  앱마다: 실행 → 새로 생긴 최상위 창 찾기 → 트리 두 번 읽기(첫 읽기는 Chromium 접근성 활성화용) → 지표 계산 → 트리 JSON 저장.
  이번에 새로 생긴 창의 hwnd를 결과에 남겨 두므로, 확인이 끝나면 Close-SurveyWindows로 그 창들만 닫을 수 있다.
  트리에는 화면의 내용(대화·파일 이름 등)이 그대로 담기므로 출력 폴더는 저장소에 올리지 않는다.

.EXAMPLE
  . .\survey.ps1 -BaseUrl http://127.0.0.1:8790 -Token <토큰>
  $r = Invoke-Survey -Names '계산기','메모장' -OutDir ..\..\probe-output\survey -CloseAfter

  -CloseAfter 없이 돌리면 창을 열어 둔 채 휴대폰 화면을 확인할 수 있지만, 여러 앱을 한꺼번에 열면 메모리가 부족해진다.
  커밋 메모리 여유가 -MinFreeCommitGB(기본 4GB)보다 적으면 다음 앱을 열지 않고 멈춘다.
#>
param(
    [string]$BaseUrl = "http://127.0.0.1:8790",
    [Parameter(Mandatory)] [string]$Token
)

$script:Headers = @{ Authorization = "Bearer $Token" }
$script:Base = $BaseUrl

if (-not ('SurveyNative.U' -as [type])) {
    Add-Type -Namespace SurveyNative -Name U -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr h, uint msg, System.IntPtr w, System.IntPtr l);
[DllImport("user32.dll")] public static extern bool IsWindow(System.IntPtr h);
'@
}

# Invoke-RestMethod는 JSON 배열을 한 덩어리로 넘기므로 낱개로 풀어 준다.
function Get-SurveyWindows { (Invoke-RestMethod "$script:Base/api/windows" -Headers $script:Headers) | ForEach-Object { $_ } }

function Measure-Tree($Root) {
    $s = [ordered]@{ Elements = 0; Named = 0; Actionable = 0; ActionableNamed = 0; Edits = 0; Texts = 0 }
    $stack = [System.Collections.Generic.Stack[object]]::new()
    $stack.Push($Root)
    while ($stack.Count) {
        $n = $stack.Pop()
        $s.Elements++
        $named = [bool]($n.n -and $n.n.Trim())
        if ($named) { $s.Named++ }
        $a = @($n.a)
        $act = ($a -contains 'invoke') -or ($a -contains 'toggle') -or ($a -contains 'select') -or ($a -contains 'expand') -or ($n.t -eq 'Edit' -and $a -contains 'value')
        if ($act) { $s.Actionable++; if ($named) { $s.ActionableNamed++ } }
        if ($n.t -eq 'Edit') { $s.Edits++ }
        if ($n.t -eq 'Text' -and $named) { $s.Texts++ }
        foreach ($c in @($n.c)) { if ($c) { $stack.Push($c) } }
    }
    $s
}

function Read-SurveyTree([long]$Hwnd) {
    # 첫 읽기는 Chromium 계열의 접근성 트리를 깨우는 용도. 막 열린 창은 잠시 응답하지 않을 수 있어 몇 번 다시 시도한다.
    $last = $null
    for ($try = 0; $try -lt 4; $try++) {
        try {
            $null = Invoke-RestMethod "$script:Base/api/windows/$Hwnd/tree" -Headers $script:Headers
            Start-Sleep 1
            $sw = [Diagnostics.Stopwatch]::StartNew()
            $tree = Invoke-RestMethod "$script:Base/api/windows/$Hwnd/tree" -Headers $script:Headers
            $sw.Stop()
            return @{ Tree = $tree; Watch = $sw }
        }
        catch {
            $last = if ($_.ErrorDetails.Message) { $_.ErrorDetails.Message } else { $_.Exception.Message }
            Start-Sleep 2
        }
    }
    @{ Error = $last }
}

function Invoke-Survey {
    param([string[]]$Names, [string]$OutDir, [int]$WaitSeconds = 15, [switch]$CloseAfter, [double]$MinFreeCommitGB = 4)
    New-Item -ItemType Directory -Force $OutDir | Out-Null
    $startApps = Get-StartApps
    foreach ($entry in $Names) {
        # 같은 이름의 앱이 여럿이면 '이름|AppID'로 지정한다 (예: 'ChatGPT|OpenAI.Codex_2p2nqsd0c76g0!App').
        $name, $appId = $entry -split '\|', 2
        $app = $startApps | Where-Object { $_.Name -eq $name -and (-not $appId -or $_.AppID -eq $appId) } | Select-Object -First 1
        if (-not $app) { [pscustomobject]@{ App = $name; Status = '시작 메뉴에 없음' }; continue }
        # 앱을 계속 열면 PC 메모리가 바닥난다(실제로 페이징 파일 부족까지 갔다). 여유가 적으면 더 열지 않는다.
        $freeGB = (Get-CimInstance Win32_OperatingSystem).FreeVirtualMemory / 1MB
        if ($freeGB -lt $MinFreeCommitGB) {
            [pscustomobject]@{ App = $name; Status = ("메모리 부족으로 중단 (커밋 여유 {0:N1}GB)" -f $freeGB) }
            break
        }
        $before = @(Get-SurveyWindows | ForEach-Object hwnd)
        # 깨진 바로 가기는 Start-Process를 오류 대화상자가 닫힐 때까지 붙잡아 두므로, 실행을 explorer.exe에 맡긴다.
        Start-Process explorer.exe "shell:AppsFolder\$($app.AppID)"
        $new = @()
        for ($i = 0; $i -lt $WaitSeconds -and -not $new; $i++) {
            Start-Sleep 1
            $new = @(Get-SurveyWindows | Where-Object { $before -notcontains $_.hwnd })
        }
        if (-not $new) { [pscustomobject]@{ App = $name; Status = "새 창이 ${WaitSeconds}초 안에 뜨지 않음" }; continue }
        Start-Sleep 3   # 첫 화면이 다 그려질 때까지
        Measure-SurveyWindow -Name $name -Window ($new | Select-Object -First 1) -AllNew $new -OutDir $OutDir
        if ($CloseAfter) { Close-SurveyWindows @($new.hwnd); Start-Sleep 2 }
    }
}

function Measure-SurveyWindow {
    param([string]$Name, $Window, $AllNew, [string]$OutDir)
    $win = $Window; $new = @($AllNew)
    New-Item -ItemType Directory -Force $OutDir | Out-Null
    $r = Read-SurveyTree $win.hwnd
    if ($r.Error) { return [pscustomobject]@{ App = $Name; Status = "트리 읽기 실패: $($r.Error)"; Hwnd = $win.hwnd; Hwnds = @($new.hwnd) } }
    $tree = $r.Tree; $sw = $r.Watch
    $safe = ($Name -replace '[^\w가-힣]+', '_').Trim('_')
    $tree | ConvertTo-Json -Depth 100 -Compress | Set-Content (Join-Path $OutDir "$safe.json") -Encoding utf8
    $m = Measure-Tree $tree.root
    [pscustomobject]@{
        App            = $Name
        Status         = 'ok'
        Process        = $win.process
        Title          = $win.title
        Hwnd           = $win.hwnd
        Hwnds          = @($new.hwnd)
        ReadMs         = $sw.ElapsedMilliseconds
        Elements       = $m.Elements
        NamedPct       = if ($m.Elements) { [math]::Round(100 * $m.Named / $m.Elements) } else { 0 }
        Actionable     = $m.Actionable
        ActionNamedPct = if ($m.Actionable) { [math]::Round(100 * $m.ActionableNamed / $m.Actionable) } else { 0 }
        Edits          = $m.Edits
        Texts          = $m.Texts
    }
}

function Close-SurveyWindows([long[]]$Hwnds) {
    # WM_CLOSE: 앱에 정상 종료를 요청한다(저장 안 된 내용이 있으면 앱이 직접 묻는다). 강제 종료는 하지 않는다.
    foreach ($h in $Hwnds) {
        if ([SurveyNative.U]::IsWindow([IntPtr]$h)) { [void][SurveyNative.U]::PostMessage([IntPtr]$h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }
    }
}
