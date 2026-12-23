# Only the original, pinned portable package is supported. Never run the installer.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
$env:NODE_OPTIONS = ''
$env:NODE_PATH = ''
$name = 'Dafeiyu-Douyin-API-1.5.0-win-x64.exe'
$package = Join-Path $root $name
$work = Join-Path $root '.build'
$sourceDir = Join-Path $work 'upstream'
$packageDigest = 'bf38a5d2c20129823201a3f9c153fbe63c0979036ab4ab4daf6cc9fd2b75675a'

function Assert-DafeiyuDigest([string]$LiteralFile, [string]$Expected) {
    $stream = [IO.File]::OpenRead($LiteralFile)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $actual = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
    finally { $sha.Dispose(); $stream.Dispose() }
    if ($actual -ne $Expected) {
        throw "文件缺失或 SHA-256 不匹配，已停止构建。 $LiteralFile"
    }
}
function Test-DafeiyuBuild {
    & (Join-Path $root '启动抖音助手.cmd') --check
    if ($LASTEXITCODE -ne 0) { throw '校验未通过。请在新的空目录解压并重新构建。' }
    Write-Host '校验通过。需要运行时请双击「启动抖音助手.cmd」。' -ForegroundColor Green
}

if (Test-Path -LiteralPath (Join-Path $root 'Dafeiyu-local')) {
    Write-Host '已有本地构建，仅校验现有文件。'
    Test-DafeiyuBuild
    exit 0
}
if (Test-Path -LiteralPath $work) {
    if ((Get-Item -LiteralPath $work -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw '不能在链接目录内构建。'
    }
} else {
    [void][IO.Directory]::CreateDirectory($work)
}
if (Test-Path -LiteralPath $sourceDir) { throw '已有解包目录，请换空目录构建。' }
if (-not (Test-Path -LiteralPath $package)) {
    $url = "https://github.com/LockyBee/dsh-douyin-agent/releases/download/v1.5.0/$name"
    Write-Host "下载上游便携包 $url"
    $part = Join-Path $work ([IO.Path]::GetRandomFileName())
    try {
        $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
        if (Test-Path -LiteralPath $curl) {
            & $curl --fail --location --retry 2 --proto '=https' --proto-redir '=https' --output $part $url
            if ($LASTEXITCODE -ne 0) { throw '下载未完成。' }
        } else {
            Invoke-WebRequest -Uri $url -UseBasicParsing -OutFile $part
        }
        Assert-DafeiyuDigest $part $packageDigest
        [IO.File]::Move($part, $package)
    } catch {
        Write-Warning "也可以手动下载上游原包，放到构建脚本旁边再试。 $name"
        throw
    } finally {
        if (Test-Path -LiteralPath $part -PathType Leaf) { Remove-Item -LiteralPath $part -Force }
    }
}
Assert-DafeiyuDigest $package $packageDigest
Assert-DafeiyuDigest (Join-Path $root 'comment-fix\build.mjs') 'fc0b0caddc34db44eab81b4593aad71bfd5532e2dd2c70a88ef48113b8e4d612'
Assert-DafeiyuDigest (Join-Path $root 'comment-fix\patch.mjs') '38481263aac36ea0d2ccce59851d7b379dd1f031a7272db7a571cf48f9c2671f'
Write-Host '正在解包并应用补丁。不会启动抖音或操作账号。'
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
$nodeRelative = 'resources\runtime\node\node.exe'
$extracted = $false
if (Test-Path -LiteralPath $tar) {
    $stage = Join-Path $work ([IO.Path]::GetRandomFileName())
    [void][IO.Directory]::CreateDirectory($stage)
    & $tar -xf $package -C $stage
    if ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath (Join-Path $stage $nodeRelative))) {
        [IO.Directory]::Move($stage, $sourceDir)
        $extracted = $true
    }
}
if (-not $extracted) {
    $seven = Join-Path $env:ProgramFiles '7-Zip\7z.exe'
    if (-not (Test-Path -LiteralPath $seven)) { throw '系统 tar 无法解包。请安装 64 位 7-Zip 后再试。' }
    $outer = Join-Path $work ([IO.Path]::GetRandomFileName())
    $archive = '$PLUGINSDIR\app-64.7z'
    & $seven x "-o$outer" $package $archive
    if ($LASTEXITCODE -ne 0) { throw '7-Zip 无法读取外层便携包。' }
    & $seven x "-o$sourceDir" (Join-Path $outer $archive)
    if ($LASTEXITCODE -ne 0) { throw '7-Zip 无法解出应用。' }
}
$node = Join-Path $sourceDir $nodeRelative
Assert-DafeiyuDigest $node 'c6335d08331c23d68b9f2b18adb102002d76ef150b47248e954c507e0d033664'
& $node (Join-Path $root 'comment-fix\build.mjs') $sourceDir
if ($LASTEXITCODE -ne 0) { throw '补丁构建失败，未启动应用。' }
Test-DafeiyuBuild
