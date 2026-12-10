# kimi-code-xtools

简体中文 · [English](README.en.md)

Kimi Code Desktop 的增强工具箱，提供多主机工作台、运行诊断和会话效率工具。

**[下载 XTools](https://github.com/Arcueid77/kimi-code-xtools/releases/latest)**。当前正式 Release 提供 Windows x64 安装包、macOS 和 Linux 的 arm64 与 x64 启动器开发包，以及更新清单 `update.json`。

[安装与升级说明](docs/installation.md) · [平台支持矩阵](docs/support.md) · [更新记录](CHANGELOG.md)

![XTools 工作区与远程主机侧栏](docs/images/xtools-overview.png)

## 功能

| 功能 | 使用方式 |
| --- | --- |
| XTools 工作区 | 点击左侧 **搜索** 下方的 **XTools**，查看会话指标、调整设置、管理功能和导出诊断。 |
| 远程会话 | 在左侧项目列表下方打开 **远程主机 → 管理**，选中已开启远控的设备。展开主机与项目后，在主对话区继续原会话。 |
| 多设备待处理 | 打开 **XTools → 待处理**，查看运行中、等待审批或回复、新完成及近期失败的会话。离线条目标注最后观察状态。 |
| 远程附件 | 在远端会话的输入框添加文件。文件上传到会话所属主机，输入框会显示上传进度。 |
| 跨设备搜索 | 从左侧 **搜索** 查找本机和已接入设备的会话。结果显示设备名，并可直接打开原会话。 |
| 远程终端 | 在 Windows 安装模式下，通过 **远程主机 → 管理 → 终端** 绑定 SSH 地址，从远端会话打开原生终端。 |
| 生成指标 | TPS 显示在输入框的上下文环左侧。上下文环隐藏时，TPS 显示在模型选择器左侧。悬停或键盘聚焦可查看生成速度、首响应和缓存命中率。 |
| 会话记录 | 在 **XTools → 概览** 查看当前会话最近的生成指标，或将本机和远端会话导出为 Markdown。 |
| 请求与错误 | 按设备、项目、模型、时间和状态查看已观察的模型步骤和发送结果。可查看详情、趋势和原会话，也可导出元数据。 |
| 诊断与用量 | 按缓存骤降、冷缓存写入或压缩等异常筛选请求。在概览查看本地上下文估算、已观察压缩次数、额度曲线和按日、按模型的活动热力图。可另开多设备已观察数据汇总。 |
| 会话工具 | 批量导出 Markdown ZIP，并重试失败项。书签支持备注、标签和筛选，可跳回原轮次。 |
| 复制对话到其他项目 | 右键侧栏会话，选择目标项目和主机，再点 **创建并发送**。原对话的用户消息和 Kimi 回复会作为新会话的第一条交接消息发送。 |
| 回退与粘贴 | 在 **XTools → 功能** 分别开启。空闲本地会话可从回复处确认回退。长文本可保留纯文本或转为 TXT 附件，字符阈值在设置中调整。 |
| 本机正文搜索 | 开启后从 XTools 搜索普通及归档会话中的正文、代码块和 KAP 保留的终端工具输出，点击命中跳回轮次。 |
| 导入会话 | 打开 **XTools → 导入会话**，搜索本机 CLI 会话并预览脱敏后的交接。支持本机和在线已接入主机，远端交接使用 Markdown 附件，默认保留草稿。 |
| 提示词片段 | 在输入框的 **提示词** 中搜索和插入常用短文本。片段库随设置文件导入导出，也可手动同步。 |
| 当前账号额度 | 在 **XTools → 概览** 查看官方返回的剩余额度比例和恢复时间。 |
| 不关联项目的会话 | 新建会话时打开项目选择器，在 **添加项目** 下方选择 **不关联项目**。 |
| 宽屏阅读列 | 在 **XTools → 设置** 开启宽屏阅读列。窄窗口仍按可用空间排版。 |
| 文件预览 | 点击回复中可定位的文件名和行号打开预览。用 **Ctrl+F / Command+F** 查找，按 **Enter / Shift+Enter** 跳到下一处或上一处。Git Diff 和会话变更 Diff 支持查找新增行、删除行和上下文。切回文件标签后可继续阅读。 |
| 编辑器与项目 | 本地文件的预览工具栏可选择外部编辑器打开，并在编辑器支持时定位行号。已支持拖入项目文件夹的客户端沿用原生流程。 |
| 项目和会话 | 项目标题显示运行中和待确认的数量。同项目的普通会话可以拖排或用 **Alt+↑ / Alt+↓** 调整，项目行的恢复按钮可切回最近活动排序。启用项目手动排序时，远程项目的拖排顺序按主机保存，在列表重新加载或重连后恢复。 |
| 外观与同步 | 设置可调紧凑间距、用户消息色、对话字体和字重。自定义 CSS、外观脚本、出站通知和 WebDAV 各自开启。Windows 更新可切换 Stable 和 Beta。 |

回退只适用于已验证原生接口的空闲本机会话。确认后会移除所选轮次及其后续历史。文件修改需单独处理。出站通知发送匿名状态摘要。WebDAV 同步可移植设置、SSH 简单别名和书签锚点。外发配置使用 Windows DPAPI、macOS 钥匙串或 Linux Secret Service。[功能开关与边界](docs/feature-management.md)

生成过程中，徽标根据收到的回答和思考增量显示「≈ TPS」实时估算。请求结束后，TPS 按同一次请求的输出 Token 数和实测流式耗时计算。普通本机会话的事件缺少计时时，维护后台可按请求 ID 读取当前会话近期记录中的数值。请求结束后仍缺少可配对计时时，徽标显示「— TPS」。首响应和缓存命中率独立显示，估算的首响应带「≈」。

请求记录在本机最多保留 30 天、5,000 条。汇总显示已知 Token 和字段齐全的样本数。记录区分调用开始至首片段、请求发出至首片段和基于会话事件的估算。缓存命中率按输入字段齐全的样本加权。

不关联项目的会话在所属主机下显示为 **无项目会话**。Kimi Code Desktop 创建会话时会隐式登记该主机用户目录下的 `.kimi-code-xtools-standalone`。首次打开时，客户端可能会提示信任该工作目录。

XTools 远程主机使用当前登录账号。主机上的 Kimi Code Desktop 需保持运行并开启远程控制。文件和任务保留在会话所属主机。原生 SSH 设备可与 XTools 远程主机同时使用，从 Kimi Code Desktop 的原生 SSH 入口选择主机和目录来创建 SSH 项目。[远控维护说明](docs/remote-control.md)

侧栏与项目选择器都先列出本地项目，再按主机分组显示远端项目。远控后台失联时，侧栏和管理面板会同步显示「未连接」，并标注可用的上次探测状态。

在 Windows 安装模式下，远程终端可以绑定 SSH 别名、`user@host` 或带端口的 `ssh://user@host:port`。从会话右上角打开终端，或使用 Ctrl + 反引号。Windows 主机打开其默认 SSH Shell，其他主机有项目路径时从该目录启动。清空 SSH 地址并保存即可解除绑定。

### 界面语言

在 **XTools → 设置 → 界面语言** 选择 **跟随 Kimi Code**、**简体中文** 或 **English**。默认跟随客户端语言。语言切换立即生效，所选设置会保存在本机。

## 安装

### 使用 Windows 安装包

从 [正式发布页](https://github.com/Arcueid77/kimi-code-xtools/releases/latest) 下载 Windows x64 ZIP，完整解压后双击 `Install.cmd`，再重开 Kimi Code Desktop。从 v0.2.0 起，使用对应版本包内的 `Repair.cmd` 可以修复入口，`Uninstall.cmd` 可以卸载。安装在自定义目录时，可在终端执行 `Install.cmd --app "安装目录"`。

### 使用 macOS 和 Linux 启动器

从同一发布页选择与客户端架构对应的启动器开发包，按[安装与升级说明](docs/installation.md)启动。macOS 开发包尚未签名和公证。macOS 和 Linux 的真实桌面验收范围见[平台支持矩阵](docs/support.md)。

### 交给 Agent 安装

将下面的提示词复制给能在本机运行命令的 Agent。

```text
请在我的 Windows 电脑上安装 kimi-code-xtools。

1. 优先使用当前工作区里已有的源码。如果没有，从 https://github.com/Arcueid77/kimi-code-xtools 获取。
2. 在源码目录运行 npm ci，再运行 npm run desktop:install。若 Kimi Code Desktop 装在自定义目录，在安装命令末尾追加 -- --app "安装目录"。
3. 运行 npm run desktop:status 确认安装状态。使用自定义目录时，传入相同的参数。
4. 告诉我安装结果。成功后提醒我重启 Kimi Code Desktop。遇到权限错误时，请给出需要在管理员终端运行的完整命令和工作目录。
```

### 从源码安装 Windows 版

下载源码或克隆仓库，在项目根目录运行以下命令。客户端装在 `Program Files` 时，请使用管理员终端。

```powershell
npm ci
npm run desktop:install
```

安装会备份原始渲染入口并启动 XTools 维护后台。重开 Kimi Code Desktop 后，可从侧栏进入 **XTools**。

客户端装在自定义目录时，用 `--app` 指定路径。

```powershell
npm run desktop:install -- --app "D:\Apps\Kimi Code"
```

## 检查、更新与卸载

以下命令用于维护 Windows 安装。macOS 和 Linux 启动器的升级和卸载见[安装与升级说明](docs/installation.md)。

| 命令 | 用途 |
| --- | --- |
| `npm run desktop:status` | 检查 XTools 是否已写入客户端启动入口。 |
| `npm run desktop:install` | 应用当前版本。客户端更新后也可重新运行此命令。 |
| `npm run desktop:uninstall` | 恢复原始启动入口。卸载后重启客户端。 |

自定义安装目录也可用于检查与卸载。在命令末尾追加 `-- --app "安装目录"`。

### 功能管理与安全模式

在 **XTools → 功能** 可以逐项选择 **自动、开启或关闭**。自动和开启都会执行兼容探测。关闭会清理该功能的界面和运行资源。界面会显示受影响的依赖、降级原因及重启要求。

重新开启远控后台后，XTools 会启动所需服务并重新接入已选设备。远端会话和附件支持在当前窗口切换。

**标准**优先使用可用能力，**兼容**保留本地指标与无项目会话，**完整**启用通过探测的功能。设备选择、SSH 绑定和旧版的终端设置随安装迁移。

客户端升级后，可以在功能页重新探测。终端使用单独的安装补丁，修改终端设置后应用入口并重开客户端。

```powershell
npm run desktop:configure -- --terminal on
npm run desktop:configure -- --terminal off
```

客户端无法进入界面时，在外部终端开启硬安全模式，然后正常重开 Kimi Code Desktop。受保护的安装目录需要 Windows 管理员授权。

```powershell
npm run desktop:safe -- on
npm run desktop:safe -- status
npm run desktop:safe -- off
npm run desktop:doctor
```

安全模式会恢复官方启动入口。关闭安全模式会重新应用已保存的设置。诊断页和 doctor 都提供脱敏信息。[功能管理维护说明](docs/feature-management.md)

### Windows 的 GitHub Release 自动更新

在 **XTools → 设置 → 版本与维护**，可以分别开启 **自动检查更新** 和 **发现后自动安装**。开启自动安装后，手动或定时检查发现新版都会开始安装。关闭自动安装时，发现新版后可点击 **立即更新** 安装一次。

也可以在源码目录运行下方命令同时开启两项。自定义安装目录可在 `enable` 后追加 `--app "安装目录"`。

```powershell
npm run desktop:update -- enable
```

启用定时检查后，Windows 后台每 6 小时读取最新正式 Release 的 `update.json`。旧版没有清单时会通过 GitHub API 检查。安装时会核对安装包的 SHA-256 和标签提交。Windows 保护的客户端目录会在需要写入时请求管理员授权。

安装确认后，空闲窗口会加载新版，远端会话会回到原来的主机和会话。正在生成或有未发草稿时，设置页显示「更新已就绪，待刷新」，可等安全时机或点击「立即刷新」。客户端关闭时，下次打开会直接加载新版。

| 命令 | 用途 |
| --- | --- |
| `npm run desktop:update -- check` | 立即检查正式 Release，并沿用自动安装设置。 |
| `npm run desktop:update -- install` | 立即检查并安装新版一次。 |
| `npm run desktop:update -- status` | 查看已安装的 Release、检查状态或失败原因。 |
| `npm run desktop:update -- disable` | 关闭定时检查和自动安装。 |

### Kimi Code 升级后的自动修复

Windows 安装器会在客户端目录外保存离线缓存。Kimi Code 升级完成后，后台发现 XTools 的入口或资源缺失，就从缓存恢复上次安装的版本。离线修复独立于 GitHub Release 检查。

如果状态显示「已修复，待刷新」，当前窗口可能还没有加载 XTools。可以正常退出并重开 Kimi Code，或先切到「新建会话」再按 Ctrl+R。已安装的版本和修复状态均可通过 `npm run desktop:update -- status` 查看。

## 许可证

[MIT](LICENSE)
