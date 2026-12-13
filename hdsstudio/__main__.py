"""CLI:  python -m hdsstudio [--sim | --usb [SERIAL] | --lan HOST[:PORT]] ACTION

Actions
  --list              enumerate OWON USB devices
  --idn               *IDN?
  --head              print parsed HEAD? and raw JSON
  --capture FILE.csv  one frame -> CSV (t, CH1, CH2 ...)
  --stream N          capture N frames, print fps (acquisition loop smoke test)
  --dmm               one multimeter reading
  --raw "CMD"         send any SCPI command (query if it ends with ?)
  --probe FILE.json   HARDWARE VERIFICATION DUMP: everything needed to settle the Quirks
"""
from __future__ import annotations

import argparse
import json
import logging
import sys
import time

import numpy as np

from . import __version__
from .device import Acquirer, HDS200
from .protocol import Quirks
from .scpi import ScpiError
from .transport import LanTransport, LoopbackTransport, TransportError, UsbBulkTransport, list_usb_devices


def make_device(a) -> HDS200:
    q = Quirks(sample_format=a.sample_format, offset_unit=a.offset_unit, time_axis=a.time_axis, slope_keyword=a.slope_keyword)
    if a.sim:
        from .sim import SimHDS242
        t = LoopbackTransport(SimHDS242(fullscreen=a.sim_points), max_packet=512)
    elif a.lan:
        host, _, port = a.lan.partition(":")
        t = LanTransport(host, int(port or 3000))
    else:
        t = UsbBulkTransport(serial=a.usb or None)
    return HDS200(t, q, trace=a.trace)


def do_capture(dev: HDS200, path: str) -> None:
    f = dev.capture()
    names = list(f.traces)
    t = f.time_axis
    cols = [t] + [f.traces[n].volts for n in names]
    np.savetxt(path, np.column_stack(cols), delimiter=",", header="t_s," + ",".join(f"{n}_V" for n in names), comments="", fmt="%.9g")
    print(f"{path}: {len(t)} points, dt={f.dt:.3e}s, " + ", ".join(f"{n}: {tr.volts.min():+.3f}..{tr.volts.max():+.3f} V (clip {tr.clipped_lo}/{tr.clipped_hi})" for n, tr in f.traces.items()))


