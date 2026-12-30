# kimi-code-xtools

简体中文 · [English](README.en.md)

**Kimi Code Desktop 的开源增强工具箱。** 在历史会话里找回上周跑过的命令，把本机 CLI 会话导入桌面，或请另一个模型在右侧栏审阅代码。用多台电脑时，还能在同一窗口继续远端对话并处理审批。

**[下载稳定版](https://github.com/Arcueid77/kimi-code-xtools/releases/latest)** · [Beta 版](https://github.com/Arcueid77/kimi-code-xtools/releases/tag/v1.7.0-beta.6) · [Canary 版](https://github.com/Arcueid77/kimi-code-xtools/releases/tag/v1.6.1-canary.1) · [功能实拍](#功能实拍) · [安装与卸载](docs/installation.md) · [交给 Agent 安装](#交给-agent-安装) · [更新记录](CHANGELOG.md)

| Windows x64 | 选择安装包 | 怎么打开 |
| --- | --- | --- |
| **首次试用** | `*-windows-x64-portable.zip` | 正常退出 Kimi Code Desktop，完整解压下载的 ZIP。每次双击 `Launch.cmd` 启动，无需提权，不改动官方安装文件。 |
| **自动更新、升级后修复或原生远程终端** | `*-windows-x64.zip` | 解压后运行 `Install.cmd`，再重开客户端。安装版会修改启动入口，并在登录时启动维护后台。运行 `Uninstall.cmd` 可还原官方入口。 |

macOS 和 Linux 提供 x64、arm64 启动器开发包。[平台支持](docs/support.md) · [客户端兼容矩阵](docs/compatibility.md) · [MIT 许可证](LICENSE)

## 快速上手

打开侧栏 **搜索** 下方的 **XTools**，在 **概览 → 快速上手** 选择对应入口。

- **找回一段代码。** 点 **开启并搜索**，输入函数名或报错信息，再点开匹配项回到原消息、代码块或终端输出。
- **接续 CLI 会话。** 在 **导入会话** 搜索 [24 种工具的本地记录](docs/feature-management.md#本机-cli-会话交接)。检查脱敏预览，选定项目后创建草稿，默认不发送。
- **处理远程审批。** 两台电脑登录同一账号，目标机保持 Desktop 运行并开启远程控制。在 **远程主机** 选中设备，再到 **待处理** 打开等待审批或回复的会话。

本机正文搜索和交接预览均在本机处理。**推荐** 预设会在登录后查询 Kimi 设备列表，只用本机时可在 **功能** 中切换为 **本机增强**。交接到远端项目时，创建草稿就会把 Markdown 上传到目标主机，请先检查预览内容。

## 1.6 新功能

**孤立本地会话** 和 **额度恢复后继续** 的入口默认可用。升级会保留已保存的关闭设置。若看不到入口，可在 **XTools → 功能** 将对应选项改为 **自动**。

| 想做什么 | 从哪里开始 |
| --- | --- |
| 发消息前先看文件 | 选好本机或远控项目，点输入框旁的 **浏览文件**。支持只读预览不超过 128 KiB 的 UTF-8 文本和 Markdown。列表显示 `.env.example` 等模板，隐藏实际的 `.env` 文件，预览会遮盖识别出的密钥。 |
| 引用其他会话用过的文件 | 点 **引用项目文件**，按文件名筛选同一主机、同一项目近期会话读写过的文件。用方向键选择后按 **Enter**，可在光标处插入 `@相对路径` 并保留原草稿。 |
| 找出路径重复的项目 | 在 **概览** 或 **诊断** 查看 **重复项目**。同一主机上指向相同路径的项目会列出各自的 ID 和可用会话数。XTools 不会合并或删除项目。 |
| 找回已移除项目的会话 | 在 **导入会话 → 来源** 选择 **已隐藏或孤立的本地会话** 后，才会按需执行只读扫描。核对脱敏预览后，只能在当前本地项目或原路径对应的本地项目中创建草稿。原记录保持不变。 |
| 额度恢复后继续 | 上一轮失败后，在输入框上方勾选 **额度恢复后继续**。复选框默认未勾选，一次只能预约一个会话。切换会话、输入内容或手动发送都会取消预约。 |
| 刷新本机模型列表 | 在外部编辑并保存 `config.toml` 后，XTools 会等文件稳定再刷新本机列表。当前使用远端模型时，会等切回本机后再刷新。 |
| 居中显示公式 | 在 **功能** 开启 **行间公式居中**。默认保留原生对齐方式，行内公式不变，长公式仍可横向滚动。 |

**预约后，什么时候会发送？** 未预约时，这项功能不会发起请求或读取磁盘。勾选后，只有本机窗口聚焦、确认该轮因限流失败、耗尽的额度已进入新周期且队列为空时，XTools 才会尝试发送一次“继续”。发送会消耗额度，失败不重试。远控会话或状态不明时仅提醒。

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

## 功能

### 会话与项目

| 功能 | 使用方式 |
| --- | --- |
| 本机正文搜索 | 在普通和归档会话中查找消息、代码块和保留下来的终端工具输出。扫描按批次进行，可暂停、继续或取消，离开页面自动暂停。 |
| 导入会话 | 在 **XTools → 导入会话** 按来源、标题或原目录查找。可选最近几轮，并分别排除文件路径或工具摘要。预览会标出被遮盖、截短或略去的内容。 |
| 复制对话到其他项目 | 右键侧栏会话，选 **复制对话到其他项目…**。选定主机和项目，点 **预览交接** 查看用户消息和 Kimi 回复，再点 **创建草稿**。原附件不随对话复制。 |
| 不关联项目 | 新建会话时，在项目选择器的 **添加项目** 下方选 **不关联项目**。侧栏会在所属主机下显示 **无项目会话**。 |
| 项目和会话排序 | 项目标题显示运行中和待确认的数量。在同一项目内拖动会话或按 **Alt+↑ / Alt+↓** 调整，点恢复按钮可回到最近活动排序。远程项目的手动顺序按主机保存。 |
| 书签与导出 | 给轮次加备注和标签，按标签筛选并跳回原文。在 **概览** 导出当前会话的 Markdown，也可批量导出 ZIP，单独重试失败项。 |

导入和跨项目复制都会新建会话，原会话保持不变。只有手动选择立即发送时，XTools 才会在核对目标会话、完整草稿和附件后触发原生发送。跨项目复制长对话或交接到远端时，内容会作为 Markdown 附件上传到目标主机。[交接范围](docs/feature-management.md#跨项目复制)

创建无项目会话时，Kimi Code Desktop 会在所属主机的用户目录下隐式登记 `.kimi-code-xtools-standalone`。首次打开时可能会提示信任该工作目录。

### 写消息与审阅代码

| 功能 | 使用方式 |
| --- | --- |
| [并行实现](docs/feature-management.md#并行实现) | 默认关闭。在 **XTools → 功能** 开启后，输入任务，点模型左侧的 **并行 ×2**。确认后，2–4 个候选独立实现并接受匿名评审。本机可按需复制，自动识别项目脚本，没有测试也能做静态评审。查看最终 Diff 后再应用。远控项目支持下载补丁或交接草稿，无需远端安装 XTools。仅用于可信项目，会消耗额外额度。 |
| [执行模型与顾问](docs/feature-management.md#执行模型与顾问) | 点模型选择器旁的 **顾问**，选择模型并确认共享范围。点 **立即咨询**，在右侧栏查看问题、答复、用量和转交内容。关闭侧栏不会中断咨询。 |
| 提示词片段 | 在输入框的 **提示词** 中搜索并插入常用短文本。可在导出设置时排除片段。导入设置时默认保留本机片段，勾选替换才会覆盖。 |
| 文件和 Diff 查找 | 点回复中的文件名和行号打开预览。按 **Ctrl+F / Command+F** 查找，用 **Enter / Shift+Enter** 前后跳转。Git Diff 和会话变更均可搜索新增行、删除行和上下文。 |
| 编辑器与项目 | 在本地文件预览工具栏选择外部编辑器，支持时可定位到行号。支持原生拖放的客户端可直接把文件夹拖到侧栏创建项目。 |
| 撤回与粘贴 | 原生 **撤回消息** 会移除该条及后续消息，把原文放回输入框。文件变动需另行处理。在 **功能** 开启粘贴增强后，可清理格式或把长文本转为 TXT 附件。 |
| 历史图片按需加载 | 多图回复先显示文字。少于 5 张项目图片时滚动到图片再加载，5 张及以上可单独点击或 **加载全部**。失败可重试，点已加载的图片查看原图。 |

默认 **不选顾问**。首次选择模型时，预选 **执行模型按需调用** 和 **自动回传**，确认共享并保存后才生效。每次咨询会共享上下文并消耗额外额度，自动回传可能开启新一轮付费执行。可在 **高级设置** 关闭回传，或将审阅时机改为 **仅手动**。已有配置保持不变。

### 速度、请求与额度

| 功能 | 使用方式 |
| --- | --- |
| 输入框指标 | 查看首字等待（TTFT）、生成速度（tok/s）、上下文占用和缓存命中率。悬停看详情，点时钟固定展开。原生用量弹层可用时，点上下文数字打开。 |
| 请求与错误 | 按主机、项目、模型、时间或状态筛选。定位缓存骤降、冷缓存写入和上下文压缩，在同一来源提供请求和返回模型时比较差异。可打开原会话或导出元数据。 |
| 额度与活动 | 在 **概览** 查看剩余额度、恢复时间、5 小时和每周消耗曲线、按天和模型统计的活动热力图，以及上下文构成与压缩次数。可单独开启多设备统计。 |
| 额度提醒 | 开启 10% 提醒并允许通知后，聊天期间每分钟检查一次。提醒本身不会发送消息。 |

**怎么看速度？** 生成中的 `≈ tok/s` 根据连续收到的思考和回答估算。等待首字时，沿用的速度会标注「上一请求」。成批到达时，`≈ 57.1 tok/s · 均速` 包含首字等待。请求失败、中断或数据不足时显示 `— tok/s`，其他指标仍可查看。

请求记录最多在本机保留 30 天、5,000 条。记录页的「接口计时 TPS」使用接口返回的流式耗时，短回复也可能有值。[计时依据与统计范围](docs/feature-management.md#诊断与用量边界)

### 远程主机

| 功能 | 使用方式 |
| --- | --- |
| 远程会话 | 在侧栏 **远程主机 → 管理** 选择设备。侧栏和项目选择器先列本机项目，再按主机分组。展开项目即可继续原会话，文件和任务留在所属主机。 |
| 远程项目 | 悬停或用 **Tab** 聚焦主机行，点 **新建项目**。选择或创建文件夹，再点 **添加项目**。已有目录直接定位到原项目。左侧的折叠按钮只影响该主机。 |
| 多设备待处理 | 在 **XTools → 待处理** 查看运行中、等待审批或回复、新完成及近期失败的会话。离线时标明上次观察到的状态。 |
| 跨设备搜索 | 从侧栏 **搜索** 查找本机和已接入设备的会话。点带有设备名的结果打开原会话。 |
| 远程附件 | 在远端会话输入框添加文件。文件上传到会话所属主机，输入框显示上传进度。 |
| 远程终端 | Windows 安装版需先启用[终端补丁](#检查更新与卸载)。在 **远程主机 → 管理 → 终端** 绑定 SSH 地址，从会话右上角打开终端，或按 Ctrl + 反引号。 |

原生 SSH 主机与 XTools 远控主机可同时使用。添加 SSH 项目请从 Kimi Code Desktop 的原生 SSH 入口选择主机和目录。远程终端接受 SSH 别名、`user@host` 或 `ssh://user@host:port`，清空地址并保存即可解绑。[远控维护说明](docs/remote-control.md)

### 外观与设置

- **设置 → 界面与编辑** 可调整阅读宽度、间距、用户消息颜色、字体和字重。Windows 安装版和便携版还可开启当前用户的 **开机自启动**，默认关闭。
- **设置 → 配置迁移** 可导入导出设置，或用 WebDAV 手动同步设置、SSH 简单别名和书签锚点。WebDAV 上传会包含提示词片段正文。
- **功能** 中可分别启用自定义 CSS、外观脚本和出站状态通知。通知只发匿名状态摘要。外发凭据由 Windows DPAPI、macOS 钥匙串或 Linux Secret Service 保护。[功能开关与边界](docs/feature-management.md)

### 界面语言

在 **XTools → 设置 → 界面与编辑 → 界面语言** 选择 **跟随 Kimi Code**、**简体中文** 或 **English**。默认跟随客户端语言。切换立即生效，偏好保存在本机。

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

**客户端兼容性**　Windows 安装版按 Kimi Code 的版本和前端文件摘要判断是否自动安装。已核对 1.6.1、1.7.0、1.7.1、1.7.2、1.8.0、1.8.1 和 1.9.0 的指定构建。Canary 单独按构建审核。其他构建默认只提示。打开 **XTools → 功能** 查看各项探测结果。符合回退条件时，**设置 → 版本与维护** 提供上一版入口。[查看兼容矩阵](docs/compatibility.md)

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

同时装了 Kimi Code 和 Kimi Code Canary？保留正式版里的 XTools，另用 [Canary 安装包](https://github.com/Arcueid77/kimi-code-xtools/releases/tag/v1.6.1-canary.1) 的 `Install.cmd` 安装到 Canary。两个客户端分别管理更新、修复和卸载。[双版本安装说明](docs/installation.md#正式版与-canary-并存)

从 v1.6.1-canary.1 起，Windows 安装版可在 **XTools → 设置 → 版本与维护 → 更新频道** 选择 **Stable**、**Beta** 或 **Canary**。若维护后台未连接，点 **恢复后台**，恢复后再检查更新。便携版请下载并解压新包。

在 **XTools → 设置 → 版本与维护**，可以分别开启 **自动检查更新** 和 **发现后自动安装**。开启自动安装后，手动或定时检查发现新版都会开始安装。关闭自动安装时，发现新版后可点击 **立即更新** 安装一次。

也可以在源码目录运行下方命令同时开启两项。自定义安装目录可在 `enable` 后追加 `--app "安装目录"`。

```powershell
npm run desktop:update -- enable
```

开启定时检查后，Windows 维护后台每 6 小时读取所选频道的 GitHub Pages 静态清单。Stable 跟踪正式版，Beta 预览新功能，Canary 跟进 Kimi Code Canary。清单检查不需要登录 GitHub，也不受 API 限流影响。安装包仍从 GitHub Release 下载，安装前校验大小、SHA-256 和标签提交。写入受保护的客户端目录时，Windows 会请求管理员授权。

安装确认后，空闲窗口会加载新版，远端会话会回到原来的主机和会话。正在生成或有未发草稿时，设置页显示「更新已就绪，待刷新」，可等安全时机或点击「立即刷新」。客户端关闭时，下次打开会直接加载新版。

| 命令 | 用途 |
| --- | --- |
| `npm run desktop:update -- check` | 立即检查当前频道，并沿用自动安装设置。 |
| `npm run desktop:update -- install` | 立即检查并安装新版一次。 |
| `npm run desktop:update -- status` | 查看已安装的 Release、检查状态或失败原因。 |
| `npm run desktop:update -- disable` | 关闭定时检查和自动安装。 |

### Kimi Code 配置检查

在 **设置 → 版本与维护** 找到 **Kimi Code 配置检查**，点击 **检查配置**。启动时也会检测 `config.toml` 中 `[loop_control]` 已弃用的键名。确认修复后，XTools 会先校验 TOML 并备份原文件。如果文件已被修改，需重新预览。

<a href="docs/images/zh/config-repair-dialog.png"><img src="docs/images/zh/config-repair-dialog.png" alt="Kimi Code 旧配置键名和修复前备份提示" width="418"></a>

### Kimi Code 升级后的自动修复

**Windows 安装版**会先尝试从本地缓存恢复。若缓存尚未适配，已开启自动检查的后台会立即查找当前频道的兼容版本，之后每 30 分钟复查。只有客户端版本和主模块 SHA-256 均已审核，且你开启了自动安装，后台才会安装新版。

入口消失时，可以在 Windows 开始菜单搜索 **修复 XTools**。手动修复会在安装新版前询问。旧版没有此快捷方式时，请下载适配当前客户端的安装包，运行 `Install.cmd`。

**Windows 便携版**没有写入客户端的入口。官方升级后若看不到 XTools，请正常退出 Kimi Code，再从 `Launch.cmd` 或便携快捷方式打开。若新版接口有变化，请换用兼容的便携包。

如果状态显示「已修复，待刷新」，当前窗口可能还没有加载 XTools。可以正常退出并重开 Kimi Code，或先切到「新建会话」再按 `Ctrl+R`。已安装版本和修复状态可通过 `npm run desktop:update -- status` 查看。

## 许可证

[MIT](LICENSE)

## 社区与交流

- 社区交流：[LINUX DO](https://linux.do/) - 新的理想型社区
- 问题反馈：[GitHub Issues](https://github.com/Arcueid77/kimi-code-xtools/issues)
