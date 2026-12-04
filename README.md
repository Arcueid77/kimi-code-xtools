# kimi-code-xtools

简体中文 · [English](README.en.md)

适用于 Windows 版 Kimi Code Desktop 的增强工具。

## 功能

| 功能 | 使用方式 |
| --- | --- |
| XTools 面板 | 点击左侧 **Search** 下方的 **XTools**，查看生成速度或开启无项目会话。 |
| 生成指标 | TPS 显示在输入框的上下文环左侧。上下文环隐藏时，TPS 显示在模型选择器左侧。悬停或键盘聚焦可查看首字延迟和缓存命中率。 |
| 无项目会话 | 新建会话时，点击项目选择器旁的 **无项目**。 |

TPS 按最近一次模型请求的输出 Token 数和流式生成耗时计算。耗时由会话事件推算时，数值前显示 `≈`。当前会话没有采样数据时显示 `— TPS`。

无项目会话共用用户目录下的 `.kimi-code-xtools-chat`。首次开启时，Kimi Code Desktop 可能会提示信任这个工作目录。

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

安装会备份原始渲染入口。重启 Kimi Code Desktop 后，侧栏会出现 **XTools**。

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
