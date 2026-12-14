"""GUI-safe Windows/cross-platform launcher for HDS Studio (default: USB app mode)."""
from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import pathlib
import re
import sys
import urllib.request
from typing import Optional

from aiohttp import web

from . import __version__
from .scpi import ScpiError
from .server import make_app, open_device, open_ui
from .transport import TransportError

log = logging.getLogger(__name__)
_MAX_LOG_BYTES = 1024 * 1024
_SERIAL_RE = re.compile(r"(OWON,[^,\s\r\n]+,)[^,\s\r\n]+(,)", re.IGNORECASE)


def _redact(text: str) -> str:
    return _SERIAL_RE.sub(r"\1<REDACTED>\2", text)


class _RedactSerialFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        msg = record.getMessage()
        redacted = _redact(msg)
        if redacted != msg:
            record.msg = redacted
            record.args = ()
        return True


def _ensure_stdio() -> None:
    """Ensure stdout/stderr are writable when running under pythonw.exe without a console."""
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")


def _configure_logging(data_dir: Optional[pathlib.Path], verbose: bool = False) -> pathlib.Path:
    root_dir = pathlib.Path(data_dir) if data_dir else pathlib.Path(__file__).resolve().parents[1] / "data"
    root_dir.mkdir(parents=True, exist_ok=True)
    log_path = root_dir / "launcher.log"
    try:
        if log_path.exists() and log_path.stat().st_size > _MAX_LOG_BYTES:
            prev = log_path.with_suffix(".log.1")
            if prev.exists():
                prev.unlink()
            log_path.rename(prev)
    except OSError:
        pass

    handler = logging.FileHandler(log_path, encoding="utf-8")
    handler.addFilter(_RedactSerialFilter())
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)-7s %(name)s: %(message)s"))
    logging.basicConfig(level=logging.DEBUG if verbose else logging.INFO, handlers=[handler], force=True)
    logging.getLogger("aiohttp.access").setLevel(logging.WARNING)
    return log_path


def _base_url(host: str, port: int) -> str:
    h = f"[{host}]" if ":" in host else host
    return f"http://{h}:{port}/"


def _is_hds_running(host: str, port: int, timeout: float = 0.8) -> bool:
    url = _base_url(host, port) + "api/status"
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            if resp.status != 200:
                return False
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
            return isinstance(data, dict) and "recorder" in data and "clients" in data
    except Exception:
        return False


def _prompt_usb_error(detail: str) -> str:
    """Show native Retry / Offline Library / Cancel prompt on Windows USB errors."""
    if os.name != "nt":
        return "cancel"
    import ctypes

    text = (
        "无法通过 USB 连接示波器。\n\n"
        f"详情：{detail}\n\n"
        "请确认：\n"
        "1. 示波器已开机并通过 USB 线连接到电脑；\n"
        "2. 已关闭原厂 OWON DS_Wave 软件（USB 为独占占用）；\n"
        "3. 已正确安装 OWON / WinUSB 驱动。\n\n"
        "• 点击【是(Y)】：重新连接 USB 示波器\n"
        "• 点击【否(N)】：进入「离线文件库」查看历史录制\n"
        "• 点击【取消】：退出启动器"
    )
    # MB_YESNOCANCEL (0x3) | MB_ICONWARNING (0x30) | MB_TOPMOST (0x40000)
    res = ctypes.windll.user32.MessageBoxW(None, text, "HDS Studio - USB 连接失败", 0x40033)
    if res == 6:  # IDYES
        return "retry"
    if res == 7:  # IDNO
        return "offline"
    return "cancel"


def _show_error(message: str) -> None:
    if os.name != "nt":
        return
    import ctypes

    # MB_OK (0x0) | MB_ICONERROR (0x10) | MB_TOPMOST (0x40000)
    ctypes.windll.user32.MessageBoxW(None, message, "HDS Studio - 启动失败", 0x40010)


def _parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(prog="hdsstudio.launcher", description="HDS Studio GUI launcher")
    g = p.add_mutually_exclusive_group()
    g.add_argument("--usb", nargs="?", const="", metavar="SERIAL")
    g.add_argument("--sim", action="store_true")
    g.add_argument("--lan", metavar="HOST[:PORT]")
    g.add_argument("--offline", action="store_true")
    p.add_argument("--data-dir", type=pathlib.Path, default=None)
    p.add_argument("--sim-points", type=int, default=300)
    p.add_argument("--sim-latency", type=float, default=0.01)
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8642)
    p.add_argument("--tab", action="store_true")
    p.add_argument("--no-browser", action="store_true")
    p.add_argument("--no-dialog", action="store_true")
    p.add_argument("--trace", action="store_true")
    p.add_argument("-v", "--verbose", action="store_true")
    a = p.parse_args(argv)
    if a.host not in ("127.0.0.1", "localhost", "::1"):
        p.error("Only loopback binding is supported")
    if not a.sim and not a.lan and not a.offline and a.usb is None:
        a.usb = ""
    return a


def main(argv: Optional[list[str]] = None) -> int:
    _ensure_stdio()
    a = _parse_args(argv)
    _configure_logging(a.data_dir, verbose=a.verbose)

    url = _base_url(a.host, a.port)
    if _is_hds_running(a.host, a.port):
        log.info("HDS Studio already listening on %s; opening UI", url)
        if not a.no_browser:
            open_ui(url, "browser" if a.tab else "app")
        return 0

    usb_mode = not a.sim and not a.lan and not a.offline
    dev = None
    name = ""
    while True:
        try:
            dev, name = open_device(a)
            break
        except (TransportError, ScpiError) as exc:
            err_msg = _redact(str(exc))
            log.warning("connect failed (%s): %s", "usb" if usb_mode else "device", err_msg)
            if a.no_dialog:
                return 2
            if not usb_mode:
                _show_error(f"连接仪器失败：{err_msg}")
                return 2
            choice = _prompt_usb_error(err_msg)
            if choice == "retry":
                continue
            if choice == "offline":
                dev, name = None, "offline"
                break
            return 0

    model = dev.idn.model if dev and dev.idn else "Offline library"
    fw = dev.idn.firmware if dev and dev.idn else ""
    log.info("Starting HDS Studio %s (%s %s via %s) on %s", __version__, model, fw, name, url)

    app = make_app(dev, name, a.data_dir)
    if not a.no_browser:
        async def launch_when_listening(application):
            async def delayed_launch():
                await asyncio.sleep(0.5)
                loop = asyncio.get_running_loop()

                def graceful_exit():
                    raise web.GracefulExit()

                def closed():
                    if not loop.is_closed():
                        loop.call_soon_threadsafe(graceful_exit)

                open_ui(url, "browser" if a.tab else "app", on_closed=closed if not a.tab else None)

            application["ui_launch_task"] = asyncio.create_task(delayed_launch())

        app.on_startup.append(launch_when_listening)

    try:
        web.run_app(app, host=a.host, port=a.port, print=None)
    except OSError as exc:
        log.exception("Failed to bind server on %s:%d", a.host, a.port)
        if dev is not None:
            dev.close()
        if not a.no_dialog:
            _show_error(f"无法启动本地服务 ({url})：{exc}\n\n请检查端口 {a.port} 是否被其他程序占用。")
        return 1
    except Exception as exc:
        log.exception("Unexpected error during server run")
        if dev is not None:
            dev.close()
        if not a.no_dialog:
            _show_error(f"运行出现异常：{exc}")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
