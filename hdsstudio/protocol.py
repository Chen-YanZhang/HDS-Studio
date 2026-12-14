"""HDS200 data model: SI parsing, HEAD JSON -> dataclasses, sample decoding, volts conversion.

Decoding rules and where they come from
  manual p11 : ":DATa:WAVe:SCReen:CH<x>?  The data point is recorded as 8-bit, a point uses two
               bytes, little-endian byte order."
  jar        : RapidDataImport.readData() takes the low byte of every pair as a signed sample and
               subtracts channel.offset (the channel's zero-volt position in codes)
  jar        : volts_per_code = scale * probe / yBlockPixels, yBlockPixels == 25 for every HDS model
               (ModelDetail "...,25,25,12,8" = 25 px/div, 12 x 8 divisions)
  manual p11 : HEAD JSON example (keys: timebase.scale/hoffset, sample.fullscreen/datalen/slowmove/
               samplerate/type/depmem, channel[].name/display/coupling/probe/scale/offset/frequence/inverse,
               datatype, runstatus, trig.{mode,type,items,sweep})
Everything marked `Quirks` is an assumption to be confirmed on hardware (python -m hdsstudio --probe).
"""
from __future__ import annotations

import json
import logging
import re
import time
from dataclasses import dataclass, field
from typing import Any, Literal, Optional

import numpy as np

log = logging.getLogger(__name__)

CODES_PER_DIV = 25          # jar ModelBean.yBlockPixels for all HDS models
X_DIVS = 12                 # jar ModelBean.xGraticuleNum for HDS (12 x 8 grid)
Y_DIVS = 8
CLIP_HI, CLIP_LO = 250, -252  # jar readData clip counters (relative codes)

# Discrete lists (manual p5/p9 + jar PublicM). HDS242 starts at 5.0ns (jar xbaseIndex=5 -> StrHs_1ns[5]).
TIMEBASES = ["2.0ns", "5.0ns", "10ns", "20ns", "50ns", "100ns", "200ns", "500ns", "1.0us", "2.0us", "5.0us",
             "10us", "20us", "50us", "100us", "200us", "500us", "1.0ms", "2.0ms", "5.0ms", "10ms", "20ms", "50ms",
             "100ms", "200ms", "500ms", "1.0s", "2.0s", "5.0s", "10s", "20s", "50s", "100s", "200s", "500s", "1000s"]
VDIV_1X = ["10.0mV", "20.0mV", "50.0mV", "100mV", "200mV", "500mV", "1.00V", "2.00V", "5.00V", "10.0V"]
PROBES = ["1X", "10X", "100X", "1000X"]
COUPLINGS = ["DC", "AC", "GND"]
SWEEPS = ["AUTO", "NORMal", "SINGle"]
SLOPES = ["RISE", "FALL"]
ACQ_MODES = ["SAMPle", "PEAK"]
MEM_DEPTHS = ["4K", "8K"]
MEAS_ITEMS = ["MAX", "MIN", "PKPK", "VAMP", "AVERage", "PERiod", "FREQuency"]

_SI = {"p": 1e-12, "n": 1e-9, "u": 1e-6, "μ": 1e-6, "μ": 1e-6, "m": 1e-3, "": 1.0, "k": 1e3, "K": 1e3, "M": 1e6, "G": 1e9}
_NUM = re.compile(r"[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?")


def parse_si(text: Any, default: Optional[float] = None) -> float:
    """'200us'->2e-4, '5.00mv'->0.005, '1.00kV'->1000, '(500ks/s)'->5e5, '10x'->10, '1.0ms'->1e-3, 50->50.0.
    Case rule: a lone 'm' before a unit is milli; 'M' is mega only when followed by S/s (MS/s) — scopes write 'mv','ms'."""
    if isinstance(text, (int, float)):
        return float(text)
    s = str(text).strip().strip("()").replace(" ", "")
    m = _NUM.search(s)
    if not m:
        if default is not None:
            return default
        raise ValueError(f"no number in {text!r}")
    val = float(m.group())
    rest = s[m.end():]
    if rest and rest[0] in _SI:
        pre = rest[0]
        if pre == "M" and not rest[1:].lower().startswith("s"):
            pre = "m"  # 'MV' on some firmwares means millivolt
        if pre == "m" and rest[1:].lower().startswith("s/s"):
            pre = "M"
        val *= _SI[pre]
    return val


