# 安装、升级与卸载

[正式发布页](https://github.com/Arcueid77/kimi-code-xtools/releases/latest)提供各平台包和更新清单 `update.json`。包含便携模式的版本会同时提供 Windows x64 安装包和便携 ZIP。各平台的验收范围见[支持矩阵](support.md)。

## Windows

| | Windows x64 便携启动器 | Windows x64 安装版 |
| --- | --- | --- |
| 发布包 | `*-windows-x64-portable.zip` | `*-windows-x64.zip` |
| 启动 | 每次从 `Launch.cmd` 或当前用户的快捷方式打开 | 安装后使用官方 Kimi Code Desktop 入口 |
| 官方安装目录 | 保留原文件，启动器无需提权 | 写入 XTools 入口，受保护的安装目录可能需要 Windows 授权 |
| 更新 | 替换 XTools 便携包 | 检查、安装、重载与客户端升级后的离线修复 |
| 远端原生终端 | 功能页显示不可用 | 新装默认关闭，需要远控会话、兼容的终端入口和 SSH 绑定 |

第一次使用建议先选便携启动器。看到左侧 **搜索** 下方的 **XTools** 就说明入口已加载。打开 **概览 → 快速上手**，选择导入 CLI 会话、本机正文搜索或多主机待处理。点 **开启并搜索** 可单独启用本机正文搜索，提交关键词后才开始扫描。较早版本可以在 **功能** 搜「正文」开启本机搜索，或直接打开 **导入会话**。

在 **XTools → 设置 → 界面与编辑** 打开 **开机自启动**，下次登录 Windows 时就会通过当前安装版或便携入口打开 Kimi Code。这个开关默认关闭，只作用于当前 Windows 用户。Windows 的 **启动应用** 可以单独禁用该启动项。安装版维护后台有独立的登录启动入口。

### 正式版与 Canary 并存

两套 Windows 客户端可以各用一个版本的 XTools。推荐两边都用安装版。

1. 正式版继续使用原来的包。首次安装 Canary 时，从 [Canary 发布页](https://github.com/Arcueid77/kimi-code-xtools/releases/tag/v1.6.1-canary.1) 下载 `*-windows-x64.zip`，解压到另一个文件夹。旧版 XTools 只有 Stable 和 Beta 两个频道。
2. 运行 Canary 包里的 `Install.cmd`。它只查找 `Kimi Code Canary.exe`。若为自定义目录，用 `.\Install.cmd --app "D:\Apps\Kimi Code Canary"` 指定。安装后重开 Canary。
3. 在各自的 **XTools → 设置 → 版本与维护** 核对版本和频道。全新安装的 Canary 默认选 Canary，定时检查和自动安装默认关闭。正式版使用 Stable 或 Beta，预览客户端使用 Canary。切换频道不会把 XTools 装到另一个客户端。
4. 修复或移除 Canary 时使用同一包的 `Repair.cmd` 或 `Uninstall.cmd`。正式版后台使用 `~/.kimi-code-xtools/remote/`，Canary 使用 `~/.kimi-code-xtools/canary/remote/`，登录启动项、缓存和安全模式各自独立。

并存只区分 XTools 的安装与配置。Kimi 的账号、项目和会话仍由官方客户端管理。旧版后台无法按客户端进程区分两个实例，使用不同账号远控时建议只打开目标客户端。Canary 版本更新频繁，自动安装与自动修复要求[Canary 兼容矩阵](https://github.com/Arcueid77/kimi-code-xtools/blob/canary/docs/compatibility.md)中的完整版本和摘要同时匹配。

若使用 Windows 便携包，请先退出运行中的桌面客户端。Canary 便携包的后台目录为 `~/.kimi-code-xtools/canary/portable/remote/`。

### Windows x64 便携启动器

1. 从官方菜单正常退出已经运行的 Kimi Code Desktop。如果目标客户端已写入 XTools 安装版入口，先使用同版本的 `Uninstall.cmd` 还原入口，再退出客户端。
2. 完整解压 `*-windows-x64-portable.zip`，双击解压目录里的 `Launch.cmd`。客户端使用自己的账号、项目与会话。
3. 启动器优先查找当前用户的安装位置，再检查系统安装位置，也识别 Canary 和 Preview。自定义安装可指定 EXE 或目录。

官方更新可能直接启动普通客户端。此时从托盘退出 Kimi Code，再用便携入口打开。启动器只连接自己启动并验证归属的进程。便携模式没有安装入口需要修复，也不会自动更新便携包。若官方接口改动导致加载失败，请解压适配新版的便携包。

```powershell
.\Launch.cmd --app "D:\Apps\Kimi Code\Kimi Code.exe"
.\Launch.cmd --status
.\Launch.cmd --desktop-entry
.\Launch.cmd --start-menu-entry
```

创建快捷方式时也可带上 `--app`。升级时正常退出客户端，换用新版便携包。目录变动后从新位置重新注册快捷方式。运行 `--remove-desktop-entry` 或 `--remove-start-menu-entry` 可移除相应入口，再删除解压目录即可卸载。便携模式将维护后台和安全状态保存在当前用户的 `~/.kimi-code-xtools/portable/` 下。

移动便携包后，从新位置打开 XTools，关闭再开启 **开机自启动** 即可更新启动路径。删除便携包前可运行 `Launch.cmd --remove-login-entry` 移除便携版的开机启动项。

`Launch.cmd --safe` 停止注入并释放便携后台，已打开的官方客户端可继续运行。调试端口随官方客户端退出而关闭。用 `Launch.cmd --enable` 解除安全模式，再从便携入口打开客户端。启动器只连接所启动且已验证归属的客户端回环端口。

### Windows x64 安装版

**更新前看哪里**　打开 **XTools → 功能** 查看当前构建和受限能力。在 **设置 → 版本与维护** 检查更新。v1.0 起，清单里的客户端版本和主模块 SHA-256 同时匹配时，已启用的自动安装才会继续。未知构建保留原版，可选「确认试用」。已知不兼容时禁止安装。离线自动修复也只恢复经过验证的构建。未知构建请先检查兼容状态，再决定是否手动安装。v0.7.7 等旧后台看不懂新字段，首次自动升级若被候选安装器拦住会显示失败原因，可继续用旧版。

**回退**　有可用记录时点击「回退至」并再次确认。需要联网获取上一正式版，回退前会关闭自动安装，之后可自行重新开启。只回退 XTools，不回退 Kimi Code、会话或设置。换过客户端构建、缺少已运行记录、从源码安装等情况下可能没有此按钮。若界面无法启动，可用相应版本的安全模式或卸载入口。[回退条件](feature-management.md#升级检查与恢复)

下载 `*-windows-x64.zip`，完整解压后双击 `Install.cmd`，再正常重开 Kimi Code Desktop。自定义安装位置可传入 `Install.cmd --app "安装目录"`。

Windows 安装器写入独立渲染入口，维护后台随 Windows 登录启动。Stable、Beta 和 Canary 分别读取 GitHub Pages 上的 `update.json`，从 GitHub Release 下载安装包，应用前核对安装包和标签提交。

**升级后找不到入口时**，从 Windows 开始菜单打开 **修复 XTools** 或 **修复 XTools Canary**。这两个入口分别使用当前用户目录下的缓存和维护程序，解压目录可以移走。修复会先查本地缓存，必要时检查所选频道，并在安装新版前询问。系统安装目录可能需要 Windows 管理员授权。

后台自动修复也会先查缓存。若需等待适配版，开启「自动检查更新」后会立即检查并每隔 30 分钟复查，打开「发现后自动安装」后才会自动安装。修复完成后，已加载 XTools 的空闲窗口会自行刷新。窗口如果早于修复打开，请保存草稿，切到新建会话后按 `Ctrl+R`，或正常退出并重开客户端。

旧版后台需要先安装一次具备此功能的安装包。找不到快捷方式或缓存缺失时，下载兼容版本运行 `Install.cmd`。同版本离线重装可用 `Repair.cmd`，卸载用 `Uninstall.cmd`。[更新与修复流程](feature-management.md#升级检查与恢复)

在解压目录打开 PowerShell，运行 `.\Install.cmd --help`。若帮助列出以下参数，直接使用当前安装版本对应的包即可，无需安装 Node.js 或 npm。

| 命令 | 作用 |
| --- | --- |
| `.\Install.cmd --status` | 查看入口、安全模式、维护后台和终端补丁状态。 |
| `.\Install.cmd --safe on` | 恢复官方入口，停止维护后台并关闭后台的登录启动。 |
| `.\Install.cmd --safe off` | 重新应用已保存的功能设置。 |
| `.\Install.cmd --terminal on` 或 `off` | 应用或移除原生终端入口。安全模式下先保存设置，退出安全模式时应用。 |

修改后重开客户端。自定义安装路径在命令末尾追加 `--app "安装目录"`。终端还需要在 **远程主机 → 管理 → 终端** 绑定 SSH 目标。

v0.6.3 等旧包可用 `.\runtime\node.exe .\payload\scripts\desktop.mjs safe status` 查看安全模式，用 `.\runtime\node.exe .\payload\scripts\desktop-doctor.mjs` 查看诊断。需要还原官方入口时运行包内的 `Uninstall.cmd`。

维护进程异常退出时，独立恢复入口会尝试重启。打开 **XTools → 设置 → 版本与维护** 可查看状态，并在离线时使用 **恢复后台**。健康检查完成后，安装模式可继续检查更新。

## macOS 启动器开发包

按官方 Kimi Code 的架构下载 arm64 或 x64 ZIP。将解压得到的 `Kimi XTools.app` 放到常用应用目录，先从菜单正常退出已在运行的 Kimi Code，再打开 XTools 启动器。Dock 可以保留该入口，窗口、登录和会话继续使用官方客户端。

升级时替换 XTools 自身的启动器。从新版入口打开已有增强实例时，入口会提示版本差异，可正常退出 Kimi Code 后重开。单纯重载渲染页面时，启动器会对同一个受控实例恢复加载。官方更新改动进程或调试端点后，如无法恢复，从增强入口正常重开。

在应用所在目录运行 `"./Kimi XTools.app/Contents/MacOS/Kimi XTools" --safe` 可开启安全模式，传入 `--enable` 可恢复。卸载时正常退出客户端，再移除 XTools 启动器。发布页上的 macOS 开发包尚待签名和公证。

## Linux 启动器开发包

下载并解压与桌面架构一致的 arm64 或 x64 `.tar.gz`，执行 `./kimi-xtools`。启动器查找常见安装位置和用户应用目录中的 AppImage。自定义 deb/rpm 安装目录或 AppImage 路径可显式指定。

```sh
./kimi-xtools --app "$HOME/Applications/Kimi Code.AppImage"
./kimi-xtools --desktop-entry
```

第二条命令在用户的应用菜单注册 XTools 入口。升级时从发布页下载新版启动器，安装路径变化后从新位置重新注册。卸载时先退出客户端，运行 `./kimi-xtools --remove-desktop-entry`，再移除解压目录。用 `--safe` 暂停增强，用 `--enable` 恢复。

## 从源码构建

Windows 安装模式运行 `npm ci` 和 `npm run desktop:install`。Windows 便携模式和 macOS/Linux 启动器都可从仓库根目录构建共享运行时。

```sh
npm ci
npm run runtime:build
npm run runtime:launch -- --app "/path/to/Kimi Code"
```

Windows 也可执行 `npm run runtime:launch` 自动查找客户端，或追加 `-- --app "D:\Apps\Kimi Code"` 指定位置。

打包使用已校验的官方 Node 归档，成品自带运行时。Windows x64 使用 `npm run runtime:package -- .\node-v24.23.0-win-x64.zip dist`。macOS/Linux 使用相应架构的 `.tar.xz` 归档，可以追加 `--assemble-target darwin-arm64` 等目标来组装开发包。Windows 便携包在 Windows x64 上打包并用内置 Node 验证加载入口。

macOS 打包脚本支持可选的 Developer ID 签名和公证。向目标 runner 的打包进程提供 `XTOOLS_MAC_SIGN_IDENTITY` 和 `XTOOLS_MAC_NOTARY_PROFILE`，可执行签名、校验、公证和贴票。凭据由 runner 的钥匙串提供。

## Windows quick start

- **Portable launcher.** Quit Desktop, extract the ZIP ending in `windows-x64-portable.zip`, and open `Launch.cmd`. Use `--app "D:\Apps\Kimi Code"` for a custom installation. If an installer patch is present, restore the official entry with `Uninstall.cmd` before switching.
- **Start at sign-in.** In **XTools → Settings → Interface & editing**, turn on **Start at sign-in** to open Kimi Code through the current installation or portable launcher when you sign in. It is off by default and applies to your Windows account. Windows Startup apps can disable this entry. After moving the portable package, turn the setting off and on from the new location. To remove the portable startup entry before deleting the package, run `Launch.cmd --remove-login-entry`.
- **Shortcuts and safe mode.** Add or remove the current user's shortcuts with `--desktop-entry`, `--start-menu-entry`, `--remove-desktop-entry`, or `--remove-start-menu-entry`. Use `--safe` to stop the enhancement, and `--enable` before the next launcher start to resume. The portable launcher leaves Desktop's files intact and needs no administrator access.
- **Installer.** Extract the ZIP ending in `windows-x64.zip`, open `Install.cmd`, and reopen Desktop. This mode supports native remote terminals, Release updates, and repair after Desktop upgrades. Open PowerShell in the extracted folder and run `.\Install.cmd --help`. Use `--status`, `--safe on`, `--safe off` or `--terminal on` / `off` if listed. Use the package matching the installed release and reopen Desktop after changes. For v0.6.3 run `.\runtime\node.exe .\payload\scripts\desktop-doctor.mjs` to check the installation.
- **After a Desktop upgrade.** Search Start for **Repair XTools** or **Repair XTools Canary**. The helper tries the offline cache first. If it needs a compatible release, automatic checks run immediately and then every 30 minutes on your selected channel. Manual repair asks before installing a new release. A window opened before repair may need a restart. Older installations need a compatible `Install.cmd` package to add this shortcut. For portable mode, quit Desktop fully and reopen it with `Launch.cmd`.
- **Maintenance.** The recovery launcher restarts a stopped maintenance process. In **XTools → Settings → Version & maintenance**, choose **Recover service** if the helper is disconnected. The updater becomes available after the helper passes its health check.
