---
title: 排查问题
description: 各种提示是什么意思，桌面离线、卡顿或没反应时该怎么办。
---

## 连接页面上的提示 {#messages}

连接页面目前是英文的，下面按原文列出。

| 提示 | 怎么办 |
|---|---|
| Agent is offline（离线） | 机器没有连上。确认它开着机、有网络，然后[检查安装](/zh/help/install/#check) |
| Key mismatch、Wrong key（密钥不对） | 链接是旧的。用 `rdesk-agent link` 获取当前的链接 |
| Too many failed attempts（失败次数过多） | 错误的密钥用了 5 次。等 5 分钟，再用当前的链接 |
| No access（没有权限） | 这台桌面不在你的工作区里，或者它[只接受连接链接](/zh/help/security/#access) |
| Too many people are watching（人太多） | 已经有 5 个浏览器连着了，等有人离开再试 |
| Opened somewhere else（在别处打开） | 旧版 agent 一次只能给一个浏览器看。点 **Reconnect here** 拿回来，并更新 agent |
| Signed out（已注销） | 有人注销了远程桌面。点 **Start a new session** 开一个新的会话 |
| The remote desktop didn't start（桌面没有启动） | 那台机器上的桌面一启动就退出了，请查看 [agent 的日志](/zh/help/install/#check) |
| Invalid link（链接无效） | 链接没复制完整。请复制全部内容，包括 `#` 后面的部分 |
| HTTPS required（需要 HTTPS） | 页面是用 `http://` 打开的，请改用 `https://` 地址 |
| Reconnecting…（正在重连） | 连接断了，会自动重试。如果一直连不上，见[在线却连不上](#no-connection) |

## 桌面一直不上线 {#never-online}

- 在机器上运行 `rdesk-agent status`，它会告诉你 agent 是否在运行、为什么连不上。详见[检查安装](/zh/help/install/#check)。
- 机器必须能访问 {{host}} 的 443 端口。拦截 WebSocket 的代理会让它连不上。
- **添加桌面**里的令牌只能用一次，一小时后过期。需要时重新生成一个。
- Linux 上出现 `GLIBC` 错误，说明系统太旧，需要 Debian 12+ 或 Ubuntu 24.04+。

## 在线却连不上 {#no-connection}

这说明你的浏览器和机器之间的网络不允许直连。严格的公司防火墙和某些 VPN 会这样。

- 关掉 VPN 试试，或者换个网络，比如手机热点。
- 条件允许的话，给机器一个公网 IP 或 IPv6 地址，并放行它*向外*的 UDP。
- 还不行，就需要[走中继](/zh/help/connect/#route)。

## 画面卡顿或模糊 {#slow}

点工具栏上的彩色圆点，看看连接质量。

- **延迟高或丢包多，**说明瓶颈在网络。画面会变柔和来跟上，静止的文字很快又会变清晰。
- **换小一点的屏幕，**在同一个菜单里选 75% 或 50%。也可以选择带宽不够时更看重什么：画面更清晰，还是延迟更低。
- **关掉 VPN。**有些 VPN，比如 Cloudflare WARP，会干扰这类流量。
- **换条路线。**如果有中继可用，选 *Through the relay*。

## 屏幕不跟着窗口变 {#resize-fails}

- 确认桌面设置里的**允许浏览器调整远程屏幕分辨率**是打开的。
- 多人同时观看时，只有调整大小按钮能改变尺寸。
- 在 Linux 上，X 服务器要支持调整分辨率。`--desktop` 安装的桌面支持，Xvfb 不支持。
- 在 Windows 上，想要精确的尺寸，请在设置里打开虚拟显示器。

## 快捷键没反应 {#shortcut-missing}

它被你的浏览器自己用掉了。在 Chrome 或 Edge 里进入全屏再试。Ctrl+Alt+Del 请用工具栏上的按钮。

如果所有按键都没反应，可能是别人正在控制。等对方停下来后点一下，或者[接过控制权](/zh/help/connect/#several-viewers)。
