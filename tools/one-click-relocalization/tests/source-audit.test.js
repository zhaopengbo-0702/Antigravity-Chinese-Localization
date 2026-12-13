'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const toolRoot = path.resolve(__dirname, '..');
const repositoryRoot = path.resolve(__dirname, '..', '..', '..');
const repairPath = path.join(toolRoot, 'scripts', 'Repair-AntigravityLocalization.ps1');
const installerPath = path.join(toolRoot, 'scripts', 'Install-AntigravityLocalizationShortcut.ps1');
const patcherPath = path.join(toolRoot, 'scripts', 'Patch-AntigravityAsar.js');

function readTool(relativePath) {
  return fs.readFileSync(path.join(toolRoot, relativePath), 'utf8');
}

function inventory(directory = repositoryRoot) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      const relativeDirectory = path.relative(repositoryRoot, absolutePath).split(path.sep).join('/');
      if (
        entry.name === '.git'
        || entry.name === 'node_modules'
        || relativeDirectory === 'extracted'
        || relativeDirectory.startsWith('extracted/')
      ) {
        continue;
      }
      files.push(...inventory(absolutePath));
    } else if (entry.isFile()) {
      const relativeFile = path.relative(repositoryRoot, absolutePath).split(path.sep).join('/');
      if (
        /^release-assets\/(?:app\.asar(?:\.ready)?|default\.zip|manifest\.json|SHA256SUMS\.txt|RELEASE_NOTES_[^/]+\.md)$/i.test(relativeFile)
      ) {
        continue;
      }
      files.push(absolutePath);
    }
  }
  return files.sort();
}

function relative(absolutePath) {
  return path.relative(repositoryRoot, absolutePath).split(path.sep).join('/');
}

function assertOrdered(source, labelsAndNeedles) {
  let previousIndex = -1;
  for (const [label, needle] of labelsAndNeedles) {
    const index = source.indexOf(needle, previousIndex + 1);
    assert.notEqual(index, -1, `Missing ${label}: ${needle}`);
    assert.ok(index > previousIndex, `${label} must occur after the preceding safety step`);
    previousIndex = index;
  }
}

const sourceFiles = inventory();
const textExtensions = new Set([
  '', '.bat', '.gitattributes', '.gitignore', '.js', '.json', '.md', '.ps1', '.txt', '.yaml', '.yml',
]);

test('PowerShell and README sources contain no literal user-profile paths', () => {
  const candidates = sourceFiles.filter(file => {
    const name = path.basename(file);
    return path.extname(file).toLowerCase() === '.ps1' || /^README(?:\.[^.]+)?\.md$/i.test(name);
  });
  const findings = [];
  const personalPath = /C:\\Users\\[^\\\r\n]+/gi;

  for (const file of candidates) {
    const contents = fs.readFileSync(file, 'utf8');
    for (const match of contents.matchAll(personalPath)) {
      findings.push(`${relative(file)}: ${match[0]}`);
    }
  }

  assert.deepEqual(findings, [], `Literal personal paths found:\n${findings.join('\n')}`);
});

