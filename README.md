# kimi-code-xtools

简体中文 · [English](README.en.md)

**在 Kimi Code Desktop 找回一段代码，接着 CLI 的工作往下做，看哪台电脑还在等你批准。** XTools 是 MIT 开源的桌面扩展。

**[下载 Windows 版及其他平台开发包](https://github.com/Arcueid77/kimi-code-xtools/releases/latest)** · [安装与卸载](docs/installation.md) · [平台支持](docs/support.md) · [更新记录](CHANGELOG.md)

| Windows x64 | 选哪个包 | 怎么打开 |
| --- | --- | --- |
| **第一次试用** | `*-windows-x64-portable.zip` | 正常退出 Kimi Code Desktop，完整解压，双击 `Launch.cmd`。无需提权，保留官方安装文件。 |
| **长期使用、自动修复或原生远程终端** | `*-windows-x64.zip` | 解压并运行 `Install.cmd`，重开客户端。会写入启动入口，维护后台随登录启动。可用 `Uninstall.cmd` 还原。 |

**客户端兼容性**　Windows 安装版按 Kimi Code 的版本和前端文件摘要判断是否自动安装。已核对 1.6.1、1.7.0、1.7.1、1.7.2 和 1.8.0 的指定构建。其他构建默认只提示。打开 **XTools → 功能** 查看各项探测结果。符合回退条件时，**设置 → 版本与维护** 提供上一版入口。[查看兼容矩阵](docs/compatibility.md)

打开左侧 **搜索** 下方的 **XTools**。先试一件事，概览里的 **快速上手** 也能带你去对应页面或开关。

- **找一段代码或终端输出**　在 **概览 → 快速上手** 点 **开启并搜索**，输入一个函数名。点击结果跳回原轮次。输入框下方常驻显示首字等待、生成速度、上下文占用和缓存命中率。
- **接续其他工具的会话**　在 **导入会话** 按来源、标题或原目录查找 Claude Code、Codex CLI、MiniMax Code、ZCode、WorkBuddy、CodeBuddy 等 [24 种工具的本地记录](docs/feature-management.md#本机-cli-会话交接)。先检查脱敏预览，再创建本机或远端草稿。默认不发送，原会话保持不变。
- **处理另一台电脑的审批**　两台电脑登录同一账号，目标机保持 Desktop 运行并开启远程控制。在 **远程主机** 选择设备，再到 **待处理** 看哪些会话等你批准或回复。

诊断、搜索和交接预览在本机处理。**推荐** 预设会在登录后查询 Kimi 设备列表，按你的选择接入主机。只用本机可选 **本机增强**。远端交接会上传 Markdown 到目标主机，发送前请检查内容。

## 功能实拍

以下截图来自 Kimi Code Desktop 1.7.0 的简体中文界面，统一使用浅色主题。截图使用隔离会话和模拟数据，点击可查看原图。

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>本机 CLI 会话交接</strong><br>
      预览本机 CLI 的交接内容，选一个本地项目或在线主机，先创建草稿。<br>
      <a href="docs/images/zh/cli-import-preview.png"><img src="docs/images/zh/cli-import-preview.png" alt="CLI 会话导入的脱敏提示和交接预览" width="520"></a>
    </td>
    <td width="50%" valign="top">
      <strong>多主机与待处理</strong><br>
      同一账号下，目标机开启远控并保持在线。点击待处理项回到等待审批或回复的会话。<br>
      <a href="docs/images/zh/remote-attention.png"><img src="docs/images/zh/remote-attention.png" alt="远程项目侧栏和两台示例主机的待处理会话" width="520"></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>生成速度与提示词片段</strong><br>
      在输入框下方看生成速度和缓存命中率，点时钟固定详情。从「+」旁插入常用片段。<br>
      <a href="docs/images/zh/composer-tps-prompts.png"><img src="docs/images/zh/composer-tps-prompts.png" alt="Kimi Code 输入框下方的四项指标与提示词入口" width="520"></a>
    </td>
    <td width="50%" valign="top">
      <strong>请求与错误</strong><br>
      从请求列表定位缓存骤降、冷缓存写入和上下文压缩。请求和返回模型均有记录时，也会标出差异。<br>
      <a href="docs/images/zh/request-anomalies.png"><img src="docs/images/zh/request-anomalies.png" alt="请求列表中的缓存骤降、上下文压缩、冷缓存写入和模型不一致标记" width="520"></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Git Diff 与本机正文搜索</strong><br>
      用 Ctrl+F 查找新增行、删除行和上下文。从本机正文命中跳回对应的消息或代码块。<br>
      <a href="docs/images/zh/diff-history-search.png"><img src="docs/images/zh/diff-history-search.png" alt="左侧会话代码块和右侧 Git Diff 同时突出显示匹配内容" width="520"></a>
    </td>
    <td width="50%" valign="top">
      <strong>额度曲线和上下文</strong><br>
      在概览查看 5 小时与每周额度曲线、原生上下文估算和按模型的活动热力图。<br>
      <a href="docs/images/zh/usage-overview.png"><img src="docs/images/zh/usage-overview.png" alt="上下文构成、两条额度消耗曲线和按模型活动热力图" width="520"></a>
    </td>
  </tr>
</table>

<p>
  <strong>Kimi Code 配置兼容修复</strong><br>
  检测到 <code>config.toml</code> 中 <code>[loop_control]</code> 的已弃用键名时弹窗提示，确认后自动备份原文件并升级为新版键名。<br>
  <a href="docs/images/zh/config-repair-dialog.png"><img src="docs/images/zh/config-repair-dialog.png" alt="检测到 Kimi Code 配置兼容问题并自动备份修复的弹窗" width="418"></a>
</p>

## 功能

| 功能 | 使用方式 |
| --- | --- |
| XTools 工作区 | 点击左侧 **搜索** 下方的 **XTools**，查看会话指标、调整设置、管理功能和导出诊断。 |
| 远程会话 | 在左侧项目列表下方打开 **远程主机 → 管理**，选中已开启远控的设备。展开主机与项目后，在主对话区继续原会话。 |
| 远程项目 | 悬停或用 Tab 聚焦主机行。**新建项目** 左侧的按钮只展开或折叠该主机下的项目会话。点击 **新建项目**，选择或创建文件夹，再点 **添加项目**。已添加的目录会直接定位到原项目。 |
| 多设备待处理 | 打开 **XTools → 待处理**，查看运行中、等待审批或回复、新完成及近期失败的会话。离线条目标注最后观察状态。 |
| 远程附件 | 在远端会话的输入框添加文件。文件上传到会话所属主机，输入框会显示上传进度。 |
| 跨设备搜索 | 从左侧 **搜索** 查找本机和已接入设备的会话。结果显示设备名，并可直接打开原会话。 |
| 远程终端 | 在 Windows 安装模式下，通过 **远程主机 → 管理 → 终端** 绑定 SSH 地址，从远端会话打开原生终端。 |
| 生成指标 | 输入框下方显示 TTFT、生成速度（tok/s）、上下文占用和缓存命中率。悬停查看详情，点时钟固定展开。原生用量弹层可用时，点上下文数字打开。 |
| 开机自启动 | Windows 安装版和便携版可在 **XTools → 设置 → 界面与编辑** 开启。登录 Windows 时通过当前入口打开 Kimi Code。默认关闭，仅对当前用户生效。 |
| 会话记录 | 在 **XTools → 概览** 查看当前会话最近的生成指标，或将本机和远端会话导出为 Markdown。 |
| 请求与错误 | 按设备、项目、模型、时间和状态查看已观察的模型步骤和发送结果。可查看详情、趋势和原会话，也可导出元数据。 |
| 诊断与用量 | 按缓存骤降、冷缓存写入或压缩等异常筛选请求。在概览查看本地上下文估算、已观察压缩次数、额度曲线和按日、按模型的活动热力图。可另开多设备已观察数据汇总。 |
| 会话工具 | 批量导出 Markdown ZIP，并重试失败项。书签支持备注、标签和筛选，可跳回原轮次。 |
| 复制对话到其他项目 | 右键侧栏会话，点 **预览交接** 检查用户消息和 Kimi 回复。选择主机和项目，点 **创建草稿**。选 **创建并发送** 后，只有完整正文和附件都核对通过才会触发原生发送。 |
| 回退与粘贴 | 在支持的客户端中，点击用户消息旁的原生「撤回消息」，确认后原文会放回输入框。长文本可保留纯文本或转为 TXT 附件，字符阈值在设置中调整。 |
| 本机正文搜索 | 逐批查找普通及归档会话中的正文、代码块和 KAP 保留的终端工具输出。自动分批扫描，结果随时可翻页。支持暂停、继续和取消，离开页面自动暂停。 |
| 导入会话 | 打开 **XTools → 导入会话**，按轮次预览脱敏后的交接。文件路径和工具摘要可分别取消，预览会说明哪些内容被截短或略去。支持本机和在线已接入主机，远端交接使用 Markdown 附件，默认保留草稿。 |
| 提示词片段 | 在输入框的 **提示词** 中搜索和插入常用短文本。可在导出设置时排除片段。文件和 WebDAV 导入默认保留本机片段，勾选替换才会覆盖。 |
| [执行模型与顾问](docs/feature-management.md#执行模型与顾问) | 默认 **不选顾问**。按需模式仅在执行模型提问时咨询。可设为主机默认，缺少说明或压缩后随下一条消息补充，发送前可取消。切走后各会话独立审阅，切回可查看和转交建议。窗口重载后核对未完成的请求。另有手动、定期和完成时审阅。咨询会共享上下文并另计用量，自动回传到原会话需单独开启。 |
| 历史图片按需加载 | 打开多图回复先看文字。少于 5 张项目图片时滚动到图片再加载，5 张及以上可点单张或「加载全部」。失败可重试，点已加载的图片预览原图。 |
| 当前账号额度 | 在 **概览** 查看剩余比例、恢复时间与采样时间。打开 10% 提醒并允许通知后，聊天期间也会每分钟检查。 |
| 不关联项目的会话 | 新建会话时打开项目选择器，在 **添加项目** 下方选择 **不关联项目**。 |
| 宽屏阅读列 | 在 **XTools → 设置** 开启宽屏阅读列。窄窗口仍按可用空间排版。 |
| 文件预览 | 点击回复中可定位的文件名和行号打开预览。用 **Ctrl+F / Command+F** 查找，按 **Enter / Shift+Enter** 跳到下一处或上一处。Git Diff 和会话变更 Diff 支持查找新增行、删除行和上下文。切回文件标签后可继续阅读。 |
| 编辑器与项目 | 本地文件的预览工具栏可选择外部编辑器打开，并在编辑器支持时定位行号。已支持拖入项目文件夹的客户端沿用原生流程。 |
| 项目和会话 | 项目标题显示运行中和待确认的数量。同项目的普通会话可以拖排或用 **Alt+↑ / Alt+↓** 调整，项目行的恢复按钮可切回最近活动排序。启用项目手动排序时，远程项目的拖排顺序按主机保存，在列表重新加载或重连后恢复。 |
| 外观与同步 | 设置可调紧凑间距、用户消息色、对话字体和字重。自定义 CSS、外观脚本、出站通知和 WebDAV 各自开启。Windows 更新可切换 Stable 和 Beta。 |
| 配置兼容修复 | 启动时检测 `config.toml` 中 `[loop_control]` 的已弃用键名并弹窗修复，确认时复核文件版本，备份并校验 TOML，文件变动后需要重新预览。也可在 **XTools → 设置 → 版本与维护** 点击 **Kimi Code 配置检查** 手动复查。 |

撤回会移除所选消息及后续历史，文件修改需单独处理。XTools 不会额外添加第二个撤回按钮。出站通知发送匿名状态摘要。WebDAV 同步可移植设置、SSH 简单别名和书签锚点。外发配置使用 Windows DPAPI、macOS 钥匙串或 Linux Secret Service。[功能开关与边界](docs/feature-management.md)

生成中，输入框下方的「≈ tok/s」根据连续收到的思考和回答估算。等待输出时，沿用的数值会标注「上一请求」。完成后优先显示同一次请求的生成速度，本机历史会话还会核对 Kimi 记录的内容时间。只有连续输出、缺少接口计时时，保留流式估算。

本机或远程回复成批到达时，「≈ 57.1 tok/s · 均速」表示输出 Token 数除以该模型步骤的总耗时，包含首字等待。悬停可查看计时依据、首响应和缓存命中率。请求失败、中断或缺少必要数据时，速度显示「— tok/s」，其他可用指标继续显示。

请求记录在本机最多保留 30 天、5,000 条。汇总显示已知 Token 和字段齐全的样本数。记录区分调用开始至首片段、请求发出至首片段和基于会话事件的估算。缓存命中率按输入字段齐全的样本加权。 请求页的「接口计时 TPS」按接口返回的流式耗时计算，短回复也可能有值。只有同一来源明确提供请求与返回模型时，才比较两者。

不关联项目的会话在所属主机下显示为 **无项目会话**。Kimi Code Desktop 创建会话时会隐式登记该主机用户目录下的 `.kimi-code-xtools-standalone`。首次打开时，客户端可能会提示信任该工作目录。

XTools 远程主机使用当前登录账号。主机上的 Kimi Code Desktop 需保持运行并开启远程控制。文件和任务保留在会话所属主机。原生 SSH 设备可与 XTools 远程主机同时使用，从 Kimi Code Desktop 的原生 SSH 入口选择主机和目录来创建 SSH 项目。[远控维护说明](docs/remote-control.md)

侧栏与项目选择器都先列出本地项目，再按主机分组显示远端项目。远控后台失联时，侧栏和管理面板会同步显示「未连接」，并标注可用的上次探测状态。

在 Windows 安装模式下，远程终端可以绑定 SSH 别名、`user@host` 或带端口的 `ssh://user@host:port`。从会话右上角打开终端，或使用 Ctrl + 反引号。Windows 主机打开其默认 SSH Shell，其他主机有项目路径时从该目录启动。清空 SSH 地址并保存即可解除绑定。

### 界面语言

在 **XTools → 设置 → 界面语言** 选择 **跟随 Kimi Code**、**简体中文** 或 **English**。默认跟随客户端语言。语言切换立即生效，所选设置会保存在本机。

## 安装

### 使用 Windows 便携启动器

正常退出 Kimi Code Desktop。下载带 `windows-x64-portable.zip` 后缀的 ZIP，完整解压后双击 `Launch.cmd`。已启用安装版时，先用对应包里的 `Uninstall.cmd` 恢复原生入口。自定义路径、快捷方式和源码启动见[便携启动说明](docs/installation.md#windows-x64-便携启动器)。

### 使用 Windows 安装包

从 [正式发布页](https://github.com/Arcueid77/kimi-code-xtools/releases/latest) 下载 Windows x64 ZIP，完整解压后双击 `Install.cmd`，再重开 Kimi Code Desktop。从 v0.2.0 起，使用对应版本包内的 `Repair.cmd` 可以修复入口，`Uninstall.cmd` 可以卸载。安装在自定义目录时，可在终端执行 `Install.cmd --app "安装目录"`。

### 使用 macOS 和 Linux 启动器

从同一发布页选择与客户端架构对应的启动器开发包，按[安装与升级说明](docs/installation.md)启动。macOS 开发包尚未签名和公证。macOS 和 Linux 的真实桌面验收范围见[平台支持矩阵](docs/support.md)。

### 交给 Agent 安装

将下面的提示词复制给能在本机运行命令的 Agent。

```text
请在我的 Windows 电脑上设置 kimi-code-xtools，优先使用免提权的便携启动器。

1. 阅读 https://github.com/Arcueid77/kimi-code-xtools 的 docs/installation.md。如果官方客户端已应用安装版补丁，保留现有安装模式。
2. 便携模式从正式 Release 下载 windows-x64-portable.zip，完整解压后从 Launch.cmd 打开客户端。如果当前发布还没有便携 ZIP，按文档从源码构建并启动。
3. 便携版用 Launch.cmd --status。安装包先看 Install.cmd --help，支持 --status 时运行 Install.cmd --status。旧包按安装文档检查。
4. 告诉我使用的模式和启动结果。便携模式此后从 Launch.cmd 打开。升级已有安装版时，安装完成后正常重开客户端。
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

**安装包用户** 在解压目录打开 PowerShell，先运行 `.\Install.cmd --help`。列出维护参数的版本可用 `.\Install.cmd --status` 查看状态，`.\Install.cmd --safe on` 暂停增强，`.\Install.cmd --safe off` 恢复。原生远程终端默认关闭，确认远控已启用后运行 `.\Install.cmd --terminal on` 并重开客户端。旧版包、macOS 和 Linux 见[安装与升级说明](docs/installation.md)。

**源码用户** 在仓库根目录运行下列 npm 命令。

| 命令 | 用途 |
| --- | --- |
| `npm run desktop:status` | 检查 XTools 是否已写入客户端启动入口。 |
| `npm run desktop:install` | 应用当前版本。客户端更新后也可重新运行此命令。 |
| `npm run desktop:uninstall` | 恢复原始启动入口。卸载后重启客户端。 |

自定义安装目录也可用于检查与卸载。在命令末尾追加 `-- --app "安装目录"`。

### 功能管理与安全模式

在 **XTools → 功能** 可以逐项选择 **自动、开启或关闭**。自动和开启都会执行兼容探测。关闭会清理该功能的界面和运行资源。界面会显示受影响的依赖、降级原因及重启要求。

重新开启远控后台后，XTools 会启动所需服务并重新接入已选设备。远端会话和附件支持在当前窗口切换。

**推荐** 使用通过探测的默认功能，**本机增强** 关闭远控功能。逐项调整后显示为 **自定义**。旧版「完整」也显示为自定义，保留原开关。设备选择、SSH 绑定和旧版的终端设置随安装迁移。

客户端升级后，可以在功能页重新探测。终端使用单独的安装补丁。源码版在仓库根目录应用终端设置后重开客户端。

```powershell
npm run desktop:configure -- --terminal on
npm run desktop:configure -- --terminal off
```

客户端无法进入界面时，在外部终端开启硬安全模式，然后正常重开 Kimi Code Desktop。受保护的安装目录需要 Windows 管理员授权。源码版可用以下命令。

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

启用定时检查后，Windows 后台每 6 小时读取所选频道的 GitHub Pages 静态清单。Stable 接收正式版，Beta 接收预发布版。正常检查无需登录 GitHub，API 限流也不影响静态清单。安装包仍从 GitHub Release 下载，安装前核对大小、SHA-256 和标签提交。Windows 保护的客户端目录会在需要写入时请求管理员授权。

安装确认后，空闲窗口会加载新版，远端会话会回到原来的主机和会话。正在生成或有未发草稿时，设置页显示「更新已就绪，待刷新」，可等安全时机或点击「立即刷新」。客户端关闭时，下次打开会直接加载新版。

| 命令 | 用途 |
| --- | --- |
| `npm run desktop:update -- check` | 立即检查当前频道，并沿用自动安装设置。 |
| `npm run desktop:update -- install` | 立即检查并安装新版一次。 |
| `npm run desktop:update -- status` | 查看已安装的 Release、检查状态或失败原因。 |
| `npm run desktop:update -- disable` | 关闭定时检查和自动安装。 |

### Kimi Code 升级后的自动修复

Windows 安装器会在客户端目录外保存离线缓存。Kimi Code 升级完成后，若 XTools 入口或资源缺失，后台会核对客户端版本和主模块 SHA-256。仅对已验证构建自动恢复上次安装的版本，未验证构建会暂停修复，已知不兼容版本禁止安装。离线修复独立于 GitHub Release 检查。

如果状态显示「已修复，待刷新」，当前窗口可能还没有加载 XTools。可以正常退出并重开 Kimi Code，或先切到「新建会话」再按 Ctrl+R。已安装的版本和修复状态均可通过 `npm run desktop:update -- status` 查看。

## 许可证

[MIT](LICENSE)

## 社区与交流

- 社区交流：[LINUX DO](https://linux.do/) - 新的理想型社区
- 问题反馈：[GitHub Issues](https://github.com/Arcueid77/kimi-code-xtools/issues)
