"""HDS200 driver: everything the UI/recorder needs, one method per capability.

Command sources: [M] manual "HDS200 Series SCPI Protocol"; [J] OWON PC app (decompiled);
[?] unverified on hardware (see protocol.Quirks and `python -m hdsstudio --probe`).
"""
from __future__ import annotations

import logging
import math
import struct
import time
from typing import Iterable, Optional

from .profiles import resolve_profile
from .protocol import (ACQ_MODES, COUPLINGS, MEAS_ITEMS, MEM_DEPTHS, PROBES, SLOPES, SWEEPS, TIMEBASES, VDIV_1X, Y_DIVS,
                       Frame, Idn, Quirks, ScreenHead, build_frame, fmt_si, parse_head, parse_si)
from .scpi import ScpiClient, ScpiError
from .transport import Transport

log = logging.getLogger(__name__)


def _f32(x: float) -> float:
    """Round a Python float to IEEE-754 single precision."""
    return struct.unpack("<f", struct.pack("<f", x))[0]


def _pick(value: str, allowed: Iterable[str]) -> str:
    """Case-insensitive match against the device's discrete list; returns the canonical spelling."""
    v = value.strip().lower()
    for a in allowed:
        if a.lower() == v or a.lower().replace(".0", "") == v.replace(".0", ""):
            return a
    raise ValueError(f"{value!r} not in {list(allowed)}")


def _nearest(value: float, allowed: Iterable[str]) -> str:
    return min(allowed, key=lambda s: abs(parse_si(s) - value))