test('repository sources contain no credential-shaped tokens or private keys', () => {
  const credentialPatterns = [
    ['GitHub classic token', /gh[opusr]_[A-Za-z0-9]{36,255}/g],
    ['GitHub fine-grained token', /github_pat_[A-Za-z0-9_]{60,255}/g],
    ['AWS access key', /(?:AKIA|ASIA)[A-Z0-9]{16}/g],
    ['Google API key', /AIza[0-9A-Za-z_-]{35}/g],
    ['OpenAI-style secret', /\bsk-[A-Za-z0-9_-]{20,}/g],
    ['GitLab token', /glpat-[A-Za-z0-9_-]{20,}/g],
    ['Slack token', /xox[baprs]-[A-Za-z0-9-]{20,}/g],
    ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g],
    [
      'assigned secret',
      /(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password)\s*[:=]\s*['"][A-Za-z0-9_./+=-]{16,}['"]/gi,
    ],
    [
      'private key',
      new RegExp(['-{5}BEGIN ', '(?:RSA |EC |DSA |OPENSSH )?', 'PRIVATE KEY-{5}'].join(''), 'g'),
    ],
    [
      'PGP private key',
      new RegExp(['-{5}BEGIN PGP ', 'PRIVATE KEY BLOCK-{5}'].join(''), 'g'),
    ],
  ];
  const findings = [];

  for (const file of sourceFiles) {
    const extension = path.extname(file).toLowerCase();
    if (!textExtensions.has(extension) && !['LICENSE', 'SECURITY'].includes(path.basename(file))) {
      continue;
    }
    const contents = fs.readFileSync(file, 'utf8');
    for (const [label, pattern] of credentialPatterns) {
      pattern.lastIndex = 0;
      if (pattern.test(contents)) {
        findings.push(`${relative(file)}: ${label}`);
      }
    }
  }

  assert.deepEqual(findings, [], `Credential-shaped content found:\n${findings.join('\n')}`);
});

