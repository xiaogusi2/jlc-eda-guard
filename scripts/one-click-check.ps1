param(
  [Parameter(Position = 0)]
  [string]$ProjectPath = ""
)

$ErrorActionPreference = "Continue"
try {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
} catch {
}

$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $repoRoot

function Pause-Exit([int]$Code) {
  if ($Host.Name -eq "ConsoleHost") {
    Write-Host ""
    Read-Host "按回车键关闭窗口" | Out-Null
  }
  exit $Code
}

Add-Type -AssemblyName System.Windows.Forms

if (-not $ProjectPath) {
  $dialog = New-Object System.Windows.Forms.OpenFileDialog
  $dialog.Title = "选择要体检的嘉立创 EDA 工程（.eprj3）"
  $dialog.Filter = "嘉立创 EDA 工程 (*.eprj3)|*.eprj3|所有文件 (*.*)|*.*"
  $dialog.CheckFileExists = $true
  if ($dialog.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) {
    Pause-Exit 0
  }
  $ProjectPath = $dialog.FileName
}

if (-not (Test-Path -LiteralPath $ProjectPath -PathType Leaf)) {
  Write-Host "找不到工程文件：$ProjectPath"
  Pause-Exit 1
}
$ProjectPath = (Resolve-Path -LiteralPath $ProjectPath).Path
if ([IO.Path]::GetExtension($ProjectPath) -ne ".eprj3") {
  Write-Host "提示：通常要选 .eprj3 文件，你选的是：$ProjectPath"
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "没有找到 Node.js。请先安装 Node.js 20 或更高版本：https://nodejs.org/"
  Pause-Exit 1
}
$builtCli = Join-Path $repoRoot "dist\cli\copilot.js"
$useBuilt = Test-Path -LiteralPath $builtCli

if (-not $useBuilt) {
  if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
    Write-Host "没有找到 npm。请重新安装 Node.js（npm 会一起安装），或下载包含 dist\ 的 Release 压缩包。"
    Pause-Exit 1
  }
  if (-not (Test-Path -LiteralPath (Join-Path $repoRoot "node_modules\tsx\package.json"))) {
    Write-Host "这是第一次运行，正在安装依赖（可能需要几分钟）……"
    & npm.cmd install
    if ($LASTEXITCODE -ne 0) {
      Write-Host "依赖安装失败。请检查网络后再试。"
      Pause-Exit 1
    }
  }
}

$runStamp = Get-Date -Format "yyyyMMdd-HHmmss"
$outDir = Join-Path $repoRoot ("data\tmp\one-click-" + $runStamp)
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$logPath = Join-Path $outDir "one-click-last.log"
$reportPath = Join-Path $outDir "report.html"

Write-Host ""
Write-Host "正在体检：$ProjectPath"
Write-Host "这个过程大约 20-40 秒，不会修改你的工程。"
Write-Host ""

$outputLines = @()
try {
  if ($useBuilt) {
    $outputLines = & node $builtCli --project $ProjectPath --dry-run --no-ai --no-vision --out-dir $outDir *>&1 | ForEach-Object {
      $line = "$_"
      Write-Host $line
      $line
    }
  } else {
    $outputLines = & npm.cmd run copilot -- --project $ProjectPath --dry-run --no-ai --no-vision --out-dir $outDir *>&1 | ForEach-Object {
      $line = "$_"
      Write-Host $line
      $line
    }
  }
  $exitCode = $LASTEXITCODE
} catch {
  Write-Host "运行失败：$($_.Exception.Message)"
  Pause-Exit 1
}

$outputLines | Set-Content -LiteralPath $logPath -Encoding UTF8

if ($exitCode -ne 0) {
  Write-Host ""
  Write-Host "体检没有成功。常见原因："
  Write-Host "  1. 嘉立创 EDA 专业版没有安装，或者工具没自动找到它。"
  if ($useBuilt) {
    Write-Host "     工具会自动检查注册表和常见安装目录；若提示未找到，请在终端运行 node dist\cli\inspect.js --project <你的工程.eprj3> 并按提示输入一次路径（会记住），"
  } else {
    Write-Host "     工具会自动检查注册表和常见安装目录；若提示未找到，请在终端运行 npm run inspect -- --project <你的工程.eprj3> 并按提示输入一次路径（会记住），"
  }
  Write-Host "     或者在本目录新建 .env 文件，写一行：LCEDA_CLI=你的 lceda-pro.exe 路径"
  Write-Host "  2. 工程文件损坏，或者不是本地的 .eprj3 文件。"
  Write-Host "  3. 工程正被其他程序占用。"
  Write-Host ""
  Write-Host "完整日志：$logPath"
  Pause-Exit 1
}

if (Test-Path -LiteralPath $reportPath) {
  Write-Host ""
  Write-Host "体检完成，正在打开报告……"
  Start-Process $reportPath
  Write-Host "报告：$reportPath"
} else {
  Write-Host ""
  Write-Host "体检完成，但本次输出目录里没有 report.html：$reportPath"
  Write-Host "请查看终端输出与日志：$logPath"
  Pause-Exit 2
}

Pause-Exit 0
