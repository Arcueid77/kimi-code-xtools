# 分支与发布规范

一个分支对应一种官方客户端。Stable 与 Beta 共用正式版兼容范围，Canary 跟进官方预览构建。

| XTools 频道 | 来源分支 | 标签 | 目标客户端 | GitHub 发布方式 |
| --- | --- | --- | --- | --- |
| Stable | [main](https://github.com/Arcueid77/kimi-code-xtools/tree/main) | `vX.Y.Z` | Kimi Code 正式版 | 正式发布，更新 Latest |
| Beta | `main` | `vX.Y.Z-beta.N` | Kimi Code 正式版 | 预发布，保留 Latest |
| Canary | [canary](https://github.com/Arcueid77/kimi-code-xtools/tree/canary) | `vX.Y.Z-canary.N` | Kimi Code Canary | 预发布，保留 Latest |

## 改动放在哪里

- 公共功能、三频道清单协议、双安装实例隔离、通用修复先进入 `main`。按需将 `main` 同步到 `canary`。正式版更新与发布无需等待 Canary 通过。
- Canary 专属的客户端接口、组件匹配、KAP 解析、构建摘要和对应测试只进入 `canary`。官方把相应功能带入正式版后，先核对正式包，再按独立提交移植所需部分。不要整分支反向合并。
- 两个 Windows 客户端各自持有配置、后台和修复缓存。频道控制从何处获取版本，安装目录确定由哪个实例管理。不得将另一个客户端的构建列为自动安装目标。

## 同步与兼容性

1. 工作区干净时先执行 `git fetch origin --tags`。确认本地 `canary` 与远端同步后，在 `canary` 上运行 `git merge --no-ff --no-commit origin/main`。检查合并结果后再提交，保留本分支的版本号、锁文件版本、专属适配与审批清单。公共依赖变化仍需同步。
2. `main` 使用 `scripts/desktop-builds.json` 和 `desktopPolicy.tested`。`canary` 使用 `scripts/canary-builds.json` 和 `desktopPolicy.canary`。两份策略都在 `src/compatibility.mjs` 中定义，各分支只填写自己的允许列表。核实官方完整版本、Windows 安装包大小和 SHA-512、前端主模块 SHA-256 后，才可加入对应矩阵。
3. 修改构建记录后运行 `node scripts/compatibility-check.mjs --write` 生成当前分支的矩阵。分别查看 [正式版矩阵](https://github.com/Arcueid77/kimi-code-xtools/blob/main/docs/compatibility.md) 和 [Canary 矩阵](https://github.com/Arcueid77/kimi-code-xtools/blob/canary/docs/compatibility.md)。
4. 在涉及的每个分支执行以下检查。Windows CI 还会运行 `npm run compat:verify`，用该分支已审核的官方安装包做隔离浏览器验证。跨设备的真实发送与平台实测范围另记在 [支持文档](support.md)。

```sh
node scripts/release-track.mjs
npm run compat:check
npm run runtime:build
npm test -- --test-concurrency=1
```

每小时监测按分支分别拉取官方清单，使用独立的缓存和报告。未知正式版继续触发审核错误。新 Canary 只在对应任务预警。已审核构建的资源或接口回归会阻止所属分支发版。

## 发布前后

1. 在来源分支更新 `package.json` 和 `package-lock.json` 版本，核对变更记录，并按 [发布说明指南](../.github/RELEASE_NOTES.md) 写入 `docs/releases/<标签>.md`。先推送分支并核对 CI。普通推送不创建 Release。
2. 对通过检查的提交创建新标签。标签去掉 `v` 后必须等于包版本。CI 在验证和创建草稿前分别检查标签指向、版本和兼容策略。标签提交必须位于对应远端分支的第一父提交历史中，仅通过合并另一分支而可达的提交不符合条件。
3. 核对公开 Release 的标签、提交、预发布状态、六个安装包与 `update.json`。检查 Stable 的 Latest 指向。Beta 和 Canary 不能覆盖 Latest。
4. Pages 从 `main` 部署站点，分别维护 [Stable](https://arcueid77.github.io/kimi-code-xtools/updates/stable/update.json)、[Beta](https://arcueid77.github.io/kimi-code-xtools/updates/beta/update.json) 和 [Canary](https://arcueid77.github.io/kimi-code-xtools/updates/canary/update.json)。逐字节核对公开清单和对应 Release 资产。其他频道的新候选异常时，仅在现网旧清单的标签、提交、Release ID 和全部资产重新通过校验后才能保留旧清单。当前发布频道校验失败、同版本内容变化或版本倒退均阻止部署。

分支拆分保留了首个 `v1.6.1-canary.1` 的历史提交与标签。已发布包不随分支变化，后续版本按上表发布。
