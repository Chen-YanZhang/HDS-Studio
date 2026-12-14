# HDS Studio

面向 **OWON（利利普）HDS200 系列手持示波表** 的开源 PC 端上位机软件（当前版本 `v0.9.14`，查看 [更新日志](CHANGELOG.md)）。

> **最近更新（`v0.9.14`）**：新增 Windows 无黑框 USB 启动器 `HDS-Studio.exe`（含 USB 失败重试/离线回退引导弹窗）、右侧通道/触发设置栏拖动调宽与展开收起、修复自动缩放跳变与 HDS242 偏移截断漂移，并优化 SCPI 按需清缓冲、FFT 精度、DMM 视图降频节能及录制微批读写与预取回放性能。

项目采用 **Python 协议与本地服务后端**（`pyusb` USB Bulk / LAN TCP SCPI + `aiohttp` HTTP/WebSocket + SQLite WAL 后台录制）与 **Web Canvas 前端** 架构，可在独立桌面应用窗口（Edge / Chrome `--app` 模式）或常规浏览器标签页中运行，提供实时波形显示、测量分析、数字万用表监控、后台帧录制与离线回放以及交互式 SCPI 调试功能。

![HDS Studio 示波器界面](docs/screenshot-scope.png)
*SCOPE 示波器工作区界面预览（模拟器模式示例）*

---

## 机型兼容性说明

- **已实测可用型号**：**OWON HDS242** 已在真机上测试可用。
- **其他型号说明**：目前**尚未在其他型号上进行过测试**。由于 OWON HDS200 系列（如 `HDS272`、`HDS2102` 及带 `-S` 后缀机型的示波器与万用表部分）共享同一套 SCPI 协议与 USB Bulk / LAN 通信机制，**理论上同系列其他型号也可以使用**。
- **新机型与固件适配**：
  - 首次连接其他型号或固件版本时，可运行 `python -m hdsstudio --probe probe.json` 进行只读协议探测。
  - 后端内置自动探测与 `Quirks` 参数（`--sample-format`、`--offset-unit`、`--time-axis`、`--slope-keyword`），可在不修改代码路径的前提下适配固件差异。
  - 注：`-S` 后缀机型的内置信号发生器（AWG）控制面板暂未实现。

---

## 功能特性

### 1. SCOPE（示波器工作区）
- **实时波形推送与显示定制**：
  - 通过 WebSocket 二进制波形帧实时推送数据（`u32 metaLen | meta JSON | float32 samples`），支持矢量连线 / 散点显示及多档余辉（`Off` / `1s` / `2s` / `5s` / `∞`）。
  - 支持白天 / 夜晚（黑白灰）主题切换、稳定界面自适应与手动缩放（`A−` / `自动` / `A+`）、中英双语切换（`中/EN`）与内置使用指南（`F1`）。
  - **灵活的工作区调节**：底部测量分析区支持拖拽调高与收起/展开；右侧通道与触发设置栏支持拖拽调宽（窄栏自动单列重排、双击复位）与 `收起 / 展开` 切换（在冻结画面及回放状态下同样可自由折叠）。
- **带独立回读确认的仪器控制**：
  - 基于集中式机型能力档案（[`hdsstudio/profiles.py`](hdsstudio/profiles.py)）下发参数与提示已验证范围；支持调节时基（`Time/div`）、水平位移、通道开/关、垂直档位（`V/div`）、垂直偏置（含 HDS242 截断精度补偿）、输入耦合（`DC` / `AC` / `GND`）、探头倍率（`1X` / `10X` / `100X` / `1000X`）、存储深度（`4K` / `8K`）、采集模式（`Sample` / `Peak`）及边沿触发（原子化触发通道切换、上升/下降沿、触发电平拖拽与 50% 定位、触发耦合、`Auto` / `Normal`）。
  - 所有控制命令经独立 `HEAD?` 回读校验并等待波形稳定后同步界面；高频参数调节具备最新值合并队列，避免指令堆积。
- **原生 AUTO**：下发 `:AUTOset ON` 后观测元数据稳定再原子同步波形与档位。
- **PC 本地画面冻结（`Space`）与 PC 端波形反相**：
  - 画面冻结仅锁定 PC 当前显示帧供读数、光标测量与导出，不停止仪器采集，也不中断后台录制。
  - PC 端反相在保留原始采样数组的同时翻转波形显示与测量，并在导出 CSV 中同时保留处理值与原始电压列。