class HDS200:
    """Stateless command wrapper + capture(). All methods are thread-safe via ScpiClient.lock."""

    def __init__(self, transport: Transport, quirks: Optional[Quirks] = None, trace: bool = False):
        self.scpi = ScpiClient(transport, trace=trace)
        self.q = quirks or Quirks()
        self.idn: Optional[Idn] = None
        self.last_head: Optional[ScreenHead] = None
        self.profile = resolve_profile(None, getattr(transport, "name", ""))
        if getattr(transport, "name", "") == "sim":
            self.profile.apply_quirks(self.q)

    # ------------------------------------------------------------------ identity
    def identify(self) -> Idn:
        txt = self.scpi.query("*IDN?")                                                      # [M]
        if "," not in txt:
            raise ScpiError(f"*IDN? returned {txt!r}")
        self.idn = Idn.parse(txt)
        self.profile = resolve_profile(self.idn, getattr(self.scpi.t, "name", ""))
        self.profile.apply_quirks(self.q)
        log.info("connected: %s", self.idn.raw)
        return self.idn

    @property
    def n_channels(self) -> int:
        return self.idn.channels if self.idn else 2

    def connect(self) -> Idn:
        """identify() + autodetect(): the normal entry point. Plug in and go."""
        idn = self.identify()
        self.autodetect()
        return idn

    def autodetect(self) -> dict:
        """Settle the hardware-unverified Quirks from live evidence (read-only, ~4 exchanges).
        Falls back to the manual's defaults when evidence is missing; everything is logged."""
        found: dict = {}
        # 1) slope keyword: manual text says EDGe, manual example says SLOPe -> ask both
        for kw in ("EDGe", "SLOPe"):
            r = self.scpi.query(f":TRIGger:SINGle:{kw}?").upper()
            if r in ("RISE", "FALL", "RISING", "FALLING"):
                found.setdefault("slope_keyword", kw)
        if "slope_keyword" in found:
            self.q.slope_keyword = found["slope_keyword"]
        # 2) sample format + 3) time axis + 4) offset unit, from one HEAD + one channel block
        try:
            head = self.read_head()
            ch = next((c for c in head.channels if c.display), head.channels[0] if head.channels else None)
            if ch is not None and head.datalen:
                raw = self.read_channel_raw(ch.index)
                ratio = len(raw) / head.datalen
                found["bytes_per_point"] = round(ratio, 2)
                self.q.sample_format = "int16le" if ratio >= 1.9 else "int8" if ratio >= 0.9 else self.q.sample_format
            if head.samplerate:
                dt_fs, dt_sr = head.timebase * 12 / max(head.fullscreen, 1), 1 / head.samplerate
                found["dt_fullscreen"], found["dt_samplerate"] = dt_fs, dt_sr
                if abs(dt_fs - dt_sr) / dt_sr > 0.05:
                    log.warning("time axis ambiguity: fullscreen-based dt=%.3e vs samplerate-based dt=%.3e (using %s)",
                                dt_fs, dt_sr, self.q.time_axis)
            if any(abs(c.offset) > Y_DIVS for c in head.channels):
                self.q.offset_unit = "codes"          # > 8 "div" is impossible on an 8-div screen -> they are codes
                found["offset_unit"] = "codes"
        except ScpiError as e:
            log.warning("autodetect: waveform probe skipped (%s)", e)
        found["quirks"] = self.q.__dict__.copy()
        self.detected = found
        log.info("autodetect: %s", found)
        return found

    # ------------------------------------------------------------------ waveform
    def read_head(self) -> ScreenHead:
        self.last_head = parse_head(self.scpi.query_block_text(":DATa:WAVe:SCReen:HEAD?"), self.q)   # [M]
        return self.last_head

    def read_channel_raw(self, n: int) -> bytes:
        return self.scpi.query_block(f":DATa:WAVe:SCReen:CH{n}?")                            # [M]

    def capture(self, channels: Optional[Iterable[int]] = None) -> Frame:
        """HEAD? then CH<n>? for every displayed channel -> Frame (volts, time axis)."""
        with self.scpi.lock:
            head = self.read_head()
            wanted = set(channels) if channels else {c.index for c in head.channels if c.display}
            blocks = {f"CH{n}": self.read_channel_raw(n) for n in sorted(wanted)}
            return build_frame(head, blocks, self.q)

    def deep_memory_head(self) -> ScreenHead:
        return parse_head(self.scpi.query_block_text(":DATA:WAVE:DEPMEM:HEAD?"), self.q)              # [J]

    def deep_memory_all(self) -> bytes:
        """Raw deep-memory dump (all channels). Layout to be mapped on hardware."""      # [J][?]
        return self.scpi.query_block(":DATA:WAVE:DEPMEM:All?", long=True)

    def screenshot_bmp(self) -> bytes:
        return self.scpi.query_block(":DATA:WAVE:SCREEN:BMP?", long=True)                   # [J]

    # ------------------------------------------------------------------ run control
    def set_running_verified(self, running: bool) -> dict:
        """Send one vendor command and require independent state readback.

        No automatic alternative-command probing on real hardware.
        """
        with self.scpi.lock:
            command = ':RUNning RUN' if running else ':RUNning STOP'
            self.scpi.write(command)
            states = []
            for _ in range(3):
                time.sleep(0.15)
                state = self.scpi.query(':TRIGger:STATus?', timeout=0.6).strip().upper()
                states.append(state)
                matched = state in ('AUTO', 'READY', 'TRIG', 'SCAN') if running else state == 'STOP'
                if matched:
                    return {'confirmed': True, 'running': running, 'status': state}
            raise ScpiError(f"Run/Stop not confirmed: sent {command!r}, state replies {states!r}. Use the instrument Run/Stop key.")

    def run(self) -> dict:
        return self.set_running_verified(True)

    def stop(self) -> dict:
        return self.set_running_verified(False)

    def autoset(self) -> None: self.scpi.write(":AUTOset ON")                                      # [J]
    def trigger_status(self) -> str: return self.scpi.query(":TRIGger:STATus?").upper()     # [M] AUTO/READY/TRIG/SCAN/STOP

    # ------------------------------------------------------------------ horizontal / acquire
    def set_timebase(self, s_per_div: float | str) -> str:
        v = _pick(s_per_div, TIMEBASES) if isinstance(s_per_div, str) else _nearest(s_per_div, TIMEBASES)
        self.scpi.write(f":HORIzontal:SCALe {v}")                                            # [M]
        return v

    def get_timebase(self) -> float: return parse_si(self.scpi.query(":HORIzontal:SCALe?"))
    def set_h_offset(self, divs: int) -> None: self.scpi.write(f":HORIzontal:OFFSet {int(divs)}")  # [M] unit: div
    def get_h_offset(self) -> float: return parse_si(self.scpi.query(":HORIzontal:OFFSet?"))
    def set_acquire_mode(self, mode: str) -> None: self.scpi.write(f":ACQuire:MODe {_pick(mode, ACQ_MODES)}")  # [M]
    def set_average(self, n: int) -> None: self.scpi.write(f":ACQUire:average:num {int(n)}")  # [J][?]
    def set_mem_depth(self, depth: str) -> None: self.scpi.write(f":ACQuire:DEPMem {_pick(depth, MEM_DEPTHS)}")  # [M]
    def get_mem_depth(self) -> str: return self.scpi.query(":ACQuire:DEPMem?")

    # ------------------------------------------------------------------ channels  (":CH<n>:", NOT ":CHANnel")
    def set_display(self, n: int, on: bool) -> None: self.scpi.write(f":CH{n}:DISPlay {'ON' if on else 'OFF'}")   # [M]
    def set_coupling(self, n: int, c: str) -> None: self.scpi.write(f":CH{n}:COUPling {_pick(c, COUPLINGS)}")     # [M]
    def set_probe(self, n: int, p: str | float) -> None:
        p = p if isinstance(p, str) else f"{int(p)}X"
        self.scpi.write(f":CH{n}:PROBe {_pick(p, PROBES)}")                                                        # [M]

    def set_scale(self, n: int, v_per_div: float | str, probe: float = 1.0) -> str:
        """Vertical scale as DISPLAYED (probe included). Manual p9: list shifts with probe ratio."""
        if isinstance(v_per_div, str):
            v = v_per_div
        else:
            base = _nearest(v_per_div / probe, VDIV_1X)
            v = fmt_si(parse_si(base) * probe, "V")
        self.scpi.write(f":CH{n}:SCALe {v}")                                                                        # [M]
        return v

    def get_scale(self, n: int) -> float: return parse_si(self.scpi.query(f":CH{n}:SCALe?"))
    def set_offset(self, n: int, value: int) -> None:
        """Public value is internal display codes (25/div); convert to verified device units."""
        if n not in (1, 2) or not math.isfinite(value):
            raise ValueError("Invalid channel or offset")
        codes = int(round(value))
        if abs(codes) > 200:
            raise ValueError("Offset exceeds conservative +/-8 div software limit")
        unit = self.q.offset_command_unit
        if unit == "unknown":
            raise ValueError("Device offset command units are unverified; use the instrument controls")
        if unit == "div":
            number = codes / 25.0
            if codes != 0 and self.q.offset_div_round_bias:
                f32_prod = _f32(_f32(number) * 25.0)
                if int(number * 25.0) != codes or int(f32_prod) != codes:
                    number += math.copysign(self.q.offset_div_round_bias, codes)
            formatted = "0" if codes == 0 else (f"{number:.4f}".rstrip("0").rstrip(".") or "0")
        else:
            formatted = f"{codes:g}"
        self.scpi.write(f":CH{n}:OFFSet {formatted}")

    def get_offset(self, n: int) -> float:
        """Return the raw command-query value without losing fractional divisions."""
        return parse_si(self.scpi.query(f":CH{n}:OFFSet?"))
    def set_invert(self, n: int, on: bool) -> None: self.scpi.write(f":CH{n}:INVERSE {'ON' if on else 'OFF'}")     # [J]

    # ------------------------------------------------------------------ trigger (single edge)
    def set_trigger_source(self, n: int) -> None: self.scpi.write(f":TRIGger:SINGle:SOURce CH{n}")                # [M]
    def set_trigger_coupling(self, c: str) -> None: self.scpi.write(f":TRIGger:SINGle:COUPling {_pick(c, ['DC', 'AC'])}")  # [M]
    def set_trigger_slope(self, slope: str) -> None:
        self.scpi.write(f":TRIGger:SINGle:{self.q.slope_keyword} {_pick(slope, SLOPES)}")                            # [M][?] EDGe vs SLOPe
    def set_trigger_level(self, volts: float) -> None:
        self.scpi.write(f":TRIGger:SINGle:EDGe:LEVel {fmt_si(volts, 'V').lower()}")                                  # [M] e.g. 25mv
    def get_trigger_level(self) -> float: return parse_si(self.scpi.query(":TRIGger:SINGle:EDGe:LEVel?"))
    def set_trigger_sweep(self, mode: str) -> None: self.scpi.write(f":TRIGger:SINGle:SWEep {_pick(mode, SWEEPS)}")  # [M]
    def set_trigger_channel(self, n: int, slope: str, volts: float) -> None:
        """Atomically switch trigger source and apply its stored slope and level."""
        with self.scpi.lock:
            self.set_trigger_source(n)
            self.set_trigger_slope(slope)
            self.set_trigger_level(volts)
    def single(self) -> None: self.set_trigger_sweep("SINGle")

    # ------------------------------------------------------------------ device-side measurements
    def measure(self, n: int, item: str) -> str:
        return self.scpi.query(f":MEASurement:CH{n}:{_pick(item, MEAS_ITEMS)}?")                                    # [M]
    def set_measure_display(self, on: bool) -> None: self.scpi.write(f":MEASurement:DISPlay {'ON' if on else 'OFF'}")  # [M]

    # ------------------------------------------------------------------ multimeter
    def dmm_configure(self, func: str) -> None:
        """Set only recognized meter functions; no silent DC fallback for bad input."""
        modes = {"VOLTAGE:DC": ":DMM:CONFigure:VOLTage DC", "VOLTAGE:AC": ":DMM:CONFigure:VOLTage AC",
                 "CURRENT:DC": ":DMM:CONFigure:CURRent DC", "CURRENT:AC": ":DMM:CONFigure:CURRent AC",
                 "RESISTANCE": ":DMM:CONFigure RESistance", "DIODE": ":DMM:CONFigure DIODe",
                 "CONTINUITY": ":DMM:CONFigure CONTinuity", "CAPACITANCE": ":DMM:CONFigure CAPacitance"}
        if func.upper() not in modes:
            raise ValueError("Unsupported DMM function: " + func)
        self.scpi.write(modes[func.upper()])

    def dmm_snapshot(self, function: Optional[str] = None) -> dict:
        """Read configuration and value in one serialized exchange, optionally after setting."""
        with self.scpi.lock:
            if function is not None:
                self.dmm_configure(function)
            configuration = self.dmm_configure_query()
            invalid = lambda value: not value.strip() or value.strip().lower().startswith(('error', 'err'))
            queries = []
            if invalid(configuration):
                # HDS242 V6.1.0: generic query returns 'error' in DCV mode;
                # the voltage-specific query returns 'DCV'. Queries only, no mode changes.
                candidates = [':DMM:CONFigure:VOLTage?', ':DMM:CONFigure:CURRent?']
                if function and function.upper().startswith('CURR'):
                    candidates.reverse()
                for command in candidates:
                    answer = self.scpi.query(command, timeout=0.6)
                    queries.append({'command': command, 'reply': answer})
                    if not invalid(answer):
                        configuration = answer
                        break
            reading = self.dmm_read()
            result = {'configuration': configuration, 'reading': reading, 'mode_queries': queries}
            # HDS242 V6 AUTO? aliases RANGE?: never treat a range string as a boolean.
            if getattr(self, 'profile', None) and self.profile.dmm_auto_aliases_range:
                now = time.monotonic()
                cached = getattr(self, '_dmm_range_cache', None)
                if function is not None or cached is None or now - cached[0] >= 2:
                    answer = self.scpi.query(':DMM:RANGE?', timeout=0.6).strip()
                    cached = (time.monotonic(), answer)
                    self._dmm_range_cache = cached
                result['range'] = cached[1] if cached[1] and not invalid(cached[1]) else None
                result['auto_range'] = None
                result['range_control_verified'] = False
            return result

    def dmm_configure_query(self) -> str: return self.scpi.query(":DMM:CONFigure?")
    def dmm_rel(self, on: bool) -> None: self.scpi.write(f":DMM:REL {'ON' if on else 'OFF'}")                        # [M]
    def dmm_range(self, r: str = "ON") -> None: self.scpi.write(f":DMM:RANGE {_pick(r, ['ON', 'mV', 'V'])}")           # [M] ON = next range
    def dmm_auto(self) -> None: self.scpi.write(":DMM:AUTO ON")                                                     # [M]
    def dmm_read(self) -> str: return self.scpi.query(":DMM:MEAS?")                                                 # [M]

    # ------------------------------------------------------------------ raw
    def raw(self, cmd: str, block: bool = False) -> str | bytes:
        """SCPI console: '?' queries get a reply, others are fire-and-forget."""
        if block:
            return self.scpi.query_block(cmd, long=True)
        if cmd.strip().endswith("?"):
            return self.scpi.query(cmd)
        self.scpi.write(cmd)
        return ""

    def close(self) -> None:
        self.scpi.close()