def fmt_si(value: float, unit: str, digits: int = 3) -> str:
    """0.0002,'s' -> '200us'; 0.5,'V' -> '500mV'; 1.0,'V' -> '1.00V' (device-style strings for SET commands)."""
    if value == 0:
        return f"0{unit}"
    for pre, mult in (("G", 1e9), ("M", 1e6), ("k", 1e3), ("", 1.0), ("m", 1e-3), ("u", 1e-6), ("n", 1e-9), ("p", 1e-12)):
        if abs(value) >= mult * 0.9999:
            n = value / mult
            if abs(n) >= 100:
                s = f"{n:.0f}"
            elif abs(n) >= 10:
                s = f"{n:.1f}"
            else:
                s = f"{n:.2f}"
            return f"{s}{pre}{unit}"
    return f"{value:g}{unit}"


# ------------------------------------------------------------------------------ quirks
@dataclass
class Quirks:
    """Hardware-unverified choices, each switchable without touching code paths."""
    sample_format: Literal["auto", "int16le", "int8"] = "auto"   # manual: 2 bytes/point LE, 8-bit significant
    offset_unit: Literal["codes", "div"] = "codes"               # HEAD channel.offset only
    offset_command_unit: Literal["codes", "div", "unknown"] = "unknown"  # Independent SET/query unit; never infer from HEAD alone
    horizontal_head_unit: Literal["codes", "div"] = "div"  # Normalize HEAD only; command/query use div
    time_axis: Literal["fullscreen", "samplerate"] = "fullscreen"  # dt = scale*12/fullscreen  vs  1/samplerate
    slope_keyword: Literal["EDGe", "SLOPe"] = "EDGe"             # manual text vs manual example
    paired_screen_bytes: bool = False  # Vendor HDS242 screen decoder duplicates each even byte
    offset_div_round_bias: float = 0.0                           # Away-from-zero LSB guard for div->code truncation
    scale_includes_probe: bool = False                           # HEAD channel.scale is 1X-base (jar multiplies by probe)


# ------------------------------------------------------------------------------ dataclasses
@dataclass
class Idn:
    vendor: str = "OWON"
    model: str = ""
    serial: str = ""
    firmware: str = ""
    raw: str = ""

    @classmethod
    def parse(cls, text: str) -> "Idn":
        parts = [p.strip() for p in text.split(",")] + ["", "", "", ""]
        return cls(parts[0] or "OWON", parts[1], parts[2], parts[3], text)

    @property
    def channels(self) -> int:
        m = re.search(r"\d{3,4}", self.model)
        return int(m.group()[-1]) if m and m.group()[-1] in "124" else 2

    @property
    def has_awg(self) -> bool:
        """HDS242S / HDS2102S(U/E): an 'S' right after the digits means built-in generator."""
        m = re.search(r"HDS\d+(S?)", self.model.upper())
        return bool(m and m.group(1))

    @property
    def family(self) -> str:
        return "HDS" if self.model.upper().startswith("HDS") else self.model[:3].upper()


