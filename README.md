# kimi-code-xtools

简体中文 · [English](README.en.md)

适用于 Windows 版 Kimi Code Desktop 的增强工具。

## 功能

| 功能 | 使用方式 |
| --- | --- |
| XTools 工作区 | 点击左侧 **Search** 下方的 **XTools**，查看会话指标、管理远程主机和调整更新设置。 |
| 远程会话 | 在左侧项目列表下方打开 **远程主机 → 管理**，选中已开启远控的设备。展开主机与项目后，在主对话区继续原会话。 |
| 远程附件 | 在远端会话的输入框添加文件。文件上传到会话所属主机，输入框会显示上传进度。 |
| 跨设备搜索 | 从左侧 **Search** 搜索本机和已接入设备的会话。结果显示设备名，并可直接打开原会话。 |
| 远程终端 | 在 **远程主机 → 管理 → 终端** 为设备绑定 SSH 地址。在该设备的会话中打开原生终端面板。 |
| 生成指标 | TPS 显示在输入框的上下文环左侧。上下文环隐藏时，TPS 显示在模型选择器左侧。悬停或键盘聚焦可查看首字延迟和缓存命中率。 |
| 不关联项目的会话 | 新建会话时打开项目选择器，在 **添加项目** 下方选择 **不关联项目**。 |

TPS 按最近一次模型请求的输出 Token 数和流式生成耗时计算。耗时由会话事件推算时，数值前显示 `≈`。当前会话没有采样数据时显示 `— TPS`。

不关联项目的会话在侧栏显示为 **无项目会话**，共用用户目录下的 `.kimi-code-xtools-standalone`。Kimi Code Desktop 创建会话时会隐式登记这个目录。首次开启时，客户端可能会提示信任该工作目录。

远程主机使用当前登录账号。主机上的 Kimi Code Desktop 需保持运行并开启远程控制。文件和任务保留在会话所属主机。[远控维护说明](docs/remote-control.md)

新建会话的项目选择器先列出本地项目，再按主机分组显示远端项目。

终端可以绑定 SSH 别名、`user@host` 或带端口的 `ssh://user@host:port`。从会话右上角打开终端，或使用 Ctrl + 反引号。Windows 主机打开其默认 SSH Shell，其他主机有项目路径时从该目录启动。清空 SSH 地址并保存即可解除绑定。

## 安装

### 交给 Agent 安装

将下面的提示词复制给能在本机运行命令的 Agent。

```text
请在我的 Windows 电脑上安装 kimi-code-xtools。

1. 优先使用当前工作区里已有的源码。如果没有，从 https://github.com/Arcueid77/kimi-code-xtools 获取。
2. 在源码目录运行 npm run desktop:install。若 Kimi Code Desktop 装在自定义目录，在命令末尾追加 -- --app "安装目录"。
3. 运行 npm run desktop:status 确认安装状态。使用自定义目录时，传入相同的参数。
4. 告诉我安装结果。成功后提醒我重启 Kimi Code Desktop。遇到权限错误时，请给出需要在管理员终端运行的完整命令和工作目录。
```

### 手动安装

下载源码或克隆仓库，在项目根目录运行以下命令。客户端装在 `Program Files` 时，请使用管理员终端。

```powershell
npm run desktop:install
```

安装会备份原始渲染入口并启动远控后台。重启 Kimi Code Desktop 后，侧栏会出现 **XTools** 和 **远程主机**。

客户端装在自定义目录时，用 `--app` 指定路径。

```powershell
npm run desktop:install -- --app "D:\Apps\Kimi Code"
```

## 检查、更新与卸载

| 命令 | 用途 |
| --- | --- |
| `npm run desktop:status` | 检查 XTools 是否已写入客户端启动入口。 |
| `npm run desktop:install` | 应用当前版本。客户端更新后也可重新运行此命令。 |
| `npm run desktop:uninstall` | 恢复原始启动入口。卸载后重启客户端。 |

自定义安装目录也可用于检查与卸载。在命令末尾追加 `-- --app "安装目录"`。

### GitHub Release 自动更新

安装这版 XTools 后，可在 **XTools → 设置** 开启自动检查更新。也可以在源码目录运行下方命令。自定义安装目录可在 `enable` 后追加 `--app "安装目录"`。

```powershell
npm run desktop:update -- enable
```

Windows 登录后台使用现有的 gh 和 Git 登录，每 6 小时检查一次当前仓库的最新正式 Release。更新按 tag 拉取到用户目录下的 `.kimi-code-xtools\remote\updates\releases`。Windows 保护的客户端目录会在需要写入时请求管理员授权。

安装确认后，打开的窗口会加载新版，远端会话会回到原来的主机和会话。客户端关闭时，下次打开会直接加载新版。

| 命令 | 用途 |
| --- | --- |
| `npm run desktop:update -- check` | 立即检查正式 Release。 |
| `npm run desktop:update -- status` | 查看已安装的 Release、检查状态或失败原因。 |
| `npm run desktop:update -- disable` | 关闭后续自动检查。 |

### Kimi Code 升级后的自动修复

每次安装都会在客户端目录外保存离线缓存。Kimi Code 升级完成后，后台发现 XTools 的入口或资源缺失，就从缓存恢复上次安装的版本。离线修复独立于 GitHub Release 检查。

如果状态显示「已修复，待刷新」，当前窗口可能还没有加载 XTools。可以正常退出并重开 Kimi Code，或先切到「新建会话」再按 Ctrl+R。已安装的版本和修复状态均可通过 `npm run desktop:update -- status` 查看。
