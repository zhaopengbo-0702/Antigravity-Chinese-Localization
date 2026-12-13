[CmdletBinding()]
param(
    [switch]$Uninstall,
    [switch]$SkipPause
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false) } catch {}

$DeploymentDirectory = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'AntigravityLocalizationRepair'))
$ShortcutPath = [IO.Path]::GetFullPath((Join-Path ([Environment]::GetFolderPath('Desktop')) '反重力一键重新汉化.lnk'))
$ManifestPath = Join-Path $DeploymentDirectory 'install-manifest.json'
$KnownFiles = @(
    'Repair-AntigravityLocalization.ps1',
    'Patch-AntigravityAsar.js',
    'translations.zh-CN.json'
)

function Pause-IfNeeded {
    if (-not $SkipPause) {
        [void](Read-Host '按回车键关闭此窗口')
    }
}

function Test-EqualPath {
    param([string]$Left, [string]$Right)
    if (-not $Left -or -not $Right) { return $false }
    return [IO.Path]::GetFullPath($Left).Equals([IO.Path]::GetFullPath($Right), [StringComparison]::OrdinalIgnoreCase)
}

function Assert-NotReparsePoint {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$Label
    )
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $item = Get-Item -LiteralPath $Path -Force
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw "$Label 不得是符号链接、目录联接或其他重解析点：$Path"
    }
}