@dataclass
class ChannelHead:
    name: str                  # "CH1"
    display: bool
    coupling: str              # "AC"/"DC"/"GND"
    probe: float               # 10.0
    scale: float               # V/div as reported (see Quirks.scale_includes_probe)
    offset: int                # zero-volt position, codes (Quirks.offset_unit)
    frequency: Optional[float] # device-measured, Hz (0/None if unknown)
    inverse: bool = False
    raw: dict = field(default_factory=dict)

    @property
    def index(self) -> int:
        return int(re.sub(r"\D", "", self.name) or 1)

    def volts_per_div(self, q: Quirks) -> float:
        return self.scale if q.scale_includes_probe else self.scale * self.probe

    def volts_per_code(self, q: Quirks) -> float:
        return self.volts_per_div(q) / CODES_PER_DIV

    def offset_codes(self, q: Quirks) -> float:
        return self.offset * CODES_PER_DIV if q.offset_unit == "div" else float(self.offset)


@dataclass
class ScreenHead:
    timebase: float            # s/div
    hoffset: float             # normalized divisions; raw HEAD may use 25 codes/div
    fullscreen: int            # points across the 12-div screen
    datalen: int               # points delivered per channel
    slowmove: int
    samplerate: Optional[float]
    acq_type: str              # "sample"/"peak"
    depmem: str                # "4k"/"8k"
    datatype: str              # "screen" or deep-memory
    runstatus: str             # "auto"/"trig"/"stop"...
    trig: dict
    channels: list[ChannelHead]
    raw: dict = field(default_factory=dict)

    def channel(self, n: int) -> Optional[ChannelHead]:
        return next((c for c in self.channels if c.index == n), None)

    def dt(self, q: Quirks) -> float:
        if q.time_axis == "samplerate" and self.samplerate:
            return 1.0 / self.samplerate
        return self.timebase * X_DIVS / max(self.fullscreen, 1)


def _lower_keys(o: Any) -> Any:
    if isinstance(o, dict):
        return {str(k).lower(): _lower_keys(v) for k, v in o.items()}
    if isinstance(o, list):
        return [_lower_keys(v) for v in o]
    return o


def parse_head(text: str, quirks: Optional[Quirks] = None) -> ScreenHead:
    """Parse the HEAD? JSON (any key case; tolerates garbage before the first '{')."""
    start = text.find("{")
    if start < 0:
        raise ValueError(f"HEAD is not JSON: {text[:80]!r}")
    j = _lower_keys(json.loads(text[start:text.rfind('}') + 1]))
    tb, sm = j.get("timebase", {}), j.get("sample", {})
    chans = []
    for c in j.get("channel", []):
        chans.append(ChannelHead(
            name=str(c.get("name", "ch?")).upper(),
            display=str(c.get("display", "on")).lower() in ("on", "1", "true"),
            coupling=str(c.get("coupling", "dc")).upper(),
            probe=parse_si(c.get("probe", "1x"), 1.0),
            scale=parse_si(c.get("scale", "1v"), 1.0),
            offset=int(round(parse_si(c.get("offset", 0), 0.0))),
            frequency=(parse_si(c.get("frequence", c.get("frequency", 0)), 0.0) or None),
            inverse=str(c.get("inverse", "off")).lower() in ("on", "1", "true"),
            raw=c))
    sr = sm.get("samplerate")
    return ScreenHead(
        timebase=parse_si(tb.get("scale", "1ms")),
        hoffset=parse_si(tb.get("hoffset", 0), 0.0) / (25.0 if quirks and quirks.horizontal_head_unit == "codes" else 1.0),
        fullscreen=int(parse_si(sm.get("fullscreen", 0), 0)),
        datalen=int(parse_si(sm.get("datalen", 0), 0)),
        slowmove=int(parse_si(sm.get("slowmove", -1), -1)),
        samplerate=(parse_si(sr, 0.0) or None) if sr is not None else None,
        acq_type=str(sm.get("type", "sample")),
        depmem=str(sm.get("depmem", "")),
        datatype=str(j.get("datatype", "screen")),
        runstatus=str(j.get("runstatus", "")),
        trig=j.get("trig", {}),
        channels=chans, raw=j)


