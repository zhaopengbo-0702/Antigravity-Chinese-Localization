[CmdletBinding()]
param(
    [switch]$CheckOnly,
    [switch]$NoRestart,
    [switch]$SkipPause
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
try { [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false) } catch {}

$DefaultRepository = 'antigravity-cn-community/Antigravity-Chinese-Localization'
$Repository = if ($env:ANTIGRAVITY_LOCALIZATION_REPOSITORY) {
    [string]$env:ANTIGRAVITY_LOCALIZATION_REPOSITORY
} else {
    $DefaultRepository
}
if ($Repository -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') {
    throw "汉化仓库标识无效：$Repository"
}
$InstallDir = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Programs\antigravity'))
$ExePath = Join-Path $InstallDir 'Antigravity.exe'
$ResourcesDir = Join-Path $InstallDir 'resources'
$TargetAsar = Join-Path $ResourcesDir 'app.asar'
$StateDir = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'AntigravityLocalizationRepair'))
$LogPath = Join-Path $StateDir 'repair.log'
$TempRoot = $null
$MaxAsarBytes = 100MB
$MaxChecksumBytes = 1MB
$MaxPreservedLogBytes = 4MB
$script:LogWriter = $null

function Write-RepairLog {
    param([string]$Message)
    $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
    Write-Host $line
    if ($script:LogWriter) {
        try {
            $script:LogWriter.WriteLine($line)
            $script:LogWriter.Flush()
        } catch {
            try { $script:LogWriter.Dispose() } catch {}
            $script:LogWriter = $null
            throw "无法安全写入修复日志：$($_.Exception.Message)"
        }
    }
}

function Pause-IfNeeded {
    if (-not $SkipPause) {
        [void](Read-Host '按回车键关闭此窗口')
    }
}

