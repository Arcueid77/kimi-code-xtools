# XTools 维护约定

修改兼容性、安装器或发布流程前先读 [分支与发布规范](docs/releasing.md)。动手前核对当前分支、远端和工作区，保留他人的改动。

- `main` 面向 Kimi Code 正式版，发布 Stable 和 Beta。`canary` 面向 Kimi Code Canary，只发布 Canary。Canary 专属接口、探测和构建白名单留在 `canary`。
- 通用修复优先提交到 `main`，再同步到 `canary`。禁止将 `canary` 整体合回 `main`。反向移植时只取已审查的独立改动，重新验证正式版。
- 「推送」只推代码。未指定频道的发版请求默认发布 Beta。只有明确要求时才发布 Stable 或 Canary。不要移动已发布标签。
- 两个分支分别运行 `node scripts/release-track.mjs`、`npm run compat:check`、`npm run runtime:build` 和 `npm test -- --test-concurrency=1`。涉及客户端适配还要检查对应官方资源与 CI，区分隔离验证和真实客户端实测。
- 维护三份更新清单和双客户端隔离。保留版本、摘要、目标目录、授权和安全模式保护。发布说明按 [双语写作指南](.github/RELEASE_NOTES.md) 编写。