# ------------------------------------------------------------------------------ samples
def decode_codes(raw: bytes, n_points: Optional[int], q: Quirks = Quirks()) -> np.ndarray:
    """Raw CH<x>? payload -> int codes (not yet offset-corrected). Returns int32 array."""
    fmt = q.sample_format
    if n_points is not None:
        if isinstance(n_points, bool) or not isinstance(n_points, int) or n_points < 1:
            raise ValueError('Invalid expected sample count')
        expected = (n_points, 2*n_points) if fmt == 'auto' else ((2*n_points,) if fmt == 'int16le' else (n_points,))
        if len(raw) not in expected:
            raise ValueError(f'Sample payload length {len(raw)} does not match expected {expected}')
    if fmt == 'int16le' and len(raw) % 2:
        raise ValueError('Odd byte count for int16 samples')
    if fmt == "auto":
        if n_points and len(raw) >= 2 * n_points:
            fmt = "int16le"
        elif n_points and len(raw) >= n_points:
            fmt = "int8"
        else:
            fmt = "int16le" if len(raw) % 2 == 0 else "int8"
    if fmt == "int16le":
        n = len(raw) // 2 if not n_points else min(n_points, len(raw) // 2)
        codes = np.frombuffer(raw, dtype="<i2", count=n).astype(np.int32)
        # jar takes only the low byte; if a firmware ever uses the high byte the two disagree -> warn once
        lo = np.frombuffer(raw, dtype=np.int8, count=2 * n)[0::2].astype(np.int32)
        if not np.array_equal(codes, lo):
            log.warning("int16 samples exceed 8-bit range (max |%d|): using full int16 value", int(np.abs(codes).max()))
        return codes
    n = len(raw) if not n_points else min(n_points, len(raw))
    return np.frombuffer(raw, dtype=np.int8, count=n).astype(np.int32)


def codes_to_volts(codes: np.ndarray, ch: ChannelHead, q: Quirks = Quirks()) -> np.ndarray:
    v = (codes.astype(np.float64) - ch.offset_codes(q)) * ch.volts_per_code(q)
    return -v if ch.inverse else v


@dataclass
class Trace:
    name: str
    volts: np.ndarray
    codes: np.ndarray
    head: ChannelHead
    clipped_hi: int = 0
    clipped_lo: int = 0


@dataclass
class Frame:
    """One acquisition as delivered to the UI/recorder."""
    head: ScreenHead
    traces: dict[str, Trace]
    dt: float                      # s between points
    t0: float                      # s of first point relative to trigger (0 at screen centre - hoffset)
    timestamp: float = field(default_factory=time.time)
    raw_blocks: dict[str, bytes] = field(default_factory=dict)   # kept for --probe / diagnostics

    @property
    def time_axis(self) -> np.ndarray:
        n = max((len(t.volts) for t in self.traces.values()), default=0)
        return self.t0 + np.arange(n) * self.dt


def build_frame(head: ScreenHead, blocks: dict[str, bytes], q: Quirks = Quirks()) -> Frame:
    traces: dict[str, Trace] = {}
    for name, raw in blocks.items():
        ch = head.channel(int(re.sub(r"\D", "", name) or 0))
        if ch is None:
            log.warning("block %s without channel head; skipped", name)
            continue
        codes = decode_codes(raw, head.datalen or None, q)
        if q.paired_screen_bytes and head.datatype.lower() == 'screen' and len(raw) == head.datalen:
            if len(codes) % 2:
                raise ValueError('HDS paired screen payload must have an even number of bytes')
            # Exact vendor RapidDataImport.readData behavior; keep raw_blocks unchanged.
            codes = np.repeat(codes[::2], 2)
        rel = codes - ch.offset_codes(q)
        traces[name] = Trace(name, codes_to_volts(codes, ch, q), codes, ch,
                             int((rel > CLIP_HI).sum()), int((rel < CLIP_LO).sum()))
    dt = head.dt(q)
    n = max((len(t.volts) for t in traces.values()), default=head.datalen)
    t0 = -(n / 2) * dt - head.hoffset * head.timebase
    return Frame(head, traces, dt, t0, raw_blocks=blocks)
