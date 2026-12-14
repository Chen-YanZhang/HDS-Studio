"""SCPI framing on top of a Transport.

Facts (OWON app, RapidCommunication/CommJob):
  * commands are sent as ASCII terminated with "\\r\\n"
  * bulk replies (HEAD?, CH<x>?, BMP?, DEPMEM...) start with a 4-byte little-endian payload
    length; the first USB read already contains the start of the payload; keep reading until
    length+4 bytes arrived; tolerate up to 3 empty reads before giving up
  * plain queries (*IDN?, :CH1:SCALe? ...) return a short ASCII string
"""
from __future__ import annotations

import logging
import struct
import threading
import time
from typing import Optional

from .transport import BUF_SIZE, DEFAULT_TIMEOUT, LONG_TIMEOUT, Transport, TransportError

log = logging.getLogger(__name__)

MAX_BLOCK = 160_000_000  # jar: "too long" guard (1.6e8)


class ScpiError(IOError):
    pass


class ScpiClient:
    def __init__(self, transport: Transport, terminator: str = "\r\n", trace: bool = False):
        self.t = transport
        self.terminator = terminator
        self.trace = trace                  # log every exchange (used by --probe)
        self.lock = threading.RLock()       # one exchange at a time (acquisition loop vs UI commands)
        self._dirty = True
        self.stats = {"writes": 0, "bytes_in": 0, "timeouts": 0, "errors": 0}

    # ------------------------------------------------------------------ low level
    def write(self, cmd: str) -> None:
        data = (cmd.rstrip("\r\n") + self.terminator).encode("ascii")
        with self.lock:
            if self.trace:
                log.info("TX %r", cmd)
            try:
                written = self.t.write(data)
            except Exception:
                self._dirty = True
                raise
            if written != len(data):
                self._dirty = True
                raise ScpiError(f"Incomplete SCPI write: {written}/{len(data)} bytes")
            self.stats["writes"] += 1

    def _read_until_quiet(self, timeout: float, idle: float = 0.08) -> bytes:
        """For text replies of unknown length: read until a newline or a short idle gap."""
        buf = bytearray()
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            chunk = self.t.read(BUF_SIZE, idle if buf else min(timeout, deadline - time.monotonic()))
            if chunk:
                buf += chunk
                if buf.endswith((b"\n", b"\r")):
                    break
            elif buf:
                break
        return bytes(buf)

    # ------------------------------------------------------------------ public
    def query(self, cmd: str, timeout: float = DEFAULT_TIMEOUT) -> str:
        """Text query. Returns the reply stripped of whitespace/NULs; '' on timeout."""
        with self.lock:
            if self._dirty:
                self.t.flush_input()
                self._dirty = False
            try:
                self.write(cmd)
                raw = self._read_until_quiet(timeout)
            except Exception:
                self._dirty = True
                raise
        self.stats["bytes_in"] += len(raw)
        if not raw:
            self.stats["timeouts"] += 1
            self._dirty = True
        # HDS242 V6 stores DMM resistance units as GB2312 A6 B8 (Omega).
        # Normalize only this documented DMM unit; leave waveform bytes untouched.
        if cmd.strip().upper().startswith(':DMM:'):
            raw = raw.replace(bytes.fromhex('a6b8'), chr(0x03a9).encode('utf-8'))
        text = raw.decode("utf-8", "replace").strip("\0 \r\n\t")
        if self.trace:
            log.info("RX %r", text if len(text) < 300 else text[:300] + "...")
        return text

    def query_block(self, cmd: str, timeout: float = DEFAULT_TIMEOUT, long: bool = False) -> bytes:
        """Length-prefixed binary query. Returns the payload (prefix removed)."""
        tmo = LONG_TIMEOUT if long else timeout
        with self.lock:
            if self._dirty:
                self.t.flush_input()
                self._dirty = False
            try:
                self.write(cmd)
                buf = bytearray()
                deadline = time.monotonic() + tmo
                # 1) header (+ whatever payload came with it)
                while len(buf) < 4:
                    chunk = self.t.read(BUF_SIZE, max(0.05, deadline - time.monotonic()))
                    if not chunk:
                        if time.monotonic() >= deadline:
                            self.stats["timeouts"] += 1
                            raise ScpiError(f"{cmd}: timeout waiting for length prefix ({len(buf)} bytes)")
                        continue
                    buf += chunk
                # A device/simulator may return plain ASCII ERR instead of a binary block.
                # Detect the complete textual prefix, rather than treating it as uint32 length.
                if bytes(buf[:4]) in (b"ERR ", b"ERR\r", b"ERR\n"):
                    self.stats["errors"] += 1
                    reply = bytes(buf[:256]).decode("ascii", "replace").strip()
                    raise ScpiError(f"{cmd}: instrument returned text error instead of waveform data: {reply!r}")
                (length,) = struct.unpack_from("<I", buf, 0)
                if length > MAX_BLOCK:
                    self.stats["errors"] += 1
                    raise ScpiError(f"{cmd}: implausible block length {length} (first bytes {bytes(buf[:8]).hex()})")
                total = length + 4
                # 2) body
                empties = 0
                while len(buf) < total:
                    if time.monotonic() >= deadline:
                        self.stats['timeouts'] += 1
                        raise ScpiError(f'{cmd}: block deadline exceeded ({len(buf)-4}/{length} bytes)')
                    chunk = self.t.read(min(BUF_SIZE, total - len(buf)), max(0.05, deadline - time.monotonic()))
                    if chunk:
                        buf += chunk
                        empties = 0
                        continue
                    empties += 1
                    if empties > 3 or time.monotonic() >= deadline:
                        self.stats["timeouts"] += 1
                        raise ScpiError(f"{cmd}: short block {len(buf)-4}/{length} bytes")
            except Exception:
                self._dirty = True
                raise
        self.stats["bytes_in"] += len(buf)
        if self.trace:
            log.info("RX block %d bytes, head %s", length, bytes(buf[4:20]).hex())
        if len(buf) > total:
            self._dirty = True
            log.debug("%s: %d trailing bytes dropped", cmd, len(buf) - total)
        return bytes(buf[4:total])

    def query_block_text(self, cmd: str, **kw) -> str:
        return self.query_block(cmd, **kw).decode("utf-8", "replace").strip("\0 \r\n\t")

    def close(self) -> None:
        self.t.close()
