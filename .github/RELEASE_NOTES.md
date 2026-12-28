# Release 说明写作指南

先按[分支与发布规范](../docs/releasing.md)核对目标。Stable 和 Beta 从 `main` 发布，Canary 从 `canary` 发布。

在 `docs/releases/` 下新建与 Git 标签同名的 Markdown 文件，例如 `v1.5.0.md`、`v1.6.0-beta.1.md` 或 `v1.6.1-canary.1.md`。[发布工作流](workflows/windows.yml)会把这段正文放在安装包链接之前，并自动附上安装说明与兼容矩阵。

先写中文，再写英文。两种语言都先交代本次主要改动，再写明入口位置、用法和升级注意事项。涉及额外用量、数据传输或平台限制时，写清触发条件。

安装资源核对、测试环境、模拟请求、回归结果和未实测范围统一放到[支持文档](../docs/support.md)或测试报告中，Release 正文不展开验证过程。