function Get-Sha256 {
    param([Parameter(Mandatory)][string]$Path)
    return (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant()
}

function Get-ExpectedShortcut {
    $powerShellPath = Join-Path $PSHOME 'powershell.exe'
    if (-not (Test-Path -LiteralPath $powerShellPath -PathType Leaf)) {
        $powerShellPath = (Get-Command powershell.exe -ErrorAction Stop).Source
    }
    $repairScript = Join-Path $DeploymentDirectory 'Repair-AntigravityLocalization.ps1'
    return [pscustomobject]@{
        TargetPath = [IO.Path]::GetFullPath($powerShellPath)
        Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $repairScript + '"'
        WorkingDirectory = $DeploymentDirectory
    }
}

function Test-ManagedShortcut {
    param(
        [Parameter(Mandatory)]$Shortcut,
        [Parameter(Mandatory)]$Expected
    )
    return (Test-EqualPath -Left $Shortcut.TargetPath -Right $Expected.TargetPath) -and
        ([string]$Shortcut.Arguments -eq [string]$Expected.Arguments) -and
        (Test-EqualPath -Left $Shortcut.WorkingDirectory -Right $Expected.WorkingDirectory)
}

function Read-ValidatedManifest {
    if (-not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) {
        throw "未找到受管安装清单，拒绝删除任何部署文件：$ManifestPath"
    }
    Assert-NotReparsePoint -Path $ManifestPath -Label '安装清单'
    $manifest = Get-Content -LiteralPath $ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ([int]$manifest.format -ne 1 -or
        -not (Test-EqualPath -Left ([string]$manifest.deploymentDirectory) -Right $DeploymentDirectory) -or
        -not (Test-EqualPath -Left ([string]$manifest.shortcutPath) -Right $ShortcutPath)) {
        throw '安装清单格式或路径归属校验失败，拒绝卸载。'
    }

    $entries = @($manifest.files)
    if ($entries.Count -ne $KnownFiles.Count) {
        throw '安装清单中的受管文件数量不正确，拒绝卸载。'
    }
    $entryNames = @($entries | ForEach-Object { [string]$_.name })
    if (@($entryNames | Select-Object -Unique).Count -ne $KnownFiles.Count) {
        throw '安装清单包含重复文件名，拒绝卸载。'
    }
    foreach ($name in $KnownFiles) {
        $entry = @($entries | Where-Object { [string]$_.name -eq $name })
        if ($entry.Count -ne 1 -or [string]$entry[0].sha256 -notmatch '^[0-9a-f]{64}$') {
            throw "安装清单缺少有效的受管文件记录：$name"
        }
    }
    return $manifest
}

try {
    Assert-NotReparsePoint -Path $DeploymentDirectory -Label '部署目录'
    $expectedShortcut = Get-ExpectedShortcut
    $shell = New-Object -ComObject WScript.Shell

    if ($Uninstall) {
        $manifest = Read-ValidatedManifest
        $preserved = $false

        if (Test-Path -LiteralPath $ShortcutPath -PathType Leaf) {
            Assert-NotReparsePoint -Path $ShortcutPath -Label '桌面快捷方式'
            $shortcut = $shell.CreateShortcut($ShortcutPath)
            if (Test-ManagedShortcut -Shortcut $shortcut -Expected $expectedShortcut) {
                Remove-Item -LiteralPath $ShortcutPath -Force
                Write-Host "已删除受管快捷方式：$ShortcutPath"
            } else {
                $preserved = $true
                Write-Host "快捷方式已被修改，已保留：$ShortcutPath" -ForegroundColor Yellow
            }
        }

        foreach ($name in $KnownFiles) {
            $deployed = Join-Path $DeploymentDirectory $name
            if (-not (Test-Path -LiteralPath $deployed)) { continue }
            Assert-NotReparsePoint -Path $deployed -Label '受管部署文件'
            if (-not (Test-Path -LiteralPath $deployed -PathType Leaf)) {
                $preserved = $true
                Write-Host "受管路径已不是普通文件，已保留：$deployed" -ForegroundColor Yellow
                continue
            }
            $entry = @($manifest.files | Where-Object { [string]$_.name -eq $name })[0]
            if ((Get-Sha256 -Path $deployed) -eq [string]$entry.sha256) {
                Remove-Item -LiteralPath $deployed -Force
                Write-Host "已删除哈希匹配的部署文件：$deployed"
            } else {
                $preserved = $true
                Write-Host "部署文件已被修改，已保留：$deployed" -ForegroundColor Yellow
            }
        }

        if (-not $preserved) {
            Remove-Item -LiteralPath $ManifestPath -Force
            if (@(Get-ChildItem -LiteralPath $DeploymentDirectory -Force).Count -eq 0) {
                Remove-Item -LiteralPath $DeploymentDirectory
            } else {
                Write-Host "日志或未知文件仍保留在：$DeploymentDirectory" -ForegroundColor Yellow
            }
        } else {
            Write-Host "安装清单已保留，便于审计未删除的修改项：$ManifestPath" -ForegroundColor Yellow
        }

        Write-Host '卸载完成；Antigravity、当前汉化、备份和日志均未被删除。' -ForegroundColor Green
        Pause-IfNeeded
        exit 0
    }

    New-Item -ItemType Directory -Path $DeploymentDirectory -Force | Out-Null
    Assert-NotReparsePoint -Path $DeploymentDirectory -Label '部署目录'

    if ((Test-Path -LiteralPath $DeploymentDirectory -PathType Container) -and
        -not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) {
        $existingEntries = @(Get-ChildItem -LiteralPath $DeploymentDirectory -Force)
        $allowedLegacyNames = @($KnownFiles) + @('repair.log')
        $unknownEntries = @($existingEntries | Where-Object { $_.Name -notin $allowedLegacyNames })
        if ($unknownEntries.Count -gt 0) {
            throw "旧部署目录包含未知文件，拒绝覆盖：$($unknownEntries.Name -join ', ')"
        }
        $legacyLogPath = Join-Path $DeploymentDirectory 'repair.log'
        if (Test-Path -LiteralPath $legacyLogPath) {
            if (-not (Test-Path -LiteralPath $legacyLogPath -PathType Leaf)) {
                throw "旧版 repair.log 不是普通文件，拒绝迁移：$legacyLogPath"
            }
            Assert-NotReparsePoint -Path $legacyLogPath -Label '旧版 repair.log'
        }
        if ($existingEntries.Count -gt 0) {
            Write-Host '检测到仅含旧版脚本/日志的部署目录，将安全迁移并建立受管安装清单。' -ForegroundColor Yellow
        }
    }
    $existingManifest = $null
    if (Test-Path -LiteralPath $ManifestPath -PathType Leaf) {
        $existingManifest = Read-ValidatedManifest
        foreach ($entry in @($existingManifest.files)) {
            $existingFile = Join-Path $DeploymentDirectory ([string]$entry.name)
            if (-not (Test-Path -LiteralPath $existingFile -PathType Leaf)) {
                throw "受管部署文件缺失或类型已改变，拒绝重装：$existingFile"
            }
            Assert-NotReparsePoint -Path $existingFile -Label '既有受管部署文件'
            if ((Get-Sha256 -Path $existingFile) -ne [string]$entry.sha256) {
                throw "受管部署文件已被修改，拒绝重装覆盖：$existingFile"
            }
        }
    }

    $replaceExistingShortcut = $false
    if (Test-Path -LiteralPath $ShortcutPath -PathType Leaf) {
        Assert-NotReparsePoint -Path $ShortcutPath -Label '既有桌面快捷方式'
        $existingShortcut = $shell.CreateShortcut($ShortcutPath)
        if (-not (Test-ManagedShortcut -Shortcut $existingShortcut -Expected $expectedShortcut)) {
            throw "同名快捷方式不属于本工具，拒绝覆盖：$ShortcutPath"
        }
        $replaceExistingShortcut = $true
    }

    $manifestEntries = @()
    foreach ($name in $KnownFiles) {
        $source = Join-Path $PSScriptRoot $name
        if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
            throw "安装包缺少文件：$source"
        }
        Assert-NotReparsePoint -Path $source -Label '安装包源码'
        $destination = Join-Path $DeploymentDirectory $name
        Assert-NotReparsePoint -Path $destination -Label '既有部署文件'
        $sourceHash = Get-Sha256 -Path $source
        if (Test-Path -LiteralPath $destination -PathType Leaf) {
            $existingHash = Get-Sha256 -Path $destination
            if ($existingManifest -and $existingHash -ne $sourceHash) {
                Remove-Item -LiteralPath $destination -Force
            } elseif (-not $existingManifest) {
                Remove-Item -LiteralPath $destination -Force
            }
        }
        if (-not (Test-Path -LiteralPath $destination -PathType Leaf)) {
            Copy-Item -LiteralPath $source -Destination $destination
        }
        $destinationHash = Get-Sha256 -Path $destination
        if ($sourceHash -ne $destinationHash) {
            throw "部署后校验失败：$destination"
        }
        $manifestEntries += [ordered]@{ name = $name; sha256 = $destinationHash }
    }

    $manifest = [ordered]@{
        format = 1
        installedAt = (Get-Date).ToUniversalTime().ToString('o')
        deploymentDirectory = $DeploymentDirectory
        shortcutPath = $ShortcutPath
        files = $manifestEntries
    }
    $manifestTemp = $ManifestPath + '.writing'
    if (Test-Path -LiteralPath $manifestTemp) {
        Assert-NotReparsePoint -Path $manifestTemp -Label '临时安装清单'
        Remove-Item -LiteralPath $manifestTemp -Force
    }
    $manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $manifestTemp -Encoding UTF8
    if (Test-Path -LiteralPath $ManifestPath) {
        Assert-NotReparsePoint -Path $ManifestPath -Label '既有安装清单'
        Remove-Item -LiteralPath $ManifestPath -Force
    }
    Move-Item -LiteralPath $manifestTemp -Destination $ManifestPath

    if ($replaceExistingShortcut) {
        # 删除当前目录项可断开潜在 NTFS 硬链接，避免 Save() 改写其他路径的同一文件记录。
        Remove-Item -LiteralPath $ShortcutPath -Force
    }
    $shortcut = $shell.CreateShortcut($ShortcutPath)
    $shortcut.TargetPath = $expectedShortcut.TargetPath
    $shortcut.Arguments = $expectedShortcut.Arguments
    $shortcut.WorkingDirectory = $expectedShortcut.WorkingDirectory
    $shortcut.Description = '检查版本、校验下载并安全恢复 Antigravity 中文汉化'
    $antigravityExe = Join-Path $env:LOCALAPPDATA 'Programs\antigravity\Antigravity.exe'
    if (Test-Path -LiteralPath $antigravityExe -PathType Leaf) {
        $shortcut.IconLocation = "$antigravityExe,0"
    }
    $shortcut.Save()

    if (-not (Test-Path -LiteralPath $ShortcutPath -PathType Leaf)) {
        throw "快捷方式创建失败：$ShortcutPath"
    }
    $verifiedShortcut = $shell.CreateShortcut($ShortcutPath)
    if (-not (Test-ManagedShortcut -Shortcut $verifiedShortcut -Expected $expectedShortcut)) {
        throw '快捷方式创建后校验失败。'
    }

    Write-Host '安装完成。' -ForegroundColor Green
    Write-Host "桌面入口：$ShortcutPath"
    Write-Host "开源脚本副本：$DeploymentDirectory"
    Write-Host "受管安装清单：$ManifestPath"
    Write-Host '以后 Antigravity 更新导致汉化失效时，双击桌面入口即可。'
    Pause-IfNeeded
    exit 0
} catch {
    Write-Host ('安装/卸载失败：' + $_.Exception.Message) -ForegroundColor Red
    Pause-IfNeeded
    exit 1
}
