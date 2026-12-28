---
title: 安装 agent
description: 在 Linux、Windows 和内网环境里安装，以及更新、检查和卸载。
---

## Linux {#install-linux}

在那台机器的终端里运行**添加桌面**给出的命令。它会下载一个自带全部依赖的文件，然后安装：

```
sudo ./tabdoor-agent install --signal {{signal}} --token <token>
```

- 加上 `--desktop` 会同时安装一个无头桌面（Xorg 和 XFCE），适合没有显示器的服务器。想共享正在运行的 X11 会话，就不要加。
- agent 以服务形式运行，属于执行 `sudo` 的那个用户，随机器启动。要给别的用户装，用 `--user 用户名`。
- 已经装过了？换个新令牌再运行一次。设备 ID 不变，机器会加入你的工作区。

## Windows {#install-windows}

**以管理员身份**打开 PowerShell，运行**添加桌面**给出的命令。

- 它会安装一个随 Windows 启动的服务。
- 登录界面、锁屏、UAC 提示和切换用户都能远程操作。每次切换时浏览器会重连，需要一两秒。
- 日志在 `%ProgramData%\tabdoor\agent.log`。

## 内网里的服务 {#private-network}

如果你的单位用自己的证书颁发机构运行 Tabdoor，每台机器和每个浏览器都要信任它。

- **机器：****添加桌面**给出的命令里已经带上了证书。
- **浏览器：**把管理员给你的证书加到系统的受信任根证书里，然后重启浏览器。

## 更新 {#updates}

agent 会自动更新：下载新版本，校验签名，等没有人连接时再切换，不会打断你。想自己决定何时更新，在桌面设置里关掉**自动安装更新**，之后可以在同一处手动更新。

## 检查安装 {#check}

第一行会告诉你 agent 是否在线，不在线时会说明原因。下面还有谁连着、属于哪个账号，以及重启、查看日志和卸载的命令。在 Linux 上：

```
tabdoor-agent status
```

在 Windows 上，用 PowerShell：

```
& "$env:ProgramFiles\tabdoor\tabdoor-agent.exe" status
```

- 在 Linux 上，用安装 agent 的那个用户运行，或者加 `sudo`。
- 如果 agent 没在运行，先看它提示的日志，再运行 `tabdoor-agent check`。它会加载所有视频组件，并列出缺少的部分。
- 如果提示没有这个命令，说明 agent 版本较旧。重新运行一次安装命令即可，桌面不会变。
- 那台机器上的命令叫 `rdesk-agent`？这是服务改名为 Tabdoor 之前的旧名字，用法相同，也会照常自动更新。想换成新名字，再运行一次安装命令即可，桌面、链接和设置都会保留。

## 重启 agent {#restart}

在控制台里：打开这台桌面的页面，进入**操作**，选**重启代理**。

在 Linux 上（把 `alice` 换成安装时的用户）：

```
sudo systemctl restart tabdoor-agent@alice
```

在 Windows 上，用管理员 PowerShell：

```
Restart-Service tabdoor-agent
```

## 卸载 {#uninstall}

在 Linux 上：

```
sudo tabdoor-agent uninstall
```

在 Windows 上，用管理员 PowerShell：

```
& "$env:ProgramFiles\tabdoor\tabdoor-agent.exe" uninstall
```

- 会移除服务、程序、托盘图标和已下载的更新。
- 设备 ID 和密钥会保留，重装后还是同一台桌面，链接也不变。加上 `--purge` 会把它们一起删除，旧链接从此失效。
- 桌面会以离线状态留在控制台里，直到你在那里移除它。
- 在 Linux 上，`--desktop` 安装的桌面软件包会保留。

## agent 命令 {#commands}

在 Linux 上，用安装 agent 的那个用户运行；`install` 和 `uninstall` 要加 `sudo`。在 Windows 上，用管理员 PowerShell，并使用程序的完整路径：`& "$env:ProgramFiles\tabdoor\tabdoor-agent.exe"`。

| 命令 | 作用 |
|---|---|
| `tabdoor-agent install` | 安装服务，生成设备 ID 和密钥，打印连接链接 |
| `tabdoor-agent status` | 显示 agent 是否在线、不在线的原因，以及谁连着。脚本可以加 `--json` |
| `tabdoor-agent uninstall` | 卸载 agent。设备 ID 和密钥会保留，加 `--purge` 会一起删除 |
| `tabdoor-agent link` | 打印连接链接 |
| `tabdoor-agent reset-key` | 换一个新密钥，旧链接全部失效（之后需重启） |
| `tabdoor-agent enroll <token>` | 把这台桌面加入账号（之后需重启） |
| `tabdoor-agent access account` 或 `link-only` | 设置[谁可以连接](/zh/help/security/#access)（之后需重启） |
| `tabdoor-agent trust-ca <file>` | 信任内网服务的证书（之后需重启） |
| `tabdoor-agent check` | 检查所有视频组件能否加载 |
