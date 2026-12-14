"""HTTP + WebSocket server: serves hdsstudio/web and streams Frames to browsers.

    python -m hdsstudio.server --sim            # simulator
    python -m hdsstudio.server                  # USB
    python -m hdsstudio.server --lan 192.168.1.72 --port 8642 --browser

Wire format
  server -> client, binary frame:  u32 metaLen | meta JSON (utf-8) | float32 samples of every trace, back to back
      meta = {"type":"frame","t":ts,"dt":..,"t0":..,"head":{...},"traces":[{"name":"CH1","n":300,"clip":[lo,hi]},...]}
  server -> client, text JSON:     {"type":"hello"|"status"|"reply"|"error", ...}
  client -> server, text JSON:     {"id":n,"cmd":"set_timebase","value":2e-4,"ch":1,...}
Blocking SCPI work runs on a thread pool; the acquisition loop is its own thread (device.Acquirer).
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import dataclasses
import json
import logging
import pathlib
import struct
import time
import webbrowser
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Optional

import numpy as np
from aiohttp import WSMsgType, web

from . import __version__
from .device import Acquirer, HDS200
from .native_auto import native_auto, supported as native_auto_supported
from .protocol import Frame, Quirks
from .recordings import RecordingLibrary, Recorder, MAX_IMPORT
from .library_api import install_library_api
from .scpi import ScpiError
from .transport import LanTransport, LoopbackTransport, TransportError, UsbBulkTransport

log = logging.getLogger(__name__)
WEB = pathlib.Path(__file__).parent / "web"


def _head_json(frame: Frame, quirks=None) -> dict:
    h, q = frame.head, quirks or Quirks()
    return {"timebase": h.timebase, "hoffset": h.hoffset, "fullscreen": h.fullscreen, "datalen": h.datalen,
            "samplerate": h.samplerate, "acq_type": h.acq_type, "depmem": h.depmem, "datatype": h.datatype,
            "runstatus": h.runstatus, "trig": h.trig,
            "channels": [{"name": c.name, "index": c.index, "display": c.display, "coupling": c.coupling, "probe": c.probe,
                          "vdiv": c.volts_per_div(q), "offset_codes": c.offset_codes(q), "offset_div": c.offset_codes(q) / 25.0,
                          "frequency": c.frequency, "inverse": c.inverse} for c in h.channels]}


def encode_frame(frame: Frame, quirks=None) -> bytes:
    traces = list(frame.traces.values())
    meta = {"type": "frame", "t": frame.timestamp, "dt": frame.dt, "t0": frame.t0, "head": _head_json(frame, quirks),
            "traces": [{"name": t.name, "n": int(t.volts.size), "clip": [t.clipped_lo, t.clipped_hi]} for t in traces]}
    mb = json.dumps(meta).encode()
    return struct.pack("<I", len(mb)) + mb + b"".join(t.volts.astype("<f4").tobytes() for t in traces)


class Hub:
    def __init__(self, dev: Optional[HDS200], transport_name: str, loop: asyncio.AbstractEventLoop, library_dir=None):
        self.dev, self.transport_name, self.loop = dev, transport_name, loop
        self.clients: set[web.WebSocketResponse] = set()
        self.pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="scpi")
        self.last: Optional[bytes] = None
        self.last_frame: Optional[Frame] = None
        self.errors = 0
        self.acq = Acquirer(dev, on_frame=self._on_frame_thread, on_error=self._on_error_thread, min_interval=0.0)
        self.streaming = True
        self._busy: set[web.WebSocketResponse] = set()
        self._client_views: dict[web.WebSocketResponse, tuple[str, bool]] = {}
        self.dropped = 0
        self.last_error = ""
        self.library=RecordingLibrary(pathlib.Path(library_dir) if library_dir else WEB.parent.parent / "data")
        self.recorder=Recorder(self.library)

    # ---- called from the acquisition thread
    def _on_frame_thread(self, frame: Frame) -> None:
        data = encode_frame(frame, self.dev.q)
        self.recorder.submit(data)
        self.loop.call_soon_threadsafe(self._publish, frame, data)

    def _on_error_thread(self, e: Exception) -> None:
        self.recorder.fail(str(e))
        self.errors += 1
        self.last_error = str(e)
        self.loop.call_soon_threadsafe(self.broadcast_json, {"type": "error", "where": "acquire", "message": str(e)})

    # ---- loop thread
    def _publish(self, frame: Frame, data: bytes) -> None:
        if self.last_frame is not None and frame.timestamp < self.last_frame.timestamp:
            return  # Reject a late callback carrying an older capture.
        self.last_frame, self.last = frame, data
        if self.streaming:
            for ws in list(self.clients):
                if ws.closed:
                    self.clients.discard(ws)
                    continue
                if ws in self._busy:          # back-pressure: a slow client drops frames instead of queueing them
                    self.dropped += 1
                    continue
                self._busy.add(ws)
                asyncio.ensure_future(self._send_bytes(ws, data))

    async def _send_bytes(self, ws, data):
        try:
            await ws.send_bytes(data)
        except Exception:
            self.clients.discard(ws)
        finally:
            self._busy.discard(ws)

    def broadcast_json(self, obj: dict) -> None:
        txt = json.dumps(obj, default=str)
        for ws in list(self.clients):
            asyncio.ensure_future(self._send_text(ws, txt))

    async def _send_text(self, ws, txt):
        try:
            await ws.send_str(txt)
        except Exception:
            self.clients.discard(ws)

    def update_acq_pacing(self) -> None:
        if self.dev is None:
            return
        rec = self.recorder.status()
        if rec["active"] or rec["flushing"] or not self._client_views:
            self.acq.set_min_interval(0.0)
            return
        all_dmm = all(view == "dmm" and not logger_scope for view, logger_scope in self._client_views.values())
        self.acq.set_min_interval(1.0 if all_dmm else 0.0)

    def hello(self) -> dict:
        idn = self.dev.idn if self.dev else None
        profile = getattr(self.dev, "profile", None) if self.dev else None
        return {"type": "hello", "version": __version__, "transport": self.transport_name,
                "idn": dataclasses.asdict(idn) if idn else None, "detected": getattr(self.dev, "detected", {}),
                "pc_auto_safe": self.transport_name == "sim" or (self.dev is not None and native_auto_supported(self.dev)),
                "capabilities": profile.to_dict() if profile else {},
                "quirks": self.dev.q.__dict__ if self.dev else {}, "channels": self.dev.n_channels if self.dev else 2, "has_awg": bool(idn and idn.has_awg)}

    def status(self) -> dict:
        alive = bool(self.acq._thread and self.acq._thread.is_alive())
        return {"type": "status", "fps": round(self.acq.fps, 1) if alive else 0.0, "frames": self.acq.frames, "errors": self.errors,
                "dropped": self.dropped, "alive": alive, "last_error": self.last_error,
                "scpi": self.dev.scpi.stats if self.dev else {}, "clients": len(self.clients), "streaming": self.streaming, "recorder": self.recorder.status()}

    # ---- commands (run blocking SCPI in the pool)
    def native_autoset(self) -> dict:
        result = native_auto(self.dev)
        frame = result.pop('frame')
        result['head'] = _head_json(frame, self.dev.q)
        # UI must commit samples and their matching scales/offsets atomically, not HEAD alone.
        packet = encode_frame(frame, self.dev.q)
        result['frame_base64'] = base64.b64encode(packet).decode('ascii')
        self.loop.call_soon_threadsafe(self._publish, frame, packet)
        return result

    async def run_cmd(self, msg: dict, ws: Optional[web.WebSocketResponse] = None) -> Any:
        d, cmd = self.dev, msg.get("cmd", "")
        if cmd == "set_view":
            if ws is not None:
                self._client_views[ws] = (str(msg.get("value") or "scope"), bool(msg.get("logger_scope", False)))
                self.update_acq_pacing()
            return {"ok": True}
        if d is None:raise ValueError("Offline library mode: no instrument connected")
        v, ch = msg.get("value"), int(msg.get("ch", 1))
        table = {
            "run": lambda: d.run(), "stop": lambda: d.stop(), "autoset": lambda: self.native_autoset(),
            "single": lambda: d.single(), "trigger_status": lambda: d.trigger_status(),
            "set_timebase": lambda: d.set_timebase(v), "set_h_offset": lambda: d.set_h_offset(int(v)),
            "set_acquire_mode": lambda: d.set_acquire_mode(v), "set_average": lambda: d.set_average(int(v)),
            "set_mem_depth": lambda: d.set_mem_depth(v),
            "set_display": lambda: d.set_display(ch, bool(v)), "set_coupling": lambda: d.set_coupling(ch, v),
            "set_probe": lambda: d.set_probe(ch, v), "set_scale": lambda: d.set_scale(ch, v, float(msg.get("probe", 1))),
            "set_offset": lambda: d.set_offset(ch, int(round(float(v)))), "set_invert": lambda: d.set_invert(ch, bool(v)),
            "set_trigger_source": lambda: d.set_trigger_source(ch), "set_trigger_coupling": lambda: d.set_trigger_coupling(v),
            "set_trigger_slope": lambda: d.set_trigger_slope(v), "set_trigger_level": lambda: d.set_trigger_level(float(v)),
            "set_trigger_sweep": lambda: d.set_trigger_sweep(v),
            "set_trigger_channel": lambda: d.set_trigger_channel(ch, str(msg.get("slope", "RISE")), float(msg.get("level", 0.0))),
            "measure": lambda: d.measure(ch, v), "dmm_read": lambda: d.dmm_read(), "dmm_configure": lambda: d.dmm_snapshot(v), "dmm_snapshot": lambda: d.dmm_snapshot(),
            "dmm_rel": lambda: d.dmm_rel(bool(v)), "dmm_range": lambda: d.dmm_range(v or "ON"), "dmm_auto": lambda: d.dmm_auto(),
            "scpi": lambda: d.raw(v), "screenshot": lambda: base64.b64encode(d.screenshot_bmp()).decode(),
            "deep_head": lambda: d.deep_memory_head().raw,
            "stream": lambda: setattr(self, "streaming", bool(v)), "hello": lambda: self.hello(), "status": lambda: self.status(),
        }
        if cmd not in table:
            raise ValueError(f"unknown cmd {cmd!r}")
        if cmd.startswith(("set_", "dmm_", "run", "stop", "auto", "single", "scpi")):
            log.info("cmd %s %s", cmd, {k: v for k, v in msg.items() if k not in ("id", "cmd")})   # audit trail for state changes
        if cmd.startswith('set_') or cmd == 'single':
            from .control import verified_control
            def publish_confirmed(frame):
                # Preview only. Recording remains owned by the acquisition loop.
                data = encode_frame(frame, d.q)
                self.loop.call_soon_threadsafe(self._publish, frame, data)
            return await self.loop.run_in_executor(self.pool, lambda: verified_control(
                d, cmd, v, ch, msg, table[cmd], on_confirmed_frame=publish_confirmed))
        return await self.loop.run_in_executor(self.pool, table[cmd])


# ----------------------------------------------------------------------------- aiohttp app
async def ws_handler(request: web.Request) -> web.WebSocketResponse:
    hub: Hub = request.app["hub"]
    ws = web.WebSocketResponse(heartbeat=20, max_msg_size=64 * 1024 * 1024)
    await ws.prepare(request)
    hub.clients.add(ws)
    await ws.send_str(json.dumps(hub.hello(), default=str))
    if hub.last:
        await ws.send_bytes(hub.last)
    try:
        async for m in ws:
            if m.type != WSMsgType.TEXT:
                continue
            msg = {}
            try:
                msg = json.loads(m.data)
                if not isinstance(msg, dict) or not isinstance(msg.get('cmd'), str):
                    raise ValueError('Command must be a JSON object with a string cmd')
                result = await hub.run_cmd(msg, ws=ws)
                await ws.send_str(json.dumps({"type": "reply", "id": msg.get("id"), "cmd": msg.get("cmd"), "result": result}, default=str))
            except (ScpiError, TransportError, ValueError, KeyError, TypeError) as e:
                await ws.send_str(json.dumps({"type": "error", "id": (msg.get("id") if isinstance(msg, dict) else None), "message": str(e)}))
    finally:
        hub.clients.discard(ws)
        hub._client_views.pop(ws, None)
        hub.update_acq_pacing()
    return ws


async def status_ticker(app: web.Application) -> None:
    hub: Hub = app["hub"]
    while True:
        await asyncio.sleep(1.0)
        if hub.clients:
            hub.broadcast_json(hub.status())


async def on_startup(app: web.Application) -> None:
    app["ticker"] = asyncio.ensure_future(status_ticker(app))
    if app["hub"].dev is not None:app["hub"].acq.start()


async def on_cleanup(app: web.Application) -> None:
    app["ticker"].cancel()
    hub = app["hub"]
    await asyncio.gather(*(ws.close(code=1001, message=b"Application closed") for ws in list(hub.clients)), return_exceptions=True)
    await asyncio.to_thread(hub.acq.stop)
    await asyncio.to_thread(hub.recorder.stop)
    await asyncio.to_thread(hub.pool.shutdown, wait=True, cancel_futures=True)
    if hub.dev is not None:await asyncio.to_thread(hub.dev.close)
    await asyncio.to_thread(hub.library.close)


def make_app(dev: Optional[HDS200], transport_name: str, library_dir=None) -> web.Application:
    app = web.Application(client_max_size=MAX_IMPORT)
    install_library_api(app)
    app["hub_factory"] = lambda loop: Hub(dev, transport_name, loop, library_dir)

    async def init(app):
        app["hub"] = app["hub_factory"](asyncio.get_running_loop())
    app.on_startup.append(init)
    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    async def api_status(r): return web.json_response(r.app["hub"].status())
    async def index(r):  # version-stamped asset URLs so a new build is never served from a stale browser cache
        html = (WEB / "index.html").read_text(encoding="utf-8").replace("{{v}}", __version__).replace("{{token}}", app["library_token"])
        return web.Response(text=html, content_type="text/html", charset="utf-8")
    async def no_cache(request, response):
        response.headers["Cache-Control"] = "no-cache"
    app.on_response_prepare.append(no_cache)
    app.router.add_get("/ws", ws_handler)
    app.router.add_get("/api/status", api_status)
    app.router.add_get("/", index)
    app.router.add_static("/web/", WEB)
    return app


def open_device(args) -> tuple[HDS200, str]:
    if args.offline:return None, "offline"
    if args.sim:
        from .sim import SimHDS242
        t, name = LoopbackTransport(SimHDS242(fullscreen=args.sim_points), max_packet=512, latency=args.sim_latency), "sim"
    elif args.lan:
        host, _, port = args.lan.partition(":")
        t, name = LanTransport(host, int(port or 3000)), f"lan {args.lan}"
    else:
        t, name = UsbBulkTransport(serial=args.usb or None), "usb"
    dev = HDS200(t, trace=args.trace)
    dev.connect()
    return dev, name


def open_ui(url: str, mode: str = "app", on_closed=None) -> str:
    """Open the UI. mode='app': a chromeless Edge/Chrome window (no tabs/address bar) — looks like a desktop app.
    Falls back to the default browser when neither is found or mode='browser'."""
    import os
    import shutil
    import subprocess
    if mode == "app":
        candidates = [os.path.expandvars(p) for p in (
            r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe", r"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe",
            r"%ProgramFiles%\Google\Chrome\Application\chrome.exe", r"%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe",
            r"%LocalAppData%\Google\Chrome\Application\chrome.exe")] + [shutil.which(n) or "" for n in ("msedge", "chrome", "chromium", "google-chrome")]
        for exe in candidates:
            if exe and os.path.isfile(exe):
                from .window_launch import window_snapshot, maximize_after_launch
                before = window_snapshot()
                subprocess.Popen([exe, f"--app={url}", "--start-maximized", "--new-window"], close_fds=True)
                maximize_after_launch(before, exe, on_closed=on_closed)
                return f"app window ({os.path.basename(exe)}), native maximize verification scheduled"
    webbrowser.open(url)
    return "default browser"


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="hdsstudio.server", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    g = p.add_mutually_exclusive_group()
    g.add_argument("--sim", action="store_true"); g.add_argument("--usb", nargs="?", const="", metavar="SERIAL"); g.add_argument("--lan", metavar="HOST[:PORT]")
    g.add_argument("--offline", action="store_true", help="File library and playback without hardware")
    p.add_argument("--data-dir", type=pathlib.Path, default=None, help="Local recording directory (default project/data)")
    p.add_argument("--sim-points", type=int, default=300); p.add_argument("--sim-latency", type=float, default=0.01, help="s per read, mimics USB turnaround")
    p.add_argument("--host", default="127.0.0.1"); p.add_argument("--port", type=int, default=8642)
    p.add_argument("--browser", action="store_true", help="open the UI in a standalone app window (Edge/Chrome --app), fallback default browser")
    p.add_argument("--tab", action="store_true", help="with --browser: open as a normal browser tab instead of an app window")
    p.add_argument("--trace", action="store_true"); p.add_argument("-v", "--verbose", action="store_true")
    a = p.parse_args(argv)
    if a.host not in ("127.0.0.1", "localhost", "::1"):p.error("Only loopback binding is supported")
    logging.basicConfig(level=logging.DEBUG if a.verbose else logging.INFO, format="%(asctime)s %(levelname)-7s %(name)s: %(message)s")
    logging.getLogger("aiohttp.access").setLevel(logging.WARNING)
    try:
        dev, name = open_device(a)
    except (TransportError, ScpiError) as e:
        print(f"connect failed: {e}"); return 2
    url = f"http://{a.host}:{a.port}/"
    print(f"HDS Studio {__version__} — {dev.idn.raw if dev else 'Offline library'} via {name} — {url}")
    app = make_app(dev, name, a.data_dir)
    if a.browser:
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
    web.run_app(app, host=a.host, port=a.port, print=None)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
