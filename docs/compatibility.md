# Kimi Code Desktop 兼容矩阵 / Compatibility

由官方 Windows x64 资源生成。自动安装要求完整版本和主模块摘要同时匹配。Canary 逐个构建审核，未勾选的构建仅用于预警。
Generated from Windows x64 resources. Automatic installation requires the exact version and renderer digest. Each Canary build is reviewed separately. Unchecked builds are monitored only.

| Desktop | 入口摘要 / SHA-256 | 项目列表 / Projects | 刷新 / Refresh | 发送 / Send | 接收 / Accept | 原生拖入 / Drop | 撤回 / Undo | 取消 / Cancel | 终端接入 / Hook | 自动安装 / Auto |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1.6.1 | 35f71e1bb4b7 | store | store | POST | POST | ✓ | ✓ | ✓ | ✓ | ✓ |
| 1.7.0 | 72a21b748288 | store | api | POST | POST | ✓ | ✓ | ✓ | ✓ | ✓ |
| 1.7.1 | e06fd1895516 | accessor | api | PUT | POST, PUT | ✓ | ✓ | ✓ | ✓ | ✓ |
| 1.7.2 | d050413e9f6f | accessor | api | PUT | POST, PUT | ✓ | ✓ | ✓ | ✓ | ✓ |
| 1.8.0 | ca70dda63a21 | accessor | api | PUT | POST, PUT | ✓ | ✓ | ✓ | ✓ | ✓ |
| 1.8.1 | efd3f011a8c7 | accessor | api | PUT | POST, PUT | ✓ | ✓ | ✓ | ✓ | ✓ |
| 1.8.0-canary.20261218032515-de6c33a | 30f548cfa670 | accessor | api | PUT | POST, PUT | ✓ | ✓ | ✓ | ✓ | — |
| 1.8.0-canary.20261222032348-8306c65 | 299983fb120b | accessor | api | PUT | POST, PUT | ✓ | ✓ | ✓ | ✓ | — |
| 1.9.0-canary.20261228085019-2019fa3 | 05f7c11a0a7f | accessor | api | PUT | POST, PUT | ✓ | ✓ | ✓ | ✓ | ✓ |

验证 81 组发送路由，每组覆盖排队和插队。终端接入仅指安装版匹配到唯一入口。便携版不改入口。
The 81 simulated pairs cover queue and steer. The terminal column denotes a unique installer hook. Launchers leave the app untouched.

检查覆盖原生组件与 Store、消息路由、事件订阅、指标字段、文件与 Diff 预览入口，以及终端和托盘接口。隔离浏览器对所有功能执行兼容探测，用模拟请求验证目录拖入、撤回历史、主机状态变化和重复挂载。
Checks cover native components and stores, message routing, subscriptions, metrics, file and diff previews, terminal and tray APIs. Browser fixtures probe every feature and exercise folder drops, undo, host transitions and remounting with simulated I/O.

这些结果覆盖静态接口和隔离测试。真实设备投递、SSH 登录、跨平台桌面操作及性能验收范围见[支持说明](support.md)。
These results cover interface checks and isolated tests. See [support](support.md) for live device, SSH, platform and performance limits.

[每小时检测 / Hourly checks](https://github.com/Arcueid77/kimi-code-xtools/actions/workflows/compatibility.yml) · [构建记录 / Build records](../scripts/desktop-builds.json)
