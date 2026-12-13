# 反重力一键重新汉化（完整汉化仓内置工具）

[English](README.en.md)

[![CI](https://github.com/zhaopengbo-0702/Antigravity-Chinese-Localization/actions/workflows/ci.yml/badge.svg)](https://github.com/zhaopengbo-0702/Antigravity-Chinese-Localization/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/原创源码-MIT-blue.svg)](LICENSE)

一个可审计、可回滚的 Windows 一键修复工具，已与本仓库的完整汉化源码、词典、控制中心和测试一起发布。当 Google Antigravity 更新后覆盖中文汉化时，它会识别本机版本，默认从 [`antigravity-cn-community/Antigravity-Chinese-Localization`](https://github.com/antigravity-cn-community/Antigravity-Chinese-Localization) 下载**完全匹配版本**的 Release，校验后备份并替换 `app.asar`，再重新启动 Antigravity。

本工具目录开源原创脚本、补充翻译、测试和文档；完整项目根目录同时保留社区原有的 `app.asar.ready` 与 `extracted/`，用于复现和发布完整汉化。它们包含 Google/第三方派生内容，**不因本工具的 MIT 许可证而被重新授权**，许可边界见根目录及本目录的第三方声明。

> 在个人 fork 中运行时，默认仍使用社区主仓的 Release。维护者也可显式设置 `ANTIGRAVITY_LOCALIZATION_REPOSITORY=owner/repository`，让修复器读取同结构 fork 的 Release；普通用户不需要设置。

## 一键安装

1. 点击仓库页面右上角 **Code → Download ZIP**，完整解压。
2. 双击仓库根目录的 `安装一键重新汉化快捷方式.bat`。
3. 桌面出现“反重力一键重新汉化”。以后官方更新导致汉化失效时，双击它即可。

> PowerShell 可能显示“是否要运行来自未知发布者的脚本”。请先核对仓库地址与源码；确认无误后，仅对本次运行选择允许。此项目目前不提供代码签名。

默认部署位置为 `%LOCALAPPDATA%\AntigravityLocalizationRepair`。安装器动态创建快捷方式，因此仓库里没有包含个人绝对路径的 `.lnk` 文件。`ExecutionPolicy Bypass` 只对这一次 PowerShell 进程生效，不修改系统执行策略。

## 它具体会做什么

1. 检测 `%LOCALAPPDATA%\Programs\antigravity` 中的客户端版本；
2. 只接受标签完全一致、非草稿、非预发布的社区 Release；
3. 下载 `app.asar` 与 `SHA256SUMS.txt`；
4. 比较 GitHub API digest、校验清单和本地文件三方 SHA-256；
5. 如果 Release 尚缺本仓库的公开补充词条，调用 Node.js 补词器生成临时包；
6. 全部校验完成后才关闭 Antigravity；
7. 将当前包备份为 `app.asar.before-localization-<版本>-<时间>.bak`，暂存并再次校验候选包；
8. 原子替换，失败时尽力回滚，然后重启客户端。

不会上传日志、账号、Cookie、Token 或本机文件。运行日志只保存在本机 `%LOCALAPPDATA%\AntigravityLocalizationRepair\repair.log`，其中可能包含安装路径，请勿公开上传。

## 前置条件

- Windows 10/11 与 Windows PowerShell 5.1；
- 已从合法来源安装 Google Antigravity；
- 能访问 GitHub API 与 Release 下载；
- 通常无需 Node.js；只有匹配的社区 Release 尚未包含 [`scripts/translations.zh-CN.json`](scripts/translations.zh-CN.json) 中的补充词条时，才需要 Node.js 18.18+。

## 检查、运行与卸载

只检查下载、版本和校验值，不关闭或修改 Antigravity：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\Repair-AntigravityLocalization.ps1 -CheckOnly -SkipPause
```

执行修复但不自动重启：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\Repair-AntigravityLocalization.ps1 -NoRestart
```

卸载桌面入口与三份部署源码：双击仓库根目录的 `卸载一键重新汉化快捷方式.bat`。卸载器不会删除 Antigravity、当前汉化、备份或 `repair.log`；含日志时会保留部署目录。

## 与社区“一键更新汉化.bat”的区别

- 社区批处理随源码包携带预置补丁，适合离线/控制中心工作流；
- 本工具是桌面“修复入口”，每次按本机版本在线取匹配 Release，并做 API digest + 清单 + 下载文件三方校验；
- 二者都依赖社区汉化项目。本仓库不是新的汉化二进制发行源。

## 开发与测试

```bash
npm test
```

测试会动态构造最小 ASAR，覆盖双目标注入、JSON 词条、偏移/大小/完整性重建、幂等、输入保护和损坏归档拒绝；不会接触本机 Antigravity 安装。

## 安全、许可与免责声明

- 原创源码按 [MIT License](LICENSE) 开源；
- Google Antigravity、官方客户端、商标、社区 Release 与其中第三方内容不因本仓库的 MIT 许可证而被重新授权；
- 本项目与 Google 及 `antigravity-cn-community` 无隶属、授权、背书或赞助关系；
- 工具不绕过登录、订阅、许可、组织策略或访问控制；
- SHA-256 能发现传输/落盘差异，但不能替代代码签名，也不能防御发布账号本身被攻破；
- 修改 `app.asar` 可能影响签名、更新或支持资格，使用前请保存工作并保留备份。
- Windows SmartScreen/PowerShell 警告不应被长期关闭；本项目的脚本尚未签名，请从本仓库取得并先审阅源码。

详见 [SECURITY.md](SECURITY.md) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
