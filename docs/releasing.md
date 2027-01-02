# 分支与发布规范

一个分支对应一种官方客户端。Stable 与 Beta 共用正式版兼容范围，Canary 跟进官方预览构建。

| XTools 频道 | 来源分支 | 标签 | 目标客户端 | GitHub 发布方式 |
| --- | --- | --- | --- | --- |
| Stable | [main](https://github.com/Arcueid77/kimi-code-xtools/tree/main) | `vX.Y.Z` | Kimi Code 正式版 | 正式发布，更新 Latest |
| Beta | `main` | `vX.Y.Z-beta.N` | Kimi Code 正式版 | 预发布，保留 Latest |
| Canary | [canary](https://github.com/Arcueid77/kimi-code-xtools/tree/canary) | `vX.Y.Z-canary.N` | Kimi Code Canary | 预发布，保留 Latest |

## 改动放在哪里

- 公共功能、三频道清单协议、双安装实例隔离、通用修复先进入 `main`。主分支通过推送检查后自动同步到 `canary`。正式版更新与发布无需等待 Canary 通过。
- Canary 专属的客户端接口、组件匹配、KAP 解析、构建摘要和对应测试只进入 `canary`。官方把相应功能带入正式版后，先核对正式包，再按独立提交移植所需部分。不要整分支反向合并。
- 两个 Windows 客户端各自持有配置、后台和修复缓存。频道控制从何处获取版本，安装目录确定由哪个实例管理。不得将另一个客户端的构建列为自动安装目标。

## 从 main 自动同步到 canary

[Sync main to Canary](https://github.com/Arcueid77/kimi-code-xtools/actions/workflows/branch-automation.yml) 独立运行，不打标签、不发版。工作流先在临时检出中构造候选提交，再让 Windows、macOS 和 Linux 验证同一份 Git bundle。只有最后一个任务有写权限，且只执行原 `main` 的发布脚本。

1. `main` 同一提交的 Windows 和启动器两套 push 检查都成功后，才生成以 `canary` 为第一父提交的合并。已包含的提交会跳过。保留 Canary 的包版本、锁文件版本、构建记录、矩阵和允许列表。其余字段三方合并，包括公共依赖。正式版构建记录在 Canary 上仍用作跨版本路由样本。
2. Windows 检查发布来源、构建、完整单测和已审核安装包。macOS 与 Linux 分别验证两种架构的启动器。验证后重新核对两条分支的提交和主分支 CI，只允许普通快进推送。
3. 冲突、检查失败或分支移动会停止写入。查看 Actions 失败通知和运行摘要。已解决临时故障时，可在 `main` 上手动运行该工作流重新同步。代码冲突按下文手工处理，不强推。

## 从 Canary 手工移植修复

每小时检测会在运行摘要和 `desktop-contracts-<分支>` 报告中列出相对最近已审核构建的接口变化、缺失能力和探测错误。监测只提供报告，不触发分支同步、创建回迁分支或提交 PR。

Canary 分支发现未审核的 Windows 构建时，静态探测通过后再运行隔离浏览器检查。报告的 `browser.passed` 和 `browser.cached` 表示检查结果及是否复用上次结果。安装包摘要、运行时代码或探测脚本变化后重新测试。失败时保留预警并在下次检测重试。通过预检的构建仍须人工审核，未知正式版继续阻断正式版兼容检查。

官方正式版采用新接口后，由维护者核对正式包，参考 `delta.changes` 和 `delta.missing` 选择需要移植的独立修复和测试。在 `main` 上手工移植并按下文重新验证新旧正式版。保留正式版的版本号和审批清单，未知构建仍需单独审核。

## 手工同步与兼容性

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

### 官方安装包下载中断

如果 Windows 检查反复在下载同一份安装包时中断，可从 `main` 手动运行 [Warm the pinned Desktop installer cache](../.github/workflows/prefetch-desktop.yml)。默认使用执行机的 DNS。遇到区域性 CDN 故障时，`edge` 可填另一处刚刚验证能下载该版本的 `cdn.kimi.com` 官方公共 IPv4 解析结果，仅本次取包使用。域名、HTTPS 证书和 SHA-512 校验不变。

完成后在原提交上重跑失败的 Windows 检查。缓存只保存安装包，Windows 每次都会核对大小、摘要，提取前端并运行浏览器检查。手动缓存任务不能代替发布检查。

## 发布前后

1. 在来源分支更新 `package.json` 和 `package-lock.json` 版本，核对变更记录，并按 [发布说明指南](../.github/RELEASE_NOTES.md) 写入 `docs/releases/<标签>.md`。先推送分支并核对 CI。普通推送不创建 Release。
2. 对通过检查的提交创建新标签。标签去掉 `v` 后必须等于包版本。CI 在验证和创建草稿前分别检查标签指向、版本和兼容策略。标签提交必须位于对应远端分支的第一父提交历史中，仅通过合并另一分支而可达的提交不符合条件。
3. 核对公开 Release 的标签、提交、预发布状态、六个安装包与 `update.json`。检查 Stable 的 Latest 指向。Beta 和 Canary 不能覆盖 Latest。
4. Pages 从 `main` 部署站点，分别维护 [Stable](https://arcueid77.github.io/kimi-code-xtools/updates/stable/update.json)、[Beta](https://arcueid77.github.io/kimi-code-xtools/updates/beta/update.json) 和 [Canary](https://arcueid77.github.io/kimi-code-xtools/updates/canary/update.json)。逐字节核对公开清单和对应 Release 资产。其他频道的新候选异常时，仅在现网旧清单的标签、提交、Release ID 和全部资产重新通过校验后才能保留旧清单。当前发布频道校验失败、同版本内容变化或版本倒退均阻止部署。

分支拆分保留了首个 `v1.6.1-canary.1` 的历史提交与标签。已发布包不随分支变化，后续版本按上表发布。
