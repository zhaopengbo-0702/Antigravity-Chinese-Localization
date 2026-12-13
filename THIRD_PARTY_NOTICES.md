# 第三方内容与许可边界

本仓库是 `antigravity-cn-community/Antigravity-Chinese-Localization` 的公开 fork，并保留上游 Git 历史、贡献记录与根目录 `LICENSE`。本文件用于澄清同一仓库中不同来源文件的权利边界，不构成对第三方内容的再许可。

## 项目原创内容

贡献者有权提供的汉化脚本、词典、控制中心、测试、文档与 `tools/one-click-relocalization/` 原创工具，按各自文件或目录所声明的 MIT License 提供。

## Google Antigravity 与派生资产

Google Antigravity、其名称、商标、客户端、可执行文件、图标、资源和官方代码归 Google 或相应权利人所有。本项目与 Google 无隶属、授权、认可或赞助关系。

仓库为了兼容性研究、构建和分发而跟踪的以下内容可能包含 Google 官方代码、重打包内容或其他派生资产：

- `app.asar.ready`；
- `extracted/`；
- Release 中的 `app.asar`、`app.asar.ready` 与由其生成的内容。

这些文件**不因位于本仓库或根目录存在 MIT License 而被重新授权为 MIT**。其使用、复制、修改和分发仍受原权利人的许可条款、服务条款与适用法律约束。用户应从合法来源取得官方客户端；本项目不绕过身份验证、订阅、许可、组织策略或访问控制。

## 第三方依赖

`extracted/node_modules/` 与其他随包组件包含第三方依赖，其许可证和声明以对应包内的 `LICENSE`、`license`、`NOTICE`、`THIRD_PARTY_NOTICES` 或上游项目条款为准。根目录 MIT License 不替代这些许可证。

## 一键重新汉化工具

`tools/one-click-relocalization/` 不在源码仓中附带或镜像额外下载的 ASAR。运行时可能从 GitHub Release 下载社区资产；下载、校验、备份或安装不会改变这些资产的许可归属。详见该目录内的 `THIRD_PARTY_NOTICES.md` 与 `SECURITY.md`。

如只需要纯原创、可审计的工具源码，请使用 `tools/one-click-relocalization/` 中的脚本、测试和文档，不要将 `app.asar.ready` 或 `extracted/` 视为由本项目重新授予 MIT 的内容。