- **可调高度的分析面板（Dock）**：
  - `MEASURE`：12 项自动测量（`Vpp`、`Vmax`、`Vmin`、`Vavg`、`Vrms`、`Freq`、`Period`、`Duty+`、`Rise`、`Fall`、`+Width`、`-Width`）、最近 100 帧统计（`min` / `max` / `avg`）及测量质量提示。
  - `CURSORS`：最多 4 组 `X`、`Y`、`X+Y` 自由十字及 `X+Y Track`（吸附真实波形采样点）光标，支持同轴/成组联动与可拖拽浮动读数框。
  - `FFT`：去直流分量与直流均值标注，支持周期 Hann 窗、完整采样段零填充 Radix-2 FFT、真实 RMS `dBV` 标度及 3 点抛物线峰值估计。
  - `MATH`：`CH1+CH2`、`CH1-CH2`、`CH1×CH2` 实时运算通道。
  - `REF`：`R1`–`R4` 四路冻结参考波形，保留捕获时间轴并支持独立垂直刻度与偏移。
  - `LOGGER`：定时采集指定通道测量项或万用表读数并导出 CSV。
  - `DECODE`：支持阈值与迟滞逻辑电平预览（协议字节解码按当前数据源能力门控关闭）。
- **单帧导出**：支持导出带机型、采样配置与档位信息的 `JPG` 截屏，以及当前帧全采样 `CSV`。

### 2. DMM（数字万用表工作区）
- 支持直流电压（`DCV`）、交流电压（`ACV`）、直流电流（`DCA`）、交流电流（`ACA`）、电阻、通断、二极管、电容 8 种模式切换与回读确认；未启用后台示波器录制时自动将示波器轮询降至 1 Hz 保活，切回 `SCOPE` 即刻恢复全速采集。
- 提供当前会话 `MAX` / `MIN` / `AVG` 统计及最近 400 个样本趋势曲线（需先在仪器机身面板切换至 DMM 模式）。

### 3. RECORD & FILES（后台录制与本地文件库）
- **独立后台录制**：后端独立线程以微批事务（SQLite WAL）写入本地数据库，不受浏览器刷新或后台休眠影响。单条录制上限为 `10,000` 帧或 `32 MiB`，支持每帧或固定间隔（`0.5s`–`60s`）抽样保存。
- **离线回放与分析**：支持无硬件离线文件库模式（`--offline`）；提供 128 帧本地 LRU 预取缓存、时间轴定位、单帧步进与 `0.25×`–`20×` 墙钟对齐智能跳帧播放，并可随时切回 `SCOPE` 对历史帧执行光标、测量、FFT 与参考对比。
- **便携导出与安全导入**：支持独立 `.hdsrec` 文件分块流式导出与安全导入（导入上限 `48 MiB`，入库前严格校验元数据及采样合法性）。

### 4. SCPI 控制台与命令行工具（CLI）
- 内置 Web 端交互式 SCPI 终端与 `python -m hdsstudio` 命令行工具，支持设备枚举、协议探测、单帧抓图与采集吞吐查看。

---

## 使用说明与注意事项

- **本地冻结与设备状态**：界面中的画面冻结（Freeze）为 PC 本地视图冻结，不会停止仪器自身采集，也不影响后台录制。
- **模式与禁用控件**：整机 `SCOPE` / `DMM` 模式需在仪器物理按键切换；部分当前未启用项（如触发 `Single`、硬件 `Average`、DMM 远程量程/REL 切换及 `-S` 机型信号源）在界面中按能力门控禁用保留。
- **波形数据来源**：录制与分析基于仪器屏幕波形接口（`:DATa:WAVe:SCReen:*`）返回的数据帧，而非无死区连续原始 ADC 流；原厂 `.bin` 文件导入暂未实现。
- **本地安全边界**：Web 服务强制仅绑定本机回环地址（`127.0.0.1` / `localhost` / `::1`），并启用随机单会话 Token（`X-HDS-Token`）及同源请求校验，请勿将其暴露到公网或不可信网络。

---

## 快速开始

### 1. Windows USB 驱动准备
- 设备 USB 标识为 `VID 0x5345 / PID 0x1234`。
- **方式一（复用原厂 `libusb0` 驱动）**：若电脑已安装原厂 OWON 上位机驱动，项目已内置 [`hdsstudio/lib/libusb0.dll`](hdsstudio/lib/libusb0.dll)，可直接配合使用。
- **方式二（`WinUSB` 驱动）**：也可使用 Zadig 为设备安装 `WinUSB` 驱动，并将 `libusb-1.0.dll` 放入系统 `PATH` 或 `hdsstudio/lib/` 目录。
- **注意**：USB Bulk 接口为独占访问，连接真机前请先关闭原厂 `DS_Wave` 等占用 USB 的软件。

### 2. Windows 一键无黑框启动器（推荐 USB 用户使用）

- 配备便携运行时 `.runtime-python\` 或已完成 Python 环境安装后，直接双击项目根目录的 **`HDS-Studio.exe`** 即可连接 USB 示波器并打开独立应用窗口（无 CMD 控制台黑框，支持右键固定到任务栏）。
- 若示波器尚未连接或 USB 被原厂 `OWON DS_Wave` 占用，启动器会弹窗提示原因，支持直接选择 **重试 / 切换至离线文件库 / 取消**。
- 如需从源码自行重新编译启动器可执行文件，直接运行 [`launcher/build-launcher.cmd`](launcher/build-launcher.cmd)（调用系统自带 `.NET Framework 4` `csc.exe`）即可。

### 3. Python 环境运行（推荐 64 位 Python 3.11）

```powershell
# 1. 创建并激活虚拟环境，安装运行依赖
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-runtime.lock.txt

