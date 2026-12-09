# 安装、升级与卸载

[正式发布页](https://github.com/Arcueid77/kimi-code-xtools/releases/latest)提供 Windows x64 安装包、macOS 和 Linux 的 arm64 与 x64 启动器开发包，以及 Windows 更新检查使用的 `update.json`。各平台的验收范围见[支持矩阵](support.md)。

## Windows

下载 Windows x64 ZIP，完整解压后双击 `Install.cmd`，再正常重开 Kimi Code Desktop。自定义安装位置可传入 `Install.cmd --app "安装目录"`。

Windows 安装器写入独立渲染入口，维护后台随 Windows 登录启动。更新检查优先使用发布页附带的 `update.json`，应用前核对安装包和标签提交。官方客户端升级替换入口时，后台可用离线缓存恢复并验证。需要手动处理时，从对应版本的 ZIP 运行 `Repair.cmd` 或 `Uninstall.cmd`，再重开客户端。可用 `npm run desktop:status` 和 `npm run desktop:doctor` 检查状态。[更新与修复流程](feature-management.md#升级检查与恢复)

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

Windows 沿用 `npm ci` 和 `npm run desktop:install`。macOS/Linux 开发时可从仓库根目录运行以下命令。

```sh
npm ci
npm run runtime:build
npm run runtime:launch -- --app "/path/to/Kimi Code"
```

打包使用已校验的官方 Node 归档，成品自带运行时。目标机上运行 `npm run runtime:package -- /path/to/node-v24.23.0-平台-架构.tar.xz dist`。另一平台可追加 `--assemble-target darwin-arm64` 等目标组装开发包，并在目标机验收。支持的目标为 `darwin-arm64`、`darwin-x64`、`linux-arm64` 和 `linux-x64`。

macOS 打包脚本支持可选的 Developer ID 签名和公证。向目标 runner 的打包进程提供 `XTOOLS_MAC_SIGN_IDENTITY` 和 `XTOOLS_MAC_NOTARY_PROFILE`，可执行签名、校验、公证和贴票。凭据由 runner 的钥匙串提供。