def do_probe(dev: HDS200, path: str) -> None:
    """Collect raw evidence for the four unverified assumptions. Read-only except a harmless
    offset round-trip (restored) — safe to run on a bench."""
    rep: dict = {"version": __version__, "time": time.strftime("%Y-%m-%d %H:%M:%S"), "steps": []}

    def step(name, fn):
        t0 = time.monotonic()
        try:
            r = fn()
            rep["steps"].append({"name": name, "ok": True, "ms": round((time.monotonic() - t0) * 1000), "result": r})
            print(f"  ok   {name}: {str(r)[:120]}")
        except Exception as e:
            rep["steps"].append({"name": name, "ok": False, "ms": round((time.monotonic() - t0) * 1000), "error": repr(e)})
            print(f"  FAIL {name}: {e!r}")

    step("idn", lambda: dev.identify().raw)
    step("head_raw", lambda: dev.scpi.query_block_text(":DATa:WAVe:SCReen:HEAD?"))
    head = dev.read_head()
    rep["head_parsed"] = {"timebase": head.timebase, "fullscreen": head.fullscreen, "datalen": head.datalen,
                          "samplerate": head.samplerate, "dt_fullscreen": head.timebase * 12 / max(head.fullscreen, 1),
                          "dt_samplerate": (1 / head.samplerate) if head.samplerate else None,
                          "channels": [c.__dict__ | {"raw": None} for c in head.channels]}
    for n in (1, 2):
        def grab(n=n):
            raw = dev.read_channel_raw(n)
            i16 = np.frombuffer(raw[: len(raw) // 2 * 2], "<i2")
            i8 = np.frombuffer(raw, "i1")
            return {"bytes": len(raw), "ratio_bytes_per_datalen": round(len(raw) / max(head.datalen, 1), 3),
                    "first64_hex": raw[:64].hex(),
                    "int16le": {"min": int(i16.min()), "max": int(i16.max()), "n": int(i16.size)} if i16.size else None,
                    "int8": {"min": int(i8.min()), "max": int(i8.max()), "n": int(i8.size)},
                    "high_bytes_all_zero_or_ff": bool(np.all(np.isin(np.frombuffer(raw, 'u1')[1::2], (0, 255)))) if len(raw) >= 2 else None}
        step(f"ch{n}_raw", grab)
    step("timebase_q", lambda: dev.scpi.query(":HORIzontal:SCALe?"))
    step("hoffset_q", lambda: dev.scpi.query(":HORIzontal:OFFSet?"))
    step("depmem_q", lambda: dev.scpi.query(":ACQuire:DEPMem?"))
    step("acq_mode_q", lambda: dev.scpi.query(":ACQuire:MODe?"))
    step("trig_status", lambda: dev.scpi.query(":TRIGger:STATus?"))
    step("trig_edge_q", lambda: dev.scpi.query(":TRIGger:SINGle:EDGe?"))
    step("trig_slope_q", lambda: dev.scpi.query(":TRIGger:SINGle:SLOPe?"))
    step("trig_level_q", lambda: dev.scpi.query(":TRIGger:SINGle:EDGe:LEVel?"))
    step("trig_source_q", lambda: dev.scpi.query(":TRIGger:SINGle:SOURce?"))
    step("trig_sweep_q", lambda: dev.scpi.query(":TRIGger:SINGle:SWEep?"))
    for n in (1, 2):
        for k in ("DISPlay", "COUPling", "PROBe", "SCALe", "OFFSet", "INVERSE"):
            step(f"ch{n}_{k.lower()}_q", lambda n=n, k=k: dev.scpi.query(f":CH{n}:{k}?"))
    # offset unit test: read, move by +25 (one div if codes / 25 div if div), read HEAD, restore
    def offset_roundtrip():
        before = dev.get_offset(1)
        dev.set_offset(1, before + 25); time.sleep(0.3)
        h = dev.read_head(); after = dev.get_offset(1)
        dev.set_offset(1, before); time.sleep(0.3)
        return {"before": before, "set": before + 25, "query_after": after, "head_offset_after": h.channel(1).offset if h.channel(1) else None}
    step("offset_roundtrip", offset_roundtrip)
    for item in ("PKPK", "FREQuency", "PERiod", "AVERage"):
        step(f"meas_ch1_{item.lower()}", lambda item=item: dev.measure(1, item))
    step("measure_display_q", lambda: dev.scpi.query(":MEASurement:DISPlay?"))
    step("dmm_meas", lambda: dev.dmm_read())
    step("dmm_conf_q", lambda: dev.dmm_configure_query())
    step("depmem_head_raw", lambda: dev.scpi.query_block_text(":DATA:WAVE:DEPMEM:HEAD?"))
    step("depmem_all_size", lambda: len(dev.deep_memory_all()))
    step("bmp_size_and_magic", lambda: (lambda b: {"bytes": len(b), "magic": b[:2].decode('latin1')})(dev.screenshot_bmp()))
    rep["scpi_stats"] = dev.scpi.stats
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(rep, fh, indent=1, default=str)
    print(f"\nprobe report -> {path}  ({sum(s['ok'] for s in rep['steps'])}/{len(rep['steps'])} steps ok)")


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="hdsstudio", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    g = p.add_mutually_exclusive_group()
    g.add_argument("--sim", action="store_true", help="simulated HDS242")
    g.add_argument("--usb", nargs="?", const="", metavar="SERIAL", help="USB (default); optional serial to pick a unit")
    g.add_argument("--lan", metavar="HOST[:PORT]")
    p.add_argument("--sim-points", type=int, default=300)
    p.add_argument("--sample-format", choices=["auto", "int16le", "int8"], default="auto")
    p.add_argument("--offset-unit", choices=["codes", "div"], default="codes")
    p.add_argument("--time-axis", choices=["fullscreen", "samplerate"], default="fullscreen")
    p.add_argument("--slope-keyword", choices=["EDGe", "SLOPe"], default="EDGe")
    p.add_argument("--trace", action="store_true", help="log every SCPI exchange")
    p.add_argument("-v", "--verbose", action="store_true")
    a = p.add_mutually_exclusive_group(required=True)
    a.add_argument("--list", action="store_true"); a.add_argument("--idn", action="store_true"); a.add_argument("--head", action="store_true")
    a.add_argument("--capture", metavar="FILE.csv"); a.add_argument("--stream", type=int, metavar="N"); a.add_argument("--dmm", action="store_true")
    a.add_argument("--raw", metavar="CMD"); a.add_argument("--probe", metavar="FILE.json")
    args = p.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO, format="%(asctime)s %(levelname)-7s %(name)s: %(message)s")

    if args.list:
        try:
            devs = list_usb_devices()
        except TransportError as e:
            print(e); return 2
        print("\n".join(map(str, devs)) if devs else "no OWON USB device (VID 5345 PID 1234) found"); return 0
    try:
        dev = make_device(args)
    except TransportError as e:
        print(f"connect failed: {e}"); return 2
    try:
        if not (args.raw or args.probe):
            idn = dev.connect()                      # identify + autodetect quirks: plug in and go
            print(f"connected: {idn.raw}  | detected: " + ", ".join(f"{k}={v}" for k, v in dev.detected.items() if k != "quirks"))
        if args.idn:
            pass
        elif args.head:
            h = dev.read_head()
            print(json.dumps(h.raw, indent=1)); print(f"\nparsed: tb={h.timebase:g}s/div fullscreen={h.fullscreen} datalen={h.datalen} dt={h.dt(dev.q):.3e}s " + " ".join(f"{c.name}:{c.volts_per_div(dev.q):g}V/div@{c.offset}" for c in h.channels))
        elif args.capture:
            do_capture(dev, args.capture)
        elif args.stream:
            got = []
            acq = Acquirer(dev, on_frame=lambda f: got.append(f.timestamp))
            acq.start()
            while len(got) < args.stream:
                time.sleep(0.05)
            acq.stop()
            print(f"{len(got)} frames, {(len(got)-1)/max(got[-1]-got[0],1e-9):.1f} fps, scpi stats {dev.scpi.stats}")
        elif args.dmm:
            print(dev.dmm_read())
        elif args.raw:
            r = dev.raw(args.raw); print(r if r else "(sent)")
        elif args.probe:
            do_probe(dev, args.probe)
    except (ScpiError, TransportError) as e:
        print(f"error: {e}"); return 1
    finally:
        dev.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