class Acquirer:
    """Polling loop: capture frames as fast as the scope allows and hand them to callbacks.
    Runs in its own thread; UI commands interleave safely through the SCPI lock."""

    def __init__(self, dev: HDS200, on_frame, on_error=None, min_interval: float = 0.0):
        import threading
        self.dev, self.on_frame, self.on_error, self.min_interval = dev, on_frame, on_error, min_interval
        self._stop = threading.Event()
        self._cond = threading.Condition()
        self._thread: Optional[threading.Thread] = None
        self.fps = 0.0
        self.frames = 0

    def start(self) -> None:
        import threading
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, name="hds-acquire", daemon=True)
        self._thread.start()

    def set_min_interval(self, interval: float) -> None:
        with self._cond:
            self.min_interval = max(0.0, float(interval))
            self._cond.notify_all()

    def stop(self, wait: bool = True) -> None:
        self._stop.set()
        with self._cond:
            self._cond.notify_all()
        if wait and self._thread:
            self._thread.join(timeout=5)

    def _run(self) -> None:
        t_last, n = time.monotonic(), 0
        while not self._stop.is_set():
            t0 = time.monotonic()
            try:
                frame = self.dev.capture()
                self.frames += 1
                self.on_frame(frame)
            except ScpiError as e:
                log.warning("capture failed: %s", e)
                if self.on_error:
                    self.on_error(e)
                time.sleep(0.2)
                continue
            except Exception as e:  # transport died etc.
                log.error("acquisition stopped: %s", e)
                if self.on_error:
                    self.on_error(e)
                return
            n += 1
            if time.monotonic() - t_last >= 1.0:
                self.fps, n, t_last = n / (time.monotonic() - t_last), 0, time.monotonic()
            with self._cond:
                while not self._stop.is_set():
                    target = max(0.01, self.min_interval)
                    remaining = target - (time.monotonic() - t0)
                    if remaining <= 0:
                        break
                    self._cond.wait(timeout=remaining)