test('repair script defaults to the community repository and requires unique release assets', () => {
  const repair = fs.readFileSync(repairPath, 'utf8');

  assert.match(
    repair,
    /\$DefaultRepository\s*=\s*'antigravity-cn-community\/Antigravity-Chinese-Localization'/,
  );
  assert.match(repair, /\$asset\s*=\s*@\(\$Release\.assets\s*\|\s*Where-Object/);
  assert.match(repair, /if\s*\(\$asset\.Count\s*-ne\s*1\)/);
  assert.match(repair, /Get-Asset\s+-Release\s+\$release\s+-Name\s+'app\.asar'/);
  assert.match(repair, /Get-Asset\s+-Release\s+\$release\s+-Name\s+'SHA256SUMS\.txt'/);
});

test('repair script performs strict three-way SHA-256 validation before mutation', () => {
  const repair = fs.readFileSync(repairPath, 'utf8');

  assert.match(repair, /\$apiDigest\s*=\s*\[string\]\$releaseAsar\.digest/);
  assert.match(repair, /\$apiDigest\s+-notmatch\s+'\^sha256:\(\[0-9a-fA-F\]\{64\}\)\$'/);
  assert.match(repair, /\$Matches\[1\]\.ToLowerInvariant\(\)\s*-ne\s*\$expectedHash/);
  assert.match(repair, /\$downloadedHash\s*=\s*Get-Sha256\s+-Path\s+\$downloadedAsar/);
  assert.match(repair, /\$downloadedHash\s*-ne\s*\$expectedHash/);

  assertOrdered(repair, [
    ['manifest SHA-256 extraction', '$expectedHash = $checksumMatch.Groups[1].Value.ToLowerInvariant()'],
    ['GitHub API digest validation', "$apiDigest -notmatch '^sha256:([0-9a-fA-F]{64})$'"],
    ['API-to-manifest comparison', '$Matches[1].ToLowerInvariant() -ne $expectedHash'],
    ['downloaded-file SHA-256 calculation', '$downloadedHash = Get-Sha256 -Path $downloadedAsar'],
    ['downloaded-file-to-manifest comparison', '$downloadedHash -ne $expectedHash'],
    ['translation payload validation', 'if (-not (Test-ArchiveStrings -ArchivePath $candidateAsar'],
    ['read-only exit gate', 'if ($CheckOnly)'],
    ['Antigravity stop call', '        Stop-Antigravity'],
    ['installation-directory staging write', 'Copy-Item -LiteralPath $candidateAsar -Destination $stagePath'],
  ]);
});

test('repair script exposes safe modes, backup, staging verification, and rollback', () => {
  const repair = fs.readFileSync(repairPath, 'utf8');

  assert.match(repair, /\[switch\]\$CheckOnly/);
  assert.match(repair, /\[switch\]\$NoRestart/);
  assert.match(repair, /if\s*\(\$CheckOnly\)/);
  assert.match(repair, /if\s*\(\$changed\s*-and\s*-not\s+\$NoRestart\)/);
  assert.doesNotMatch(repair, /remote-debugging/i);

  assertOrdered(repair, [
    ['timestamped backup path', '$backupPath = Join-Path $ResourcesDir "app.asar.before-localization-$ClientVersion-$timestamp.bak"'],
    ['staging copy', 'Copy-Item -LiteralPath $candidateAsar -Destination $stagePath'],
    ['staging hash verification', '(Get-Sha256 -Path $stagePath) -ne $candidateHash'],
    ['original-to-backup move', 'Move-Item -LiteralPath $TargetAsar -Destination $backupPath'],
    ['staged-to-target move', 'Move-Item -LiteralPath $stagePath -Destination $TargetAsar'],
    ['installed hash verification', '(Get-Sha256 -Path $TargetAsar) -ne $candidateHash'],
    ['rollback guard', '$movedOriginal -and -not (Test-Path -LiteralPath $TargetAsar)'],
    ['backup restoration', 'Move-Item -LiteralPath $backupPath -Destination $TargetAsar'],
  ]);
});

test('repair script validates ASAR package versions before any process or file mutation', () => {
  const repair = fs.readFileSync(repairPath, 'utf8');

  assert.match(repair, /function\s+Get-AsarPackageVersion\s*\{/);
  assert.match(repair, /\$packageInfo\s*=\s*\$header\.files\.'package\.json'/);
  assert.match(repair, /\$version\s*=\s*\[string\]\$package\.version/);
  assert.match(repair, /\$version\s+-notmatch\s+'\^\\d\+\\\.\\d\+\\\.\\d\+\$'/);
  assert.match(repair, /\$downloadedVersion\s*=\s*Get-AsarPackageVersion\s+-ArchivePath\s+\$downloadedAsar/);
  assert.match(repair, /\$downloadedVersion\s+-ne\s+\$ClientVersion/);
  assert.match(repair, /\$customVersion\s*=\s*Get-AsarPackageVersion\s+-ArchivePath\s+\$customAsar/);
  assert.match(repair, /\$customVersion\s+-ne\s+\$ClientVersion/);

  assertOrdered(repair, [
    ['downloaded ASAR version extraction', '$downloadedVersion = Get-AsarPackageVersion -ArchivePath $downloadedAsar'],
    ['downloaded ASAR version comparison', '$downloadedVersion -ne $ClientVersion'],
    ['patched ASAR version extraction', '$customVersion = Get-AsarPackageVersion -ArchivePath $customAsar'],
    ['patched ASAR version comparison', '$customVersion -ne $ClientVersion'],
    ['read-only gate after version checks', 'if ($CheckOnly)'],
    ['process validation after version checks', '[void](Get-ValidatedAntigravityProcesses)'],
    ['process stop after validation', 'Stop-Antigravity'],
    ['installation staging after validation', 'Copy-Item -LiteralPath $candidateAsar -Destination $stagePath'],
  ]);
});

test('repair script constrains release downloads by URL, redirect host, and byte limits', () => {
  const repair = fs.readFileSync(repairPath, 'utf8');

  assert.match(repair, /\$MaxAsarBytes\s*=\s*100MB/);
  assert.match(repair, /\$MaxChecksumBytes\s*=\s*1MB/);
  assert.match(repair, /function\s+Get-ExpectedAssetUri\s*\{/);
  assert.match(repair, /\$expectedPath\s*=\s*"\/\$Repository\/releases\/download\/\$ReleaseTag\/\$Name"/);
  assert.match(
    repair,
    /\$uri\.Scheme\s+-ne\s+'https'\s+-or\s+\$uri\.Host\s+-ne\s+'github\.com'\s+-or\s+\$uri\.AbsolutePath\s+-ne\s+\$expectedPath/,
  );
  assert.match(
    repair,
    /\$sourceUri\.Scheme\s+-ne\s+'https'\s+-or\s+\$sourceUri\.Host\s+-ne\s+'github\.com'/,
  );
  assert.match(repair, /\$handler\.MaxAutomaticRedirections\s*=\s*5/);
  assert.match(
    repair,
    /\$allowedFinalHost\s*=\s*\$finalUri\.Host\s+-eq\s+'github\.com'\s+-or\s+\$finalUri\.Host\.EndsWith\('\.githubusercontent\.com'/,
  );
  assert.match(repair, /\$finalUri\.Scheme\s+-ne\s+'https'\s+-or\s+-not\s+\$allowedFinalHost/);
  assert.match(repair, /\$contentLength\.Value\s+-gt\s+\$MaxBytes/);
  assert.match(repair, /if\s*\(\$total\s+-gt\s+\$MaxBytes\)/);
  assert.match(repair, /\[IO\.File\]::Open\(\$Destination,\s*\[IO\.FileMode\]::CreateNew/);

  assertOrdered(repair, [
    ['release ASAR API size check', '[long]$releaseAsar.size -le 0 -or [long]$releaseAsar.size -gt $MaxAsarBytes'],
    ['checksum API size check', '[long]$checksumsAsset.size -le 0 -or [long]$checksumsAsset.size -gt $MaxChecksumBytes'],
    ['fixed ASAR asset URL validation', "$releaseAsarUri = Get-ExpectedAssetUri -Asset $releaseAsar -Name 'app.asar'"],
    ['fixed checksum asset URL validation', "$checksumsUri = Get-ExpectedAssetUri -Asset $checksumsAsset -Name 'SHA256SUMS.txt'"],
    ['bounded ASAR download', 'Download-File -Uri $releaseAsarUri -Destination $downloadedAsar -MaxBytes $MaxAsarBytes'],
    ['bounded checksum download', 'Download-File -Uri $checksumsUri -Destination $checksumsPath -MaxBytes $MaxChecksumBytes'],
  ]);
});

test('repair script only stops Antigravity processes whose executable path matches ExePath', () => {
  const repair = fs.readFileSync(repairPath, 'utf8');

  assert.match(repair, /function\s+Get-ValidatedAntigravityProcesses\s*\{/);
  assert.equal(
    [...repair.matchAll(/Get-Process\s+-Name\s+'Antigravity'/g)].length,
    1,
    'All Antigravity process discovery must be centralized in the path validator',
  );
  assert.match(repair, /\$processPath\s*=\s*\[IO\.Path\]::GetFullPath\(\[string\]\$process\.Path\)/);
  assert.match(
    repair,
    /\$processPath\.Equals\(\$ExePath,\s*\[StringComparison\]::OrdinalIgnoreCase\)/,
  );
  assert.match(repair, /function\s+Stop-Antigravity[\s\S]*?\$processes\s*=\s*@\(Get-ValidatedAntigravityProcesses\)/);
  assert.match(repair, /\$remaining\s*=\s*@\(Get-ValidatedAntigravityProcesses\)/);
});

test('repair script restores and re-verifies the original hash after final hash failure', () => {
  const repair = fs.readFileSync(repairPath, 'utf8');
  const failedCandidateRemoval = ['Remove', '-Item -LiteralPath $TargetAsar -Force'].join('');

  assert.match(repair, /\$originalHash\s*=\s*\$installedHash/);
  assert.match(repair, /\(Get-Sha256\s+-Path\s+\$TargetAsar\)\s*-ne\s*\$originalHash/);
  assertOrdered(repair, [
    ['original hash capture', '$originalHash = $installedHash'],
    ['candidate installation', 'Move-Item -LiteralPath $stagePath -Destination $TargetAsar'],
    ['final candidate hash verification', '(Get-Sha256 -Path $TargetAsar) -ne $candidateHash'],
    ['failed candidate removal', failedCandidateRemoval],
    ['backup restoration', 'Move-Item -LiteralPath $backupPath -Destination $TargetAsar'],
    ['restored original hash verification', '(Get-Sha256 -Path $TargetAsar) -ne $originalHash'],
  ]);
});

test('installer deploys only the allowlisted sources and preserves local state', () => {
  const installer = fs.readFileSync(installerPath, 'utf8');
  const allowlistBlock = installer.match(/\$KnownFiles\s*=\s*@\(([\s\S]*?)\)/);
  assert.ok(allowlistBlock, 'Installer must declare $KnownFiles as a literal array');

  const allowlist = [...allowlistBlock[1].matchAll(/['"]([^'"]+)['"]/g)].map(match => match[1]);
  assert.deepEqual(allowlist, [
    'Repair-AntigravityLocalization.ps1',
    'Patch-AntigravityAsar.js',
    'translations.zh-CN.json',
  ]);

  assert.doesNotMatch(installer, /Remove-Item[^\r\n]*repair\.log/i);
  assert.doesNotMatch(installer, /Remove-Item[^\r\n]*-Recurse/i);

  const deploymentDeletes = [...installer.matchAll(/Remove-Item\s+-LiteralPath\s+\$DeploymentDirectory\b/g)];
  assert.equal(deploymentDeletes.length, 1, 'Deployment directory must have exactly one guarded deletion');
  assertOrdered(installer, [
    ['empty-directory guard', 'if (@(Get-ChildItem -LiteralPath $DeploymentDirectory -Force).Count -eq 0)'],
    ['guarded deployment-directory deletion', 'Remove-Item -LiteralPath $DeploymentDirectory'],
    ['non-empty preservation branch', '} else {'],
  ]);
});

test('installer fixes managed paths and validates its install manifest', () => {
  const installer = fs.readFileSync(installerPath, 'utf8');
  const parameterBlock = installer.match(/param\(([\s\S]*?)\)\s*\r?\n\s*\$ErrorActionPreference/);
  assert.ok(parameterBlock, 'Installer must have a recognizable parameter block');
  assert.doesNotMatch(parameterBlock[1], /\$DeploymentDirectory|\$ShortcutPath/);

  assert.match(
    installer,
    /\$DeploymentDirectory\s*=\s*\[IO\.Path\]::GetFullPath\(\(Join-Path\s+\$env:LOCALAPPDATA\s+'AntigravityLocalizationRepair'\)\)/,
  );
  assert.match(
    installer,
    /\$ShortcutPath\s*=\s*\[IO\.Path\]::GetFullPath\(\(Join-Path\s+\(\[Environment\]::GetFolderPath\('Desktop'\)\)\s+'反重力一键重新汉化\.lnk'\)\)/,
  );
  assert.match(installer, /\$ManifestPath\s*=\s*Join-Path\s+\$DeploymentDirectory\s+'install-manifest\.json'/);
  assert.match(installer, /function\s+Read-ValidatedManifest\s*\{/);
  assert.match(installer, /\[int\]\$manifest\.format\s*-ne\s*1/);
  assert.match(installer, /Test-EqualPath\s+-Left\s+\(\[string\]\$manifest\.deploymentDirectory\)\s+-Right\s+\$DeploymentDirectory/);
  assert.match(installer, /Test-EqualPath\s+-Left\s+\(\[string\]\$manifest\.shortcutPath\)\s+-Right\s+\$ShortcutPath/);
  assert.match(installer, /\$entries\.Count\s*-ne\s*\$KnownFiles\.Count/);
  assert.match(installer, /\$entry\[0\]\.sha256\s+-notmatch\s+'\^\[0-9a-f\]\{64\}\$'/);
  assert.match(installer, /\$manifestEntries\s*\+=\s*\[ordered\]@\{\s*name\s*=\s*\$name;\s*sha256\s*=\s*\$destinationHash\s*\}/);
  assert.match(installer, /\$allowedLegacyNames\s*=\s*@\(\$KnownFiles\)\s*\+\s*@\('repair\.log'\)/);
  assert.match(installer, /\$unknownEntries\s*=\s*@\(\$existingEntries\s*\|\s*Where-Object/);
  assert.match(installer, /旧部署目录包含未知文件，拒绝覆盖/);
  assert.match(installer, /\$existingManifest\s*=\s*Read-ValidatedManifest/);
  assert.match(installer, /受管部署文件已被修改，拒绝重装覆盖/);
  assert.match(installer, /Remove-Item\s+-LiteralPath\s+\$destination\s+-Force/);
  assert.doesNotMatch(installer, /Copy-Item[^\r\n]*-Force/);
});

test('installer uninstall deletes only hash-matched files and retains modified items', () => {
  const installer = fs.readFileSync(installerPath, 'utf8');
  const managedDelete = ['Remove', '-Item -LiteralPath $deployed -Force'].join('');

  assert.equal(installer.split(managedDelete).length - 1, 1);
  assert.match(
    installer,
    /if\s*\(\(Get-Sha256\s+-Path\s+\$deployed\)\s*-eq\s*\[string\]\$entry\.sha256\)\s*\{[\s\S]*?\$deployed\s+-Force[\s\S]*?\}\s*else\s*\{\s*\$preserved\s*=\s*\$true/,
  );
  assert.match(installer, /快捷方式已被修改，已保留/);
  assert.match(installer, /部署文件已被修改，已保留/);
  assert.match(installer, /if\s*\(-not\s+\$preserved\)[\s\S]*?\$ManifestPath\s+-Force/);
  assert.match(installer, /安装清单已保留，便于审计未删除的修改项/);
});

test('repair logging unlinks existing entries and retains one exclusively created writer handle', () => {
  const repair = fs.readFileSync(repairPath, 'utf8');

  assert.match(
    repair,
    /\$StateDir\s*=\s*\[IO\.Path\]::GetFullPath\(\(Join-Path\s+\$env:LOCALAPPDATA\s+'AntigravityLocalizationRepair'\)\)/,
  );
  assert.match(repair, /function\s+Initialize-RepairLog\s*\{/);
  assert.match(repair, /Assert-NotReparsePoint\s+-Path\s+\$StateDir\s+-Label\s+'日志状态目录'/);
  assert.doesNotMatch(repair, /Add-Content\s+-LiteralPath\s+\$LogPath/);
  assert.match(repair, /\$script:LogWriter\.WriteLine\(\$line\)/);
  assert.match(repair, /\$script:LogWriter\.Flush\(\)/);

  assertOrdered(repair, [
    ['existing log type check', 'if (-not (Test-Path -LiteralPath $LogPath -PathType Leaf))'],
    ['existing log reparse-point check', "Assert-NotReparsePoint -Path $LogPath -Label '既有修复日志'"],
    ['existing log directory-entry removal', 'Remove-Item -LiteralPath $LogPath -Force'],
    ['exclusive new log creation', '[IO.FileMode]::CreateNew'],
    ['retained stream writer', '$script:LogWriter = [IO.StreamWriter]::new'],
  ]);
  const normalizedRepair = repair.replace(/\r\n/g, '\n');
  assertOrdered(normalizedRepair, [
    ['repair try block', 'try {\n    Initialize-RepairLog'],
    ['first repair log write', "Write-RepairLog '开始检查 Antigravity 汉化状态。'"],
  ]);
});

test('installer validates legacy logs and unlinks a managed shortcut before recreating it', () => {
  const installer = fs.readFileSync(installerPath, 'utf8');

  assert.match(installer, /\$legacyLogPath\s*=\s*Join-Path\s+\$DeploymentDirectory\s+'repair\.log'/);
  assert.match(installer, /Test-Path\s+-LiteralPath\s+\$legacyLogPath\s+-PathType\s+Leaf/);
  assert.match(installer, /Assert-NotReparsePoint\s+-Path\s+\$legacyLogPath\s+-Label\s+'旧版 repair\.log'/);

  const finalCreate = installer.lastIndexOf('$shortcut = $shell.CreateShortcut($ShortcutPath)');
  const finalRemove = installer.lastIndexOf('Remove-Item -LiteralPath $ShortcutPath -Force');
  const finalSave = installer.lastIndexOf('$shortcut.Save()');
  assert.ok(finalRemove >= 0, 'installer must unlink an existing managed shortcut');
  assert.ok(finalCreate > finalRemove, 'shortcut must be recreated only after the existing directory entry is removed');
  assert.ok(finalSave > finalCreate, 'shortcut must be saved only after recreation');
});

test('Windows repair log hard links and state-directory junctions cannot write outside local state', {
  skip: process.platform !== 'win32',
}, t => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'antigravity-link-safety-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

  const powershell = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  const runRepair = localAppData => spawnSync(powershell, [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    repairPath,
    '-CheckOnly',
    '-SkipPause',
  ], {
    cwd: toolRoot,
    env: { ...process.env, LOCALAPPDATA: localAppData },
    encoding: 'utf8',
    windowsHide: true,
  });

  const hardLinkRoot = path.join(tempRoot, 'hard-link');
  const stateDirectory = path.join(hardLinkRoot, 'AntigravityLocalizationRepair');
  fs.mkdirSync(stateDirectory, { recursive: true });
  const sentinel = path.join(hardLinkRoot, 'outside-sentinel.txt');
  const sentinelBytes = Buffer.from('outside target must remain byte-identical\r\n', 'utf8');
  fs.writeFileSync(sentinel, sentinelBytes);
  const logPath = path.join(stateDirectory, 'repair.log');
  fs.linkSync(sentinel, logPath);
  assert.equal(fs.statSync(sentinel).nlink, 2);

  const hardLinkResult = runRepair(hardLinkRoot);
  assert.equal(hardLinkResult.status, 1, hardLinkResult.stderr || hardLinkResult.stdout);
  assert.deepEqual(fs.readFileSync(sentinel), sentinelBytes, 'external hard-link target must not be modified');
  assert.equal(fs.statSync(sentinel).nlink, 1, 'external target must be detached from the managed log path');
  assert.equal(fs.statSync(logPath).nlink, 1, 'new repair.log must use its own file record');
  assert.notEqual(
    fs.statSync(sentinel, { bigint: true }).ino,
    fs.statSync(logPath, { bigint: true }).ino,
    'new repair.log must not share the external target inode',
  );
  assert.match(fs.readFileSync(logPath, 'utf8'), /未找到 Antigravity/);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(sentinel)).digest('hex'),
    crypto.createHash('sha256').update(sentinelBytes).digest('hex'));

  const junctionRoot = path.join(tempRoot, 'junction');
  const externalDirectory = path.join(tempRoot, 'junction-target');
  const junctionState = path.join(junctionRoot, 'AntigravityLocalizationRepair');
  fs.mkdirSync(junctionRoot, { recursive: true });
  fs.mkdirSync(externalDirectory, { recursive: true });
  const junctionSentinel = path.join(externalDirectory, 'sentinel.txt');
  fs.writeFileSync(junctionSentinel, sentinelBytes);
  fs.symlinkSync(externalDirectory, junctionState, 'junction');

  const junctionResult = runRepair(junctionRoot);
  assert.equal(junctionResult.status, 1, junctionResult.stderr || junctionResult.stdout);
  assert.deepEqual(fs.readFileSync(junctionSentinel), sentinelBytes);
  assert.equal(fs.existsSync(path.join(externalDirectory, 'repair.log')), false,
    'a state-directory junction must not receive a repair log');
});

test('patcher confines output to a verified temporary directory and creates it exclusively', () => {
  const patcher = fs.readFileSync(patcherPath, 'utf8');

  assert.match(patcher, /const\s+inputParent\s*=\s*fs\.realpathSync\.native\(path\.dirname\(inputPath\)\)/);
  assert.match(patcher, /const\s+outputParent\s*=\s*fs\.realpathSync\.native\(path\.dirname\(outputPath\)\)/);
  assert.match(patcher, /const\s+tempRoot\s*=\s*fs\.realpathSync\.native\(os\.tmpdir\(\)\)/);
  assert.match(patcher, /normalize\(inputParent\)\s*!==\s*normalize\(outputParent\)/);
  assert.match(patcher, /!isInside\(normalize\(tempRoot\),\s*normalize\(outputParent\)\)/);
  assert.match(patcher, /if\s*\(fs\.existsSync\(outputPath\)\)/);
  assert.match(patcher, /const\s+temporaryOutput\s*=\s*outputPath\s*\+\s*'\.writing'/);
  assert.match(patcher, /if\s*\(fs\.existsSync\(temporaryOutput\)\)/);
  assert.match(patcher, /fs\.openSync\(temporaryOutput,\s*'wx'\)/);
  assert.match(patcher, /fs\.renameSync\(temporaryOutput,\s*outputPath\)/);
  assert.match(patcher, /fs\.unlinkSync\(temporaryOutput\)/);
});

test('patcher enforces safe integers and archive complexity limits', () => {
  const patcher = fs.readFileSync(patcherPath, 'utf8');

  for (const declaration of [
    /const\s+MAX_ARCHIVE_BYTES\s*=\s*100\s*\*\s*1024\s*\*\s*1024/,
    /const\s+MAX_HEADER_BYTES\s*=\s*16\s*\*\s*1024\s*\*\s*1024/,
    /const\s+MAX_PACKED_FILES\s*=\s*100000/,
    /const\s+MAX_TREE_DEPTH\s*=\s*64/,
    /const\s+MAX_BLOCK_SIZE\s*=\s*16\s*\*\s*1024\s*\*\s*1024/,
  ]) {
    assert.match(patcher, declaration);
  }

  assert.match(patcher, /inputStat\.size\s*>\s*MAX_ARCHIVE_BYTES/);
  assert.match(patcher, /jsonSize\s*===\s*0\s*\|\|\s*jsonSize\s*>\s*MAX_HEADER_BYTES/);
  assert.match(patcher, /depth\s*>\s*MAX_TREE_DEPTH/);
  assert.match(patcher, /packedFileCount\s*>\s*MAX_PACKED_FILES/);
  assert.match(patcher, /Number\.isSafeInteger\(numericOffset\)[\s\S]*?Number\.isSafeInteger\(numericSize\)/);
  assert.match(patcher, /Number\.isSafeInteger\(oldStart\)[\s\S]*?Number\.isSafeInteger\(oldEnd\)/);
  assert.match(patcher, /Number\.isSafeInteger\(nextOffset\)\s*\|\|\s*nextOffset\s*>\s*MAX_ARCHIVE_BYTES/);
  assert.match(patcher, /Number\.isSafeInteger\(priorBlockSize\)[\s\S]*?priorBlockSize\s*<=\s*MAX_BLOCK_SIZE/);
  assert.match(patcher, /stagedOutput\.length\s*>\s*MAX_ARCHIVE_BYTES/);
});

test('tool and repository .gitignore files exclude local packages, logs, and shortcuts', () => {
  const ignored = new Set(
    readTool('.gitignore')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line && !line.startsWith('#')),
  );

  for (const pattern of ['*.asar', '*.asar.*', '*.log', '*.lnk']) {
    assert.ok(ignored.has(pattern), `.gitignore is missing ${pattern}`);
  }

  const repositoryIgnored = new Set(
    fs.readFileSync(path.join(repositoryRoot, '.gitignore'), 'utf8')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line && !line.startsWith('#')),
  );
  for (const pattern of ['*.log', '*.lnk']) {
    assert.ok(repositoryIgnored.has(pattern), `repository .gitignore is missing ${pattern}`);
  }
  assert.ok(repositoryIgnored.has('!app.asar.ready'), 'repository .gitignore must keep root app.asar.ready tracked');
});

test('repository contains no generated ASAR, log, or shortcut artifacts except root app.asar.ready', () => {
  const artifacts = sourceFiles
    .map(relative)
    .filter(file => {
      if (file === 'app.asar.ready') {
        return false;
      }
      const name = path.basename(file);
      return /\.asar/i.test(name) || /\.(?:log|lnk)$/i.test(name);
    });

  assert.deepEqual(artifacts, [], `Generated artifacts found:\n${artifacts.join('\n')}`);
});
