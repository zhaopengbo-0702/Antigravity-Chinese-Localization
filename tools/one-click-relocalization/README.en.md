# Antigravity One-Click Relocalization (Bundled with the Full Localization Project)

[中文](README.md)

[![CI](https://github.com/zhaopengbo-0702/Antigravity-Chinese-Localization/actions/workflows/ci.yml/badge.svg)](https://github.com/zhaopengbo-0702/Antigravity-Chinese-Localization/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/project--authored%20source-MIT-blue.svg)](LICENSE)

An auditable, rollback-aware Windows repair launcher published together with this repository's full localization source, dictionary, control center, and tests. It detects the installed client version, downloads the **exact matching** release from [`antigravity-cn-community/Antigravity-Chinese-Localization`](https://github.com/antigravity-cn-community/Antigravity-Chinese-Localization) by default, verifies it, backs up and replaces `app.asar`, then restarts Antigravity.

This tool directory publishes project-authored scripts, supplemental translations, tests, and documentation. The full project root also retains the community project's existing `app.asar.ready` and `extracted/` content so the complete localization can be reproduced and released. Those Google/third-party-derived files are **not relicensed by this tool's MIT license**; see the third-party notices in the root and this directory.

> A personal fork still uses the community repository's Releases by default. Maintainers may explicitly set `ANTIGRAVITY_LOCALIZATION_REPOSITORY=owner/repository` for a compatible fork Release; ordinary users do not need this setting.

## One-click setup

1. Use **Code → Download ZIP** on GitHub and extract the whole archive.
2. Double-click `安装一键重新汉化快捷方式.bat` in the repository root.
3. Use the new desktop shortcut whenever an official update removes localization.

> PowerShell may warn about an unknown publisher. Verify the repository URL and review the source before allowing this run. The scripts are currently unsigned; do not disable SmartScreen or PowerShell protections globally.

The default deployment directory is `%LOCALAPPDATA%\AntigravityLocalizationRepair`. The shortcut is generated locally, so no machine-specific `.lnk` is committed. `ExecutionPolicy Bypass` applies only to the launched PowerShell process and does not change the system policy.

## Safety flow

The repair script:

1. detects the installed client version;
2. accepts only an exact, non-draft, non-prerelease release tag;
3. downloads `app.asar` and `SHA256SUMS.txt`;
4. compares the GitHub API digest, checksum manifest, and downloaded-file SHA-256;
5. applies the public JSON translation overlay only when the release lacks it;
6. stops Antigravity only after all downloads and checks pass;
7. creates a timestamped backup, stages and re-verifies the candidate;
8. replaces the archive with rollback handling, then restarts the app.

It does not upload logs, accounts, cookies, tokens, or local files. A local `repair.log` may include machine paths; do not publish it.

## Requirements and commands

- Windows 10/11 and Windows PowerShell 5.1;
- a legitimately obtained Google Antigravity installation;
- access to GitHub API and Releases;
- Node.js 18.18+ only when the matching community release lacks the supplemental JSON translations.

Check without modifying or stopping the app:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\Repair-AntigravityLocalization.ps1 -CheckOnly -SkipPause
```

Run without restarting:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\Repair-AntigravityLocalization.ps1 -NoRestart
```

Double-click `卸载一键重新汉化快捷方式.bat` in the repository root to remove the shortcut and deployed source files. It leaves Antigravity, localization, backups, and logs untouched.

## Development

```bash
npm test
```

Tests build synthetic ASAR fixtures and never touch the installed application.

## License and third-party boundary

Project-authored source is available under the [MIT License](LICENSE). Google Antigravity, its trademarks and client files, community releases, and embedded third-party components retain their respective terms. This project is not affiliated with, authorized, endorsed, or sponsored by Google or `antigravity-cn-community`; it does not bypass authentication, subscriptions, licenses, organization policies, or access controls.

See [SECURITY.md](SECURITY.md) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