# 2. 启动后端服务（任选一种模式，默认访问 http://127.0.0.1:8642/）
.\.venv\Scripts\python.exe -m hdsstudio.server --sim --browser                   # 模拟器模式（无需硬件）
.\.venv\Scripts\python.exe -m hdsstudio.server --browser                         # USB 真机模式
.\.venv\Scripts\python.exe -m hdsstudio.server --lan 192.168.1.72:3000 --browser # LAN 网络模式
.\.venv\Scripts\python.exe -m hdsstudio.server --offline --browser               # 离线文件库回放模式
```

> 也可使用命令行无控制台入口 `pythonw -m hdsstudio.launcher`，或通过根目录的 `start-sim.cmd`、`start-usb.cmd`、`start-lan.cmd`、`start-offline.cmd` 带控制台日志启动。

### 4. 命令行工具（CLI）常用示例

```powershell
.\.venv\Scripts\python.exe -m hdsstudio --list                 # 枚举连接的 OWON USB 设备
.\.venv\Scripts\python.exe -m hdsstudio --idn                  # 读取 *IDN? 与自动探测信息
.\.venv\Scripts\python.exe -m hdsstudio --probe probe.json     # 首次连接新机型/固件时生成只读探测报告
.\.venv\Scripts\python.exe -m hdsstudio --capture frame.csv    # 抓取单帧波形并导出 CSV
.\.venv\Scripts\python.exe -m hdsstudio --stream 50            # 连续采集 50 帧查看帧率
```

---

## 目录结构

```text
HDS-Studio/
├── HDS-Studio.exe                  # Windows 无黑框 USB 一键启动器（支持固定到任务栏）
├── CHANGELOG.md                    # 版本更新日志
├── hdsstudio/                      # 核心应用源码包
│   ├── __init__.py                 # 版本信息与包入口
│   ├── __main__.py                 # CLI 入口（含 --probe 探测工具）
│   ├── launcher.py                 # 无黑框 GUI 启动管理（单实例、故障引导、日志脱敏）
│   ├── profiles.py                 # 机型与固件能力档案及协议 Quirks 集中配置
│   ├── transport.py                # USB Bulk (pyusb) / LAN TCP / 模拟环回传输层
│   ├── scpi.py                     # SCPI 命令封包、按需清缓冲与二进制块解析
│   ├── protocol.py                 # HEAD JSON 解析、采样解码、单位换算与 Quirks
│   ├── device.py                   # HDS200 仪器驱动、DMM 快照与按需唤醒 Acquirer
│   ├── control.py                  # 带独立 HEAD? 回读校验与稳定等待的设置器
│   ├── native_auto.py              # 原生 :AUTOset ON 稳定判定流程
│   ├── autofit.py                  # 模拟器参考自动布局模块
│   ├── hardware_autofit.py         # 历史单次计划自动布局参考模块
│   ├── recordings.py               # SQLite WAL 微批录制库与流式 .hdsrec 编解码
│   ├── library_api.py              # 回环鉴权的文件库、分批预取与流式导出 API
│   ├── server.py                   # aiohttp HTTP + WebSocket 服务端与窗口启动
│   ├── window_launch.py            # Windows 独立应用窗口启动与关闭检测
│   ├── sim.py                      # 进程内 HDS242 协议模拟器
│   ├── lib/                        # libusb0.dll 与对应许可文件
│   └── web/                        # Web Canvas 前端资源与应用图标（icon.ico）
├── launcher/                       # Windows 原生启动器源码、图标生成与编译脚本
│   ├── HDS-Studio.cs               # WinExe 启动器源码
│   ├── make_icon.py                # 多分辨率示波器图标生成脚本
│   └── build-launcher.cmd          # 调用 .NET Framework csc.exe 构建启动器
├── docs/                           # 界面预览图
├── start-usb.cmd                   # USB 模式终端启动脚本
├── start-sim.cmd                   # 模拟器模式终端启动脚本
├── start-offline.cmd               # 离线文件库模式终端启动脚本
├── start-lan.cmd                   # LAN 模式终端启动脚本
├── requirements.txt                # 基础依赖声明
└── requirements-runtime.lock.txt   # 锁定运行时依赖版本
```

---

## 许可证

本项目代码遵循 [MIT License](LICENSE) 开源许可。

随附的 `hdsstudio/lib/libusb0.dll` 遵循 [`hdsstudio/lib/libusb0-LICENSE.txt`](hdsstudio/lib/libusb0-LICENSE.txt) 中的开源许可条款。
