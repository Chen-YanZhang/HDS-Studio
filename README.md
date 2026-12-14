# HDS Studio

面向 **OWON（利利普）HDS200 系列手持示波表** 的开源 PC 端上位机软件（版本 `v0.9.13`）。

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
  - 支持白天 / 夜晚（黑白灰）主题切换、界面自适应与手动缩放（`A−` / `自动` / `A+`）、单/双列控制栏布局切换、中英双语切换（`中/EN`）与内置使用指南（`F1`）。
- **带独立回读确认的仪器控制**：
  - 支持调节时基（`Time/div`）、水平位移、通道开/关、垂直档位（`V/div`）、垂直偏置、输入耦合（`DC` / `AC` / `GND`）、探头倍率（`1X` / `10X` / `100X` / `1000X`）、存储深度（`4K` / `8K`）、采集模式（`Sample` / `Peak`）及边沿触发（触发源、上升/下降沿、触发电平拖拽与 50% 定位、触发耦合、`Auto` / `Normal`）。
  - 所有控制命令经独立 `HEAD?` 回读校验并等待波形稳定后同步界面；高频参数调节具备最新值合并队列，避免指令堆积。
- **原生 AUTO**：下发 `:AUTOset ON` 后观测元数据稳定再原子同步波形与档位。
- **PC 本地画面冻结（`Space`）与 PC 端波形反相**：
  - 画面冻结仅锁定 PC 当前显示帧供读数、光标测量与导出，不停止仪器采集，也不中断后台录制。
  - PC 端反相在保留原始采样数组的同时翻转波形显示与测量，并在导出 CSV 中同时保留处理值与原始电压列。
- **可调高度的分析面板（Dock）**：
  - `MEASURE`：12 项自动测量（`Vpp`、`Vmax`、`Vmin`、`Vavg`、`Vrms`、`Freq`、`Period`、`Duty+`、`Rise`、`Fall`、`+Width`、`-Width`）、最近 100 帧统计（`min` / `max` / `avg`）及测量质量提示。
  - `CURSORS`：最多 4 组 `X`、`Y`、`X+Y` 自由十字及 `X+Y Track`（吸附真实波形采样点）光标，支持同轴/成组联动与可拖拽浮动读数框。
  - `FFT`：Hanning 窗实时频谱与峰值频率/幅度标注。
  - `MATH`：`CH1+CH2`、`CH1-CH2`、`CH1×CH2` 实时运算通道。
  - `REF`：`R1`–`R4` 四路冻结参考波形，保留捕获时间轴并支持独立垂直刻度与偏移。
  - `LOGGER`：定时采集指定通道测量项或万用表读数并导出 CSV。
  - `DECODE`：支持阈值与迟滞逻辑电平预览（协议字节解码按当前数据源能力门控关闭）。
- **单帧导出**：支持导出带机型与档位信息的 `JPG` 截屏、`PNG` 波形图及当前帧全采样 `CSV`。

### 2. DMM（数字万用表工作区）
- 支持直流电压（`DCV`）、交流电压（`ACV`）、直流电流（`DCA`）、交流电流（`ACA`）、电阻、通断、二极管、电容 8 种模式切换与回读确认。
- 提供当前会话 `MAX` / `MIN` / `AVG` 统计及最近 400 个样本趋势曲线（需先在仪器机身面板切换至 DMM 模式）。

### 3. RECORD & FILES（后台录制与本地文件库）
- **独立后台录制**：后端独立线程通过有界队列写入本地 SQLite（WAL）数据库，不受浏览器刷新或后台休眠影响。单条录制上限为 `10,000` 帧或 `32 MiB`，支持每帧或固定间隔（`0.5s`–`60s`）抽样保存。
- **离线回放与分析**：支持无硬件离线文件库模式（`--offline`）；提供时间轴定位、单帧步进、`0.25×`–`20×` 倍速播放，并可随时切回 `SCOPE` 对历史帧执行光标、测量、FFT 与参考对比。
- **便携导出与安全导入**：支持独立 `.hdsrec` 文件导出与导入（导入上限 `48 MiB`，入库前严格校验元数据及采样合法性）。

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

### 2. Python 环境运行（推荐 64 位 Python 3.11）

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

> 若在项目根目录配置了内嵌便携运行时 `.runtime-python\`，也可直接双击根目录的 `start-sim.cmd`、`start-usb.cmd`、`start-lan.cmd` 或 `start-offline.cmd` 启动。

### 3. 命令行工具（CLI）常用示例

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
├── hdsstudio/                      # 核心应用源码包
│   ├── __init__.py                 # 版本信息与包入口
│   ├── __main__.py                 # CLI 入口（含 --probe 探测工具）
│   ├── transport.py                # USB Bulk (pyusb) / LAN TCP / 模拟环回传输层
│   ├── scpi.py                     # SCPI 命令封包、4 字节小端长度前缀二进制块解析
│   ├── protocol.py                 # HEAD JSON 解析、采样解码、单位换算与 Quirks
│   ├── device.py                   # HDS200 仪器驱动、DMM 快照与 Acquirer 采集线程
│   ├── control.py                  # 带独立 HEAD? 回读校验与稳定等待的设置器
│   ├── native_auto.py              # 原生 :AUTOset ON 稳定判定流程
│   ├── autofit.py                  # 模拟器参考自动布局模块
│   ├── hardware_autofit.py         # 历史单次计划自动布局参考模块
│   ├── recordings.py               # SQLite WAL 录制库、后台写入器与 .hdsrec 编解码
│   ├── library_api.py              # 回环鉴权的文件库与录制 HTTP API
│   ├── server.py                   # aiohttp HTTP + WebSocket 服务端与窗口启动
│   ├── window_launch.py            # Windows 独立应用窗口启动与关闭检测
│   ├── sim.py                      # 进程内 HDS242 协议模拟器
│   ├── lib/                        # libusb0.dll 与对应许可文件
│   └── web/                        # Web Canvas 前端资源（HTML/CSS/JS）
├── docs/                           # 界面预览图
├── start-usb.cmd                   # USB 模式启动脚本
├── start-sim.cmd                   # 模拟器模式启动脚本
├── start-offline.cmd               # 离线文件库模式启动脚本
├── start-lan.cmd                   # LAN 模式启动脚本
├── requirements.txt                # 基础依赖声明
└── requirements-runtime.lock.txt   # 锁定运行时依赖版本
```

---

## 许可证

本项目代码遵循 [MIT License](LICENSE) 开源许可。

随附的 `hdsstudio/lib/libusb0.dll` 遵循 [`hdsstudio/lib/libusb0-LICENSE.txt`](hdsstudio/lib/libusb0-LICENSE.txt) 中的开源许可条款。
