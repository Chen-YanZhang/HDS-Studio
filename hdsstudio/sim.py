"""Simulated HDS242 speaking the wire protocol (text replies + 4-byte LE length-prefixed blocks).

Purpose: develop/test the whole stack without hardware. It implements the manual's command set
plus the undocumented commands OWON's app uses. Signal: CH1 = 1 kHz sine 2 Vpp (+ a little
7 kHz ripple & noise), CH2 = 1 kHz 0..3.3 V square with ringing.
Unknown-on-HDS242 numbers are parameters: `fullscreen` (points per screen, default 300 = 12 div x 25).
"""
from __future__ import annotations

import json
import math
import re
import struct
import time

import numpy as np

from .protocol import CODES_PER_DIV, TIMEBASES, VDIV_1X, X_DIVS, fmt_si, parse_si


class SimHDS242:
    def __init__(self, fullscreen: int = 300, seed: int = 1, model: str = "HDS242", serial: str = "SIM0000001"):
        self.rng = np.random.default_rng(seed)
        self.fullscreen = fullscreen
        self.model, self.serial = model, serial
        self.tb = "200us"; self.hoff = 0
        self.ch = {1: dict(display="ON", coupling="DC", probe="10X", scale="100mV", offset=38, inverse="OFF"),   # 100mV x10 = 1V/div shown
                   2: dict(display="ON", coupling="DC", probe="1X", scale="1.00V", offset=-50, inverse="OFF")}
        self.trig = dict(source="CH1", coupling="DC", slope="RISE", level="0.00V", sweep="AUTO")
        self.acq_mode, self.depmem, self.running = "SAMPle", "8K", True
        self.dmm_func, self.dmm_rel = "VOLTage DC", False
        self.log: list[str] = []
        self._frozen = None

    # ------------------------------------------------------------------ signal
    def _signal(self, n: int, t: np.ndarray) -> np.ndarray:
        ph = time.time() * 1.3
        if n == 1:
            return 1.0 * np.sin(2 * math.pi * 1000 * t) + 0.08 * np.sin(2 * math.pi * 7000 * t + ph) + self.rng.normal(0, 0.01, t.size)
        sq = np.where(np.sin(2 * math.pi * 1000 * t) >= 0, 3.3, 0.0)
        ring = 0.12 * np.exp(-((t % 5e-4) / 2e-5)) * np.sin(2 * math.pi * 2e5 * t)
        return sq + ring + self.rng.normal(0, 0.015, t.size)

    def _codes(self, n: int) -> bytes:
        c = self.ch[n]
        tb = parse_si(self.tb)
        dt = tb * X_DIVS / self.fullscreen
        t = (np.arange(self.fullscreen) - self.fullscreen / 2) * dt - self.hoff * tb
        if not self.running and self._frozen is not None and n in self._frozen:
            v = self._frozen[n]
        else:
            v = self._signal(n, t)
            if not self.running:
                self._frozen = self._frozen or {}
                self._frozen[n] = v
        vpc = parse_si(c["scale"]) * parse_si(c["probe"]) / CODES_PER_DIV
        if c["inverse"] == "ON":
            v = -v
        codes = np.clip(np.round(v / vpc) + c["offset"], -128, 127).astype("<i2")   # 8-bit significant, 2 bytes LE
        return codes.tobytes()

    def _head(self) -> dict:
        tb = parse_si(self.tb)
        sr = self.fullscreen / (tb * X_DIVS)
        return {"timebase": {"scale": self.tb, "hoffset": self.hoff},
                "sample": {"fullscreen": self.fullscreen, "slowmove": -1, "datalen": self.fullscreen,
                           "samplerate": f"({fmt_si(sr, 'S/s')})", "type": self.acq_mode.lower()[:6].rstrip('l'), "depmem": self.depmem.lower()},
                "channel": [{"name": f"ch{n}", "display": c["display"].lower(), "coupling": c["coupling"].lower(),
                             "probe": c["probe"].lower(), "scale": c["scale"].lower(), "offset": c["offset"],
                             "frequence": 1000.0 if c["display"] == "ON" else 0, "inverse": c["inverse"].lower()} for n, c in self.ch.items()],
                "datatype": "screen", "runstatus": "auto" if self.running else "stop",
                "trig": {"mode": "single", "type": "edge",
                         "items": {"channel": self.trig["source"].lower(), "level": self.trig["level"].lower(),
                                   "edge": self.trig["slope"].lower(), "coupling": self.trig["coupling"].lower(), "holdoff": "100ns"},
                         "sweep": self.trig["sweep"].lower()}}

    # ------------------------------------------------------------------ wire
    @staticmethod
    def _block(payload: bytes) -> bytes:
        return struct.pack("<I", len(payload)) + payload

    def handle(self, request: bytes) -> bytes:
        cmd = request.decode("ascii", "replace").strip()
        self.log.append(cmd)
        u = cmd.upper()
        q = u.endswith("?")
        head, _, arg = cmd.partition(" ")
        hu = head.upper()
        try:
            if u == "*IDN?":
                return f"OWON,{self.model},{self.serial},V2.1.1.5\r\n".encode()
            if hu in (":DATA:WAVE:SCREEN:HEAD?", ":DATA:WAVE:SCREEN:HEAD?".replace("SCREEN", "SCREEN")) or re.fullmatch(r":DATA:WAVE:SCREEN:HEAD\?", hu):
                return self._block(json.dumps(self._head()).encode())
            m = re.fullmatch(r":DATA:WAVE:SCREEN:CH(\d)\?", hu)
            if m:
                return self._block(self._codes(int(m.group(1))))
            if hu == ":DATA:WAVE:DEPMEM:HEAD?":
                h = self._head(); h["datatype"] = "depmem"; h["sample"]["datalen"] = 8192
                return self._block(json.dumps(h).encode())
            if hu == ":DATA:WAVE:DEPMEM:ALL?":
                return self._block(b"".join(self._codes(n) for n in (1, 2)))
            if hu == ":DATA:WAVE:SCREEN:BMP?":
                return self._block(b"BM" + bytes(1000))
            if hu == ":RUNNING":
                self.running = arg.upper() == "RUN"; self._frozen = None if self.running else self._frozen; return b""
            if hu == ":AUTO" or (hu == ":AUTOSET" and arg.upper() == "ON"):
                self.tb, self.ch[1]["scale"], self.ch[2]["scale"] = "200us", "100mV", "1.00V"; return b""
            if hu == ":TRIGGER:STATUS?":
                return (b"TRIG" if self.running else b"STOP") + b"\r\n"
            if hu.startswith(":HORIZONTAL:SCALE"):
                if q: return f"{self.tb}\r\n".encode()
                self.tb = next(t for t in TIMEBASES if parse_si(t) == parse_si(arg)); return b""
            if hu.startswith(":HORIZONTAL:OFFSET"):
                if q: return f"{self.hoff}\r\n".encode()
                self.hoff = int(arg); return b""
            if hu.startswith(":ACQUIRE:MODE"):
                if q: return f"{self.acq_mode}\r\n".encode()
                self.acq_mode = arg; return b""
            if hu.startswith(":ACQUIRE:DEPMEM"):
                if q: return (b"8192" if self.depmem == "8K" else b"4096") + b"\r\n"
                self.depmem = arg.upper(); return b""
            if hu.startswith(":ACQUIRE:AVERAGE"):
                return b""
            m = re.fullmatch(r":CH(\d):(DISPLAY|COUPLING|PROBE|SCALE|OFFSET|INVERSE)(\??)", hu)
            if m:
                n, key, isq = int(m.group(1)), m.group(2).lower(), m.group(3)
                c = self.ch[n]
                if isq: return f"{c[key]}\r\n".encode()
                if key == "scale":
                    pr = parse_si(c["probe"]); base = parse_si(arg) / pr
                    c["scale"] = next(s for s in VDIV_1X if abs(parse_si(s) - base) < base * 0.01)
                elif key == "offset": c[key] = int(arg)
                else: c[key] = arg.upper()
                return b""
            m = re.fullmatch(r":TRIGGER:SINGLE:(SOURCE|COUPLING|EDGE|SLOPE|SWEEP)(\??)", hu)
            if m:
                key = {"SOURCE": "source", "COUPLING": "coupling", "EDGE": "slope", "SLOPE": "slope", "SWEEP": "sweep"}[m.group(1)]
                if m.group(2): return f"{self.trig[key]}\r\n".encode()
                self.trig[key] = arg.upper(); return b""
            if hu.startswith(":TRIGGER:SINGLE:EDGE:LEVEL"):
                if q: return f"{self.trig['level']}\r\n".encode()
                self.trig["level"] = arg; return b""
            m = re.fullmatch(r":MEASUREMENT:CH(\d):(MAX|MIN|PKPK|VAMP|AVERAGE|PERIOD|FREQUENCY)\?", hu)
            if m:
                n = int(m.group(1)); vals = {1: dict(MAX=1.0, MIN=-1.0, PKPK=2.0, VAMP=2.0, AVERAGE=0.0), 2: dict(MAX=3.3, MIN=0.0, PKPK=3.3, VAMP=3.3, AVERAGE=1.65)}
                item = m.group(2)
                if item == "PERIOD": return b"1.000ms\r\n"
                if item == "FREQUENCY": return b"1.000kHz\r\n"
                return f"{fmt_si(vals[n][item], 'V')}\r\n".encode()
            if hu.startswith(":MEASUREMENT:DISPLAY"):
                return b"ON\r\n" if q else b""
            if hu == ":DMM:MEAS?":
                # Explicit simulator fixtures, not replacements for failed device reads.
                values = {"VOLTAGE DC": (3.2987, "V"), "VOLTAGE AC": (1.2, "V"),
                          "CURRENT DC": (.012, "A"), "CURRENT AC": (.006, "A"),
                          "RESISTANCE": (1000.0, "Ohm"), "DIODE": (.65, "V"),
                          "CONTINUITY": (1.2, "Ohm"), "CAPACITANCE": (1e-7, "F")}
                value, unit = values[self.dmm_func.upper()]
                return f"{value:.7g} {unit}\r\n".encode()
            if hu.startswith(":DMM:CONFIGURE"):
                if q:
                    return f"{self.dmm_func}\r\n".encode()
                if hu.endswith(":VOLTAGE") or hu.endswith(":CURRENT"):
                    self.dmm_func = hu.split(":")[-1] + " " + arg.upper()
                else:
                    self.dmm_func = arg.upper()
                return b""
            if hu.startswith(":DMM:"):
                return b""
            return b"" if not q else b"ERR\r\n"
        except Exception as e:  # keep the simulator alive like real firmware would
            return f"ERR {e}\r\n".encode() if q else b""
