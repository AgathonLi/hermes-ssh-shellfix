# hermes-ssh-shellfix

[**EN**](README.md) | **简**

[![License: MIT](https://img.shields.io/badge/License-MIT-A855F7.svg?style=flat-square)](LICENSE)
[![Tests](https://github.com/AgathonLi/hermes-ssh-shellfix/actions/workflows/tests.yml/badge.svg)](https://github.com/AgathonLi/hermes-ssh-shellfix/actions/workflows/tests.yml)
[![Hermes Desktop](https://img.shields.io/badge/Hermes%20Desktop-1.0.8-222222.svg?style=flat-square)](#兼容性)

一个用于 Hermes Desktop 1.0.8 的轻量 companion 桌面插件。它恢复社区
`hermes-ssh` 原版插件的 **Test connection / Connect** 流程，但不修改会被自动
更新的插件文件，也不需要进行 fork。

## 这是什么？

`hermes-ssh-shellfix` 是一个单文件、零依赖的 Hermes Desktop 插件。它与社区
`hermes-ssh` 插件并行工作，补齐目前在 Hermes Desktop 1.0.8 上会让 SSH 设置流
程失败的两个缺口：

- canonical 网关要求 `shell.exec` 携带存活的本地 `session_id`，而 `hermes-ssh`
  仍只发送 `{ command }`，因此返回 `invalid_params`；
- 在打包版 Windows 中，网关 shell 的 PATH 会让 `ssh` 命中 `WindowsApps` 里的
  打包副本，而 `cmd.exe` 无法执行它（`Access denied` / `拒绝访问。`）。

两项修复都在运行时通过共享插件 SDK 生效。上游插件的文件从不会被编辑，插件的自动
更新也可以继续正常工作。

## 与上游的关系及授权

- 这是一个**独立、非官方的 companion 项目**。它不是
  [`Adolanium/hermes-ssh`](https://github.com/Adolanium/hermes-ssh) 的 fork，与
  `hermes-ssh` 维护者或 Nous Research（Hermes Agent / Hermes Desktop）也没有
  隶属或背书关系。
- 它不修改、不替换、不 vendor，也不重新分发上游 `hermes-ssh`。它以独立桌面插件
  （`hermes-ssh-shellfix`）的形式加载，只在自身加载期间包装共享 SDK 的
  `host.requestProfile`。上游包仍由 Hermes 正常的插件更新器管理。
- 截止编写时，上游 `Adolanium/hermes-ssh` **没有 `LICENSE` 文件，也没有声明任何
  许可证**（因此它不是 MIT）。该项目的版权归其作者所有。本仓库没有复制上游源码
  或资源，只引用了名称、链接和观察到的 API 行为。
- **本仓库**的代码采用 [MIT License](LICENSE)，Copyright (c) 2026 Agathon。产品
  名称和商标归各自所有者所有。

## 为什么需要它

### 1. Hermes Desktop 1.0.8 之后的 `invalid_params`

Hermes Desktop 1.0.8 将 `shell.exec` 迁移到 canonical 网关契约，请求必须指定一
个存活的本地交互会话（`params.session_id`）。已安装的社区 `hermes-ssh` 插件
（`0.3.3.post3`，Hermes catalog pin
[`5d3c647`](https://github.com/Adolanium/hermes-ssh/commit/5d3c64781bca1090a8051ce31927c512c4265d2d)）
仍然发送：

```json
{ "command": "echo %OS%" }
```

因此网关在真正尝试 SSH 之前就以 `invalid_params` 拒绝请求。这个问题与 `hermes-ssh`
上游已经合入的远程网关路由修复
（[`8bd12955`](https://github.com/Adolanium/hermes-ssh/commit/8bd12955c35ed3109c3e08c90dde8076c376dc1d)）
相互独立；上游 `main` 同样没有发送 `session_id`。

### 2. Windows PATH 让 `ssh` 命中了不可执行的打包副本

在打包版 Windows 中，网关 shell 的 PATH 开头是 Hermes 位于 `WindowsApps` 下的
工具目录。`where ssh` 会找到其中的 Git `ssh.exe`，但 `cmd.exe` 执行它时会返回
`Access denied`（显示为 `拒绝访问。`，且常因网关按 UTF-8 解码输出而显示为乱码）。
只要让系统自带的 OpenSSH 客户端在 PATH 中胜出，命令就可以正常工作。

## 工作原理

```text
hermes-ssh (unchanged)
    │  sdk.host.requestProfile("shell.exec", { command })
    ▼
hermes-ssh-shellfix
    │  session_id (+ OpenSSH PATH prefix for Windows ssh* commands)
    ▼
canonical Hermes gateway shell.exec  →  ssh
```

该 shim 包装共享的 `sdk.host.requestProfile`，只对满足以下条件的 `shell.exec`
调用生效：路由是有效的 profile route，且参数中没有 `session_id`：

1. 在同一个 profile route 上调用 `session.list`，参数为
   `{ "scope": "live", "limit": 50 }`；
2. 从存活会话中选择 `source` 属于本地交互类型（`local`、`gui`、`desktop`、
   `tui`、`cli`）的会话，优先 active/focused 会话（仅当它在列表中），其余按
   `started_at` 从新到旧排序；
3. 逐个尝试 `{ ...params, session_id }`，对会话相关的拒绝
   （`unsupported_terminal_backend`、`cwd_unavailable`、`permission_denied`、
   `session_not_found`/`not_found`）换下一个候选；
4. 如果全部失败，抛出可操作的错误，提示用户打开本地对话并刷新/重开。

对于本地 Windows 路由，首个 token 是 `ssh*` 工具的命令会在执行前加上：

```cmd
set "PATH=%SystemRoot%\System32\OpenSSH;%PATH%" & <原始命令>
```

其他调用（其他方法、已携带 `session_id` 的调用、非 route 调用）一律原样透传。
网关的授权和危险命令检查仍会照常执行；本 shim 不会绕过它们。

## 兼容性

| 组件 | 实测 / 预期 |
|------|-------------|
| Hermes Desktop | 1.0.8，打包版 Windows（已真机验证） |
| `hermes-ssh` | 0.3.3.post3，catalog pin `5d3c64781bca1090a8051ce31927c512c4265d2d` |
| Windows | Windows 10/11，存在 `%SystemRoot%\System32\OpenSSH\ssh.exe` |
| 单元测试 | Node.js 20+（CI 矩阵：Node 20 与 24） |
| CI 平台 | Ubuntu 与 Windows |

不面向更旧的 Hermes Desktop。上游插件是外部依赖，可能独立变化；请有意识地固定或
更新版本。

## 安装

把 `plugin.js`（单文件；无需 `plugin.yaml` 或包标记）复制到 Hermes 应用级桌面插件
根目录下新建的文件夹：

```text
<hermes home>/desktop-plugins/hermes-ssh-shellfix/plugin.js
```

在 Windows 上通常为：

```text
C:\Users\<you>\AppData\Local\hermes\desktop-plugins\hermes-ssh-shellfix\plugin.js
```

例如（Git Bash）：

```bash
mkdir -p "$HOME/AppData/Local/hermes/desktop-plugins/hermes-ssh-shellfix"
cp plugin.js "$HOME/AppData/Local/hermes/desktop-plugins/hermes-ssh-shellfix/plugin.js"
```

Desktop watcher 会在几秒内加载它；插件管理器会将其显示为名为 **SSH Shell Fix**
（id `hermes-ssh-shellfix`）的 `disk` 插件。它独立于 `hermes-ssh` catalog 包，因此
该包的自动更新既不会覆盖也不会移除它。

## 禁用与移除

- **禁用：** 在插件管理器中卸载/禁用 **SSH Shell Fix**。它的 disposer 会恢复原始
  的 `requestProfile`。
- **移除：** 删除 `desktop-plugins/hermes-ssh-shellfix` 目录。重载后，`hermes-ssh`
  的 Test/Connect 会回到之前的失败状态，直到上游修复发布。

## 验证

运行 mock/单元测试（Node.js 20+，无第三方依赖）：

```sh
node --test
```

16 个测试加载真实的 `plugin.js`，只把 SDK import 替换为 mock host。覆盖参数透传、
会话白名单、重试行为、错误文案、幂等安装/清理，以及 Windows OpenSSH PATH 前缀
规则。CI 在 Ubuntu 和 Windows 上使用 Node 20 与 24 运行该测试套件。

这些测试只证明 shim 逻辑；**不能**证明真实 Hermes Desktop 或网关的集成兼容性。

在 Hermes Desktop 上手动验证：

1. 重载 Hermes Desktop，确认 **SSH Shell Fix** 插件项已加载。
2. 打开 **连接 → SSH**，编辑一台已保存机器，点击 **Save & test connection**
   （如提示首次信任主机，请允许）。
3. 确认面板进入 **Ready when you are / Connected to …**（`System: Bash available`、
   `Folder: /root` 或配置的路径），而不再是 `invalid_params` 或乱码。
4. 可选：禁用该插件并重载，确认之前的失败重新出现——这能证明确实是 companion 在
   起作用。

## 限制与故障排查

- **仍然出现 `invalid_params`：** 确认 companion 项已加载并启用（`desktop-plugins`
  下的 disk 插件），然后重载 Hermes Desktop。
- **提示 “no live local interactive session was found”：** 先在目标 profile 下
  打开一个本地对话。原版 `hermes-ssh` 插件会在页面生命周期内缓存失败的
  `platformPromise`，因此要用 SSH 页面的刷新按钮或重开 Hermes 后再重试。
- **Windows 出现 `拒绝访问。` / Access denied：** Windows PATH 前缀只在系统
  OpenSSH 位于 `%SystemRoot%\System32\OpenSSH` 时生效。如果缺失，请安装/启用
  Windows OpenSSH。该前缀只作用于本地 Windows 路由的 `ssh*` 命令。
- **非本地会话被拒绝：** 网关会拒绝冻结的 terminal backend 不是本地的会话
  （`docker`、`ssh` 等）；shim 会继续尝试下一个候选。
- **不会创建隐藏会话：** 没有可用本地对话时，shim 会抛出可操作的错误，而不是自动
  新建会话。
- **SDK 假设：** 插件依赖共享 SDK host 对象以及可写的 `host.requestProfile`。如果
  未来 Hermes Desktop 改变了这一点，插件会显示可见的安装错误并 fail-open（保持
  host 原样），而不是破坏它。

## 开发

```sh
node --test
```

无第三方依赖。测试 harness 读取 `plugin.js`，只把其 `@hermes/plugin-sdk` import
替换为 mock `host`；不需要真实网关。CI（`.github/workflows/tests.yml`）在 Ubuntu
和 Windows 上使用 Node 20 与 24 运行该测试套件。

```text
plugin.js                    companion 桌面插件（单文件，无依赖）
test/shim.test.mjs           node:test mock 回归测试
.github/workflows/tests.yml  CI 测试工作流
README.md                    英文 README
README.zh-CN.md              中文 README
LICENSE                      MIT 许可证
.gitignore
```

## 上游修复

持久的修复应落在上游
[`Adolanium/hermes-ssh`](https://github.com/Adolanium/hermes-ssh)（处理
`session_id` 解析与 Windows `ssh` 调用）和/或 Hermes 网关的 PATH 构造。当修复后
的 catalog 版本通过正常插件自动更新到达机器后，即可移除这个 companion。除非仓库
历史中有链接，否则这里不声称已经向上游提交了 PR。

## 致谢

- [`hermes-ssh`](https://github.com/Adolanium/hermes-ssh)，作者 Adolanium——本
  companion 所支持的社区 SSH 插件。
- [Hermes Agent / Hermes Desktop](https://github.com/NousResearch/hermes-agent)，
  作者 Nous Research——本 companion 面向的平台与插件 SDK。

不构成任何背书或隶属关系。

## 许可证

[MIT](LICENSE) © 2026 Agathon。

本许可证仅覆盖本仓库。上游 `hermes-ssh` 在编写时没有 `LICENSE` 文件，其源码与
资源也不包含在本仓库中。
