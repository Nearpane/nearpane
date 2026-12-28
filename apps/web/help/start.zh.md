---
title: 快速开始
description: Tabdoor 是什么，你的机器需要什么条件，怎么把它的桌面放进浏览器标签页。
---

## Tabdoor 是什么 {#what}

Tabdoor 让你在浏览器标签页里使用自己服务器或电脑的桌面。你在那台机器上装一个小小的 agent，它只向外连接，所以不用开端口，不用 VPN，也不用做端口转发。

画面通过 WebRTC 传输，只要网络允许，就在你的浏览器和那台机器之间直接传。键盘、鼠标、剪贴板和文件也走同一条路，全程端到端加密。

## 添加第一台桌面 {#first-desktop}

1. [注册账号](/signup)，填邮箱和至少 10 个字符的密码。
2. 在控制台点**添加桌面**，选 Linux 或 Windows。如果是没有桌面环境的服务器，打开下面的开关，会一并装好。
3. 复制命令，在那台机器上运行。它会下载 agent、校验并安装。命令里的令牌只能用一次，一小时内有效。
4. 机器加入后，对话框里会提示。在它的卡片上点**连接**。

各系统的详细说明：[Linux](/zh/help/install/#install-linux)、[Windows](/zh/help/install/#install-windows)。

## 需要什么条件 {#requirements}

| | 支持情况 |
|---|---|
| 浏览器 | 较新的 Chrome、Edge、Firefox 或 Safari，电脑、平板、手机都可以 |
| Linux 机器 | x86_64，Debian 12+ 或 Ubuntu 24.04+，使用 X11 桌面。没有桌面也行，安装程序可以装一个。暂不支持 Wayland |
| Windows 机器 | x86_64，Windows 10 1703+ 或 Windows Server 2019+，共享主显示器 |
| macOS 机器 | 控制台里暂未提供 |
| 网络 | 能访问 {{host}} 的 443 端口。想要直连，机器最好有公网 IP 或 IPv6 地址 |
