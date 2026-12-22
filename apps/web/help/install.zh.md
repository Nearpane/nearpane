---
title: 安装 agent
description: 在 Linux、Windows 和内网环境里安装，以及更新、检查和卸载。
---

## Linux {#install-linux}

在那台机器的终端里运行**添加桌面**给出的命令。它会下载一个自带全部依赖的文件，然后安装：

```
sudo ./rdesk-agent install --signal {{signal}} --token <token>
```

- 加上 `--desktop` 会同时安装一个无头桌面（Xorg 和 XFCE），适合没有显示器的服务器。想共享正在运行的 X11 会话，就不要加。
- agent 以服务形式运行，属于执行 `sudo` 的那个用户，随机器启动。要给别的用户装，用 `--user 用户名`。
- 已经装过了？换个新令牌再运行一次。设备 ID 不变，机器会加入你的工作区。

## Windows {#install-windows}

**以管理员身份**打开 PowerShell，运行**添加桌面**给出的命令。

- 它会安装一个随 Windows 启动的服务。
- 登录界面、锁屏、UAC 提示和切换用户都能远程操作。每次切换时浏览器会重连，需要一两秒。
- 日志在 `%ProgramData%\rdesk\agent.log`。

## 内网里的服务 {#private-network}

如果你的单位用自己的证书颁发机构运行 rdesk，每台机器和每个浏览器都要信任它。

- **机器：****添加桌面**给出的命令里已经带上了证书。
- **浏览器：**把管理员给你的证书加到系统的受信任根证书里，然后重启浏览器。

## 更新 {#updates}

agent 会自动更新：下载新版本，校验签名，等没有人连接时再切换，不会打断你。想自己决定何时更新，在桌面设置里关掉**自动安装更新**，之后可以在同一处手动更新。

## 检查安装 {#check}

机器一直不上线时，先运行这个。它会加载所有视频组件，并列出缺少的部分：

```
rdesk-agent check
```

在 Linux 上，下面的命令能看到服务是否在运行、为什么停了：

```
systemctl status 'rdesk-agent@*'
journalctl -u 'rdesk-agent@*'
```

## 重启 agent {#restart}

在控制台里：打开这台桌面的页面，进入**操作**，选**重启代理**。

在 Linux 上（把 `alice` 换成安装时的用户）：

```
sudo systemctl restart rdesk-agent@alice
```

在 Windows 上，用管理员 PowerShell：

```
Restart-Service rdesk-agent
```

## agent 命令 {#commands}

在 Linux 上，用安装 agent 的那个用户运行；`install` 和 `uninstall` 要加 `sudo`。在 Windows 上，用管理员 PowerShell。

| 命令 | 作用 |
|---|---|
| `rdesk-agent install` | 安装服务，生成设备 ID 和密钥，打印连接链接 |
| `rdesk-agent uninstall` | 卸载服务。设备 ID 和密钥会保留，重装后链接不变 |
| `rdesk-agent link` | 打印连接链接 |
| `rdesk-agent reset-key` | 换一个新密钥，旧链接全部失效（之后需重启） |
| `rdesk-agent enroll <token>` | 把这台桌面加入账号（之后需重启） |
| `rdesk-agent access account` 或 `link-only` | 设置[谁可以连接](/zh/help/security/#access)（之后需重启） |
| `rdesk-agent trust-ca <file>` | 信任内网服务的证书（之后需重启） |
| `rdesk-agent check` | 检查所有视频组件能否加载 |