function Get-Sha256 {
    param([Parameter(Mandatory)][string]$Path)
    return (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant()
}

function Get-Asset {
    param(
        [Parameter(Mandatory)]$Release,
        [Parameter(Mandatory)][string]$Name
    )
    $asset = @($Release.assets | Where-Object { $_.name -eq $Name })
    if ($asset.Count -ne 1) {
        throw "发布 v$ClientVersion 中未找到唯一的 $Name 文件。"
    }
    return $asset[0]
}

function Download-File {
    param(
        [Parameter(Mandatory)][string]$Uri,
        [Parameter(Mandatory)][string]$Destination,
        [Parameter(Mandatory)][long]$MaxBytes
    )
    $sourceUri = [Uri]$Uri
    if (-not $sourceUri.IsAbsoluteUri -or $sourceUri.Scheme -ne 'https' -or $sourceUri.Host -ne 'github.com') {
        throw "拒绝非 GitHub HTTPS 下载地址：$Uri"
    }
    if (Test-Path -LiteralPath $Destination) {
        throw "下载目标已存在，拒绝覆盖：$Destination"
    }

    Add-Type -AssemblyName System.Net.Http
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $true
    $handler.MaxAutomaticRedirections = 5
    $client = [Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(90)
    $client.DefaultRequestHeaders.UserAgent.ParseAdd('Antigravity-One-Click-Relocalization')
    $response = $null
    $input = $null
    $output = $null
    try {
        $response = $client.GetAsync($sourceUri, [Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
        if (-not $response.IsSuccessStatusCode) {
            throw "下载返回 HTTP $([int]$response.StatusCode)：$Uri"
        }
        $finalUri = $response.RequestMessage.RequestUri
        $allowedFinalHost = $finalUri.Host -eq 'github.com' -or $finalUri.Host.EndsWith('.githubusercontent.com', [StringComparison]::OrdinalIgnoreCase)
        if ($finalUri.Scheme -ne 'https' -or -not $allowedFinalHost) {
            throw "下载重定向到非 GitHub HTTPS 主机，已中止：$finalUri"
        }
        $contentLength = $response.Content.Headers.ContentLength
        if ($contentLength.HasValue -and ($contentLength.Value -le 0 -or $contentLength.Value -gt $MaxBytes)) {
            throw "下载文件大小超出安全范围：$($contentLength.Value) 字节"
        }

        $input = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
        $output = [IO.File]::Open($Destination, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        $buffer = New-Object byte[] 81920
        [long]$total = 0
        while (($read = $input.Read($buffer, 0, $buffer.Length)) -gt 0) {
            $total += $read
            if ($total -gt $MaxBytes) {
                throw "下载文件超过 $MaxBytes 字节安全上限。"
            }
            $output.Write($buffer, 0, $read)
        }
        if ($total -le 0) {
            throw "下载失败或文件为空：$Uri"
        }
        $output.Flush($true)
    } catch {
        if ($output) { $output.Dispose(); $output = $null }
        if (Test-Path -LiteralPath $Destination) {
            Remove-Item -LiteralPath $Destination -Force
        }
        throw
    } finally {
        if ($output) { $output.Dispose() }
        if ($input) { $input.Dispose() }
        if ($response) { $response.Dispose() }
        $client.Dispose()
        $handler.Dispose()
    }
}

function Get-ExpectedAssetUri {
    param(
        [Parameter(Mandatory)]$Asset,
        [Parameter(Mandatory)][string]$Name
    )
    $uri = [Uri]([string]$Asset.browser_download_url)
    $expectedPath = "/$Repository/releases/download/$ReleaseTag/$Name"
    if (-not $uri.IsAbsoluteUri -or $uri.Scheme -ne 'https' -or $uri.Host -ne 'github.com' -or $uri.AbsolutePath -ne $expectedPath) {
        throw "Release 资产地址不符合固定仓库、标签和文件名：$uri"
    }
    return $uri.AbsoluteUri
}

function Test-ArchiveStrings {
    param(
        [Parameter(Mandatory)][string]$ArchivePath,
        [Parameter(Mandatory)][string[]]$RequiredStrings
    )
    $archiveText = [Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($ArchivePath))
    foreach ($required in $RequiredStrings) {
        if (-not $archiveText.Contains($required)) {
            return $false
        }
    }
    return $true
}

function Assert-NotReparsePoint {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$Label
    )
    $item = Get-Item -LiteralPath $Path -Force
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw "$Label 不得是符号链接、目录联接或其他重解析点：$Path"
    }
}

function Initialize-RepairLog {
    $preservedText = ''

    if (Test-Path -LiteralPath $StateDir) {
        if (-not (Test-Path -LiteralPath $StateDir -PathType Container)) {
            throw "日志状态路径不是目录：$StateDir"
        }
        Assert-NotReparsePoint -Path $StateDir -Label '日志状态目录'
        $resolvedState = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $StateDir).Path)
        if (-not $resolvedState.Equals($StateDir, [StringComparison]::OrdinalIgnoreCase)) {
            throw "日志状态目录校验失败：$resolvedState"
        }
    } else {
        New-Item -ItemType Directory -Path $StateDir | Out-Null
        Assert-NotReparsePoint -Path $StateDir -Label '日志状态目录'
    }

    if (Test-Path -LiteralPath $LogPath) {
        if (-not (Test-Path -LiteralPath $LogPath -PathType Leaf)) {
            throw "既有修复日志不是普通文件：$LogPath"
        }
        Assert-NotReparsePoint -Path $LogPath -Label '既有修复日志'

        $oldLog = [IO.File]::Open($LogPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
        try {
            [long]$start = [Math]::Max(0, $oldLog.Length - $MaxPreservedLogBytes)
            $oldLog.Position = $start
            $bytesToRead = [int]($oldLog.Length - $start)
            $buffer = New-Object byte[] $bytesToRead
            $offset = 0
            while ($offset -lt $bytesToRead) {
                $read = $oldLog.Read($buffer, $offset, $bytesToRead - $offset)
                if ($read -le 0) { break }
                $offset += $read
            }
            if ($offset -ne $bytesToRead) {
                throw '既有修复日志读取不完整。'
            }
            $preservedText = [Text.Encoding]::UTF8.GetString($buffer)
            if ($preservedText.Length -gt 0 -and $preservedText[0] -eq [char]0xFEFF) {
                $preservedText = $preservedText.Substring(1)
            }
            if ($start -gt 0) {
                $preservedText = "[较早日志已截断，仅保留最后 $MaxPreservedLogBytes 字节]`r`n" + $preservedText
            }
        } finally {
            $oldLog.Dispose()
        }

        # 删除当前目录项可断开潜在 NTFS 硬链接；随后 CreateNew 只会创建新的本地日志文件。
        Remove-Item -LiteralPath $LogPath -Force
    }

    Assert-NotReparsePoint -Path $StateDir -Label '日志状态目录'
    $newLog = [IO.File]::Open($LogPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
    try {
        $script:LogWriter = [IO.StreamWriter]::new($newLog, [Text.UTF8Encoding]::new($false), 4096, $false)
        $newLog = $null
        if ($preservedText.Length -gt 0) {
            $script:LogWriter.Write($preservedText)
            if (-not $preservedText.EndsWith("`n")) {
                $script:LogWriter.WriteLine()
            }
            $script:LogWriter.Flush()
        }
    } finally {
        if ($newLog) { $newLog.Dispose() }
    }
}

function Get-AsarPackageVersion {
    param([Parameter(Mandatory)][string]$ArchivePath)
    Assert-NotReparsePoint -Path $ArchivePath -Label '待验证 ASAR'
    $stream = [IO.File]::Open($ArchivePath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    $reader = New-Object IO.BinaryReader($stream, [Text.Encoding]::UTF8, $false)
    try {
        if ($stream.Length -lt 16 -or $stream.Length -gt $MaxAsarBytes) {
            throw "ASAR 文件体积不在安全范围内：$($stream.Length) 字节"
        }
        $prefix = $reader.ReadBytes(16)
        $jsonSize = [BitConverter]::ToUInt32($prefix, 12)
        if ($jsonSize -le 0 -or $jsonSize -gt 16MB -or (16 + $jsonSize) -gt $stream.Length) {
            throw 'ASAR 头部大小无效。'
        }
        $headerBytes = $reader.ReadBytes([int]$jsonSize)
        if ($headerBytes.Length -ne $jsonSize) { throw 'ASAR 头部读取不完整。' }
        $header = [Text.Encoding]::UTF8.GetString($headerBytes) | ConvertFrom-Json
        $packageInfo = $header.files.'package.json'
        if (-not $packageInfo -or $packageInfo.files -or $packageInfo.unpacked -or $packageInfo.link) {
            throw 'ASAR 根目录缺少可读取的 package.json。'
        }
        [long]$packageOffset = 0
        [long]$packageSize = 0
        if (-not [long]::TryParse([string]$packageInfo.offset, [ref]$packageOffset) -or $packageOffset -lt 0 -or
            -not [long]::TryParse([string]$packageInfo.size, [ref]$packageSize) -or $packageSize -le 0 -or $packageSize -gt 1MB) {
            throw 'ASAR package.json 元数据无效。'
        }
        $padding = (4 - ($jsonSize % 4)) % 4
        [long]$dataOffset = 16 + $jsonSize + $padding
        [long]$packageStart = $dataOffset + $packageOffset
        if ($packageStart -lt $dataOffset -or ($packageStart + $packageSize) -gt $stream.Length) {
            throw 'ASAR package.json 范围越界。'
        }
        $stream.Position = $packageStart
        $packageBytes = $reader.ReadBytes([int]$packageSize)
        if ($packageBytes.Length -ne $packageSize) { throw 'ASAR package.json 读取不完整。' }
        $package = [Text.Encoding]::UTF8.GetString($packageBytes) | ConvertFrom-Json
        $version = [string]$package.version
        if ($version -notmatch '^\d+\.\d+\.\d+$') {
            throw "ASAR 内部版本无效：$version"
        }
        return $version
    } finally {
        $reader.Dispose()
    }
}

function Get-ValidatedAntigravityProcesses {
    $matched = @()
    foreach ($process in @(Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue)) {
        try { $processPath = [IO.Path]::GetFullPath([string]$process.Path) } catch {
            throw "无法验证 Antigravity 进程 $($process.Id) 的可执行文件路径，拒绝结束任何进程。"
        }
        if (-not $processPath.Equals($ExePath, [StringComparison]::OrdinalIgnoreCase)) {
            throw "发现同名但路径不同的进程，拒绝结束任何进程：PID $($process.Id)，$processPath"
        }
        $matched += $process
    }
    return @($matched)
}

function Stop-Antigravity {
    $processes = @(Get-ValidatedAntigravityProcesses)
    if ($processes.Count -eq 0) { return }

    Write-RepairLog '正在关闭 Antigravity，以安全替换汉化包……'
    $processes | Stop-Process -Force
    $deadline = (Get-Date).AddSeconds(20)
    do {
        Start-Sleep -Milliseconds 250
        $remaining = @(Get-ValidatedAntigravityProcesses)
    } while ($remaining.Count -gt 0 -and (Get-Date) -lt $deadline)

    if ($remaining.Count -gt 0) {
        throw 'Antigravity 未能完全退出，已中止替换以保护程序文件。'
    }
}

function Remove-ValidatedTempDirectory {
    param([string]$Path)
    if (-not $Path -or -not (Test-Path -LiteralPath $Path)) { return }
    $resolved = [IO.Path]::GetFullPath($Path)
    $tempBase = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
    $leaf = Split-Path -Leaf $resolved
    if (-not $resolved.StartsWith($tempBase, [StringComparison]::OrdinalIgnoreCase) -or -not $leaf.StartsWith('AGYLoc-', [StringComparison]::Ordinal)) {
        throw "拒绝清理未验证的临时目录：$resolved"
    }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}

try {
    Initialize-RepairLog
    Write-RepairLog '开始检查 Antigravity 汉化状态。'

    if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) {
        throw "未找到 Antigravity：$ExePath"
    }
    if (-not (Test-Path -LiteralPath $TargetAsar -PathType Leaf)) {
        throw "未找到 Antigravity 程序包：$TargetAsar"
    }

    $resolvedInstall = (Resolve-Path -LiteralPath $InstallDir).Path
    if (-not $resolvedInstall.Equals($InstallDir, [StringComparison]::OrdinalIgnoreCase)) {
        throw "安装目录校验失败：$resolvedInstall"
    }
    Assert-NotReparsePoint -Path $InstallDir -Label '安装目录'
    Assert-NotReparsePoint -Path $ResourcesDir -Label 'resources 目录'
    Assert-NotReparsePoint -Path $TargetAsar -Label 'app.asar'

    $rawVersion = (Get-Item -LiteralPath $ExePath).VersionInfo.ProductVersion
    $versionMatch = [regex]::Match([string]$rawVersion, '\d+\.\d+\.\d+')
    if (-not $versionMatch.Success) {
        throw "无法识别 Antigravity 版本：$rawVersion"
    }
    $ClientVersion = $versionMatch.Value
    $ReleaseTag = "v$ClientVersion"
    Write-RepairLog "检测到 Antigravity $ClientVersion。"

    $apiUri = "https://api.github.com/repos/$Repository/releases/tags/$ReleaseTag"
    try {
        $release = Invoke-RestMethod -Uri $apiUri -Headers @{
            'User-Agent' = 'Antigravity-One-Click-Relocalization'
            'Accept' = 'application/vnd.github+json'
        }
    } catch {
        throw "暂未找到与 Antigravity $ClientVersion 完全匹配的汉化包。请稍后再双击重试。原始错误：$($_.Exception.Message)"
    }

    if ([string]$release.tag_name -ne $ReleaseTag -or $release.draft -or $release.prerelease) {
        throw "汉化版本不匹配或发布尚未正式生效：客户端 $ReleaseTag，发布包 $($release.tag_name)。"
    }

    $tempLeaf = 'AGYLoc-' + [Guid]::NewGuid().ToString('N').Substring(0, 10)
    $TempRoot = Join-Path ([IO.Path]::GetTempPath()) $tempLeaf
    New-Item -ItemType Directory -Path $TempRoot | Out-Null

    $releaseAsar = Get-Asset -Release $release -Name 'app.asar'
    $checksumsAsset = Get-Asset -Release $release -Name 'SHA256SUMS.txt'
    if ([long]$releaseAsar.size -le 0 -or [long]$releaseAsar.size -gt $MaxAsarBytes) {
        throw "GitHub API 中的 app.asar 体积超出安全范围：$($releaseAsar.size) 字节"
    }
    if ([long]$checksumsAsset.size -le 0 -or [long]$checksumsAsset.size -gt $MaxChecksumBytes) {
        throw "GitHub API 中的 SHA256SUMS.txt 体积超出安全范围：$($checksumsAsset.size) 字节"
    }
    $releaseAsarUri = Get-ExpectedAssetUri -Asset $releaseAsar -Name 'app.asar'
    $checksumsUri = Get-ExpectedAssetUri -Asset $checksumsAsset -Name 'SHA256SUMS.txt'
    $downloadedAsar = Join-Path $TempRoot 'release-app.asar'
    $checksumsPath = Join-Path $TempRoot 'SHA256SUMS.txt'

    Write-RepairLog "正在下载 $ReleaseTag 汉化包并校验完整性……"
    Download-File -Uri $releaseAsarUri -Destination $downloadedAsar -MaxBytes $MaxAsarBytes
    Download-File -Uri $checksumsUri -Destination $checksumsPath -MaxBytes $MaxChecksumBytes

    $checksumText = [IO.File]::ReadAllText($checksumsPath)
    $checksumMatch = [regex]::Match($checksumText, '(?im)^([0-9a-f]{64})\s+\*?app\.asar\s*$')
    if (-not $checksumMatch.Success) {
        throw 'SHA256SUMS.txt 中缺少 app.asar 校验值。'
    }
    $expectedHash = $checksumMatch.Groups[1].Value.ToLowerInvariant()
    $apiDigest = [string]$releaseAsar.digest
    if ($apiDigest -notmatch '^sha256:([0-9a-fA-F]{64})$') {
        throw 'GitHub API 未提供可验证的 app.asar SHA-256 摘要。'
    }
    if ($Matches[1].ToLowerInvariant() -ne $expectedHash) {
        throw 'GitHub API 与 SHA256SUMS.txt 的校验值不一致，已中止安装。'
    }
    $downloadedHash = Get-Sha256 -Path $downloadedAsar
    if ($downloadedHash -ne $expectedHash) {
        throw "汉化包 SHA-256 校验失败：期望 $expectedHash，实际 $downloadedHash。"
    }
    $downloadedVersion = Get-AsarPackageVersion -ArchivePath $downloadedAsar
    if ($downloadedVersion -ne $ClientVersion) {
        throw "ASAR 内部版本与客户端不匹配：客户端 $ClientVersion，ASAR $downloadedVersion。"
    }
    Write-RepairLog "发布包校验通过：$downloadedHash"

    $translationsPath = Join-Path $PSScriptRoot 'translations.zh-CN.json'
    $patcherPath = Join-Path $PSScriptRoot 'Patch-AntigravityAsar.js'
    if (-not (Test-Path -LiteralPath $translationsPath -PathType Leaf)) {
        throw "缺少公开翻译清单：$translationsPath"
    }
    $translations = @(Get-Content -LiteralPath $translationsPath -Raw -Encoding UTF8 | ConvertFrom-Json)
    $requiredOverlayStrings = @($translations | ForEach-Object { [string]$_.target })
    if ($requiredOverlayStrings.Count -eq 0 -or @($requiredOverlayStrings | Where-Object { -not $_ }).Count -gt 0) {
        throw '公开翻译清单无效。'
    }
    $candidateAsar = $downloadedAsar

    if (-not (Test-ArchiveStrings -ArchivePath $candidateAsar -RequiredStrings $requiredOverlayStrings)) {
        Write-RepairLog '社区发布包尚未包含补充词条，正在对已校验的汉化包做最小化词典补丁……'
        $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
        if (-not $nodeCommand) {
            throw '当前社区发布包缺少补充词条，且未找到 Node.js，无法安全补词。请安装 Node.js 18.18+ 后重试。'
        }
        if (-not (Test-Path -LiteralPath $patcherPath -PathType Leaf)) {
            throw "缺少公开 ASAR 补词组件：$patcherPath"
        }
        $customAsar = Join-Path $TempRoot 'custom-app.asar'
        & $nodeCommand.Source $patcherPath $downloadedAsar $customAsar $translationsPath
        if ($LASTEXITCODE -ne 0) {
            throw "补充词条写入失败，退出码：$LASTEXITCODE"
        }
        if (-not (Test-ArchiveStrings -ArchivePath $customAsar -RequiredStrings $requiredOverlayStrings)) {
            throw '定制汉化包未通过补充词条验收，已保留当前安装不变。'
        }
        $customVersion = Get-AsarPackageVersion -ArchivePath $customAsar
        if ($customVersion -ne $ClientVersion) {
            throw "补词后的 ASAR 内部版本不匹配：客户端 $ClientVersion，ASAR $customVersion。"
        }
        $candidateAsar = $customAsar
        Write-RepairLog '补充词条已成功写入定制汉化包。'
    }

    $candidateHash = Get-Sha256 -Path $candidateAsar
    $installedHash = Get-Sha256 -Path $TargetAsar
    $changed = $false
    Write-RepairLog "当前包：$installedHash"
    Write-RepairLog "候选包：$candidateHash"

    if ($CheckOnly) {
        Write-RepairLog '检查完成：匹配版本、下载、校验和补充词条验收均通过；未修改程序文件。'
        Pause-IfNeeded
        exit 0
    }

    if ($installedHash -eq $candidateHash) {
        Write-RepairLog '当前已经是最新匹配汉化包，无需重复替换。'
    } else {
        [void](Get-ValidatedAntigravityProcesses)
        Stop-Antigravity

        $timestamp = Get-Date -Format 'yyyyMMdd-HHmmss'
        $backupPath = Join-Path $ResourcesDir "app.asar.before-localization-$ClientVersion-$timestamp.bak"
        $originalHash = $installedHash
        $stagePath = Join-Path $ResourcesDir 'app.asar.localization-new'
        if (Test-Path -LiteralPath $stagePath) {
            Assert-NotReparsePoint -Path $stagePath -Label '既有暂存文件'
            Remove-Item -LiteralPath $stagePath -Force
        }
        Copy-Item -LiteralPath $candidateAsar -Destination $stagePath
        if ((Get-Sha256 -Path $stagePath) -ne $candidateHash) {
            throw '复制到安装目录后的汉化包校验失败，未替换原文件。'
        }

        $movedOriginal = $false
        $installedCandidate = $false
        try {
            Move-Item -LiteralPath $TargetAsar -Destination $backupPath
            $movedOriginal = $true
            Move-Item -LiteralPath $stagePath -Destination $TargetAsar
            $installedCandidate = $true
            if ((Get-Sha256 -Path $TargetAsar) -ne $candidateHash) {
                throw '替换后的 app.asar 校验失败。'
            }
        } catch {
            if ($installedCandidate -and (Test-Path -LiteralPath $TargetAsar)) {
                Remove-Item -LiteralPath $TargetAsar -Force
            }
            if ($movedOriginal -and -not (Test-Path -LiteralPath $TargetAsar) -and (Test-Path -LiteralPath $backupPath)) {
                Move-Item -LiteralPath $backupPath -Destination $TargetAsar
                if ((Get-Sha256 -Path $TargetAsar) -ne $originalHash) {
                    throw "替换失败且自动回滚后的原包哈希验证失败。原始错误：$($_.Exception.Message)"
                }
            }
            throw
        }
        $changed = $true
        Write-RepairLog "汉化安装成功；回滚备份：$backupPath"
    }

    if ($changed -and -not $NoRestart) {
        Start-Process -FilePath $ExePath -WorkingDirectory $InstallDir
        Write-RepairLog 'Antigravity 已重新启动。'
    }

    Write-RepairLog '全部完成。以后客户端更新后，再双击桌面的“反重力一键重新汉化”即可。'
    Pause-IfNeeded
    exit 0
} catch {
    Write-RepairLog ('失败：' + $_.Exception.Message)
    Write-Host ''
    Write-Host "详细日志：$LogPath" -ForegroundColor Yellow
    Pause-IfNeeded
    exit 1
} finally {
    if ($TempRoot) {
        try { Remove-ValidatedTempDirectory -Path $TempRoot } catch { Write-RepairLog ('临时目录清理提示：' + $_.Exception.Message) }
    }
    if ($script:LogWriter) {
        try { $script:LogWriter.Dispose() } catch {}
        $script:LogWriter = $null
    }
}
