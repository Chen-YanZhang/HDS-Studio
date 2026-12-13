"""Byte-level transports. All transports expose the same tiny interface so the SCPI layer
does not care whether the scope hangs off USB, LAN or a simulator.

USB facts (OWON PC app, IUSBProtocol): VID 0x5345, PID 0x1234, bulk endpoints, 16 KiB buffer,
2 s normal timeout, 20 s for deep-memory transfers.
"""
from __future__ import annotations

import logging
import socket
import threading
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Optional

log = logging.getLogger(__name__)

OWON_VID = 0x5345
OWON_PID = 0x1234
BUF_SIZE = 16384
DEFAULT_TIMEOUT = 2.0      # s  (jar RetryTimeout = 2000 ms)
LONG_TIMEOUT = 20.0        # s  (jar RetryTimeout2 = 20000 ms, deep memory)


class TransportError(IOError):
    """Any failure of the underlying pipe (device gone, timeout on write, ...)."""


class Transport(ABC):
    """A half-duplex byte pipe: write a request, read the reply in chunks."""

    name: str = "?"

    @abstractmethod
    def write(self, data: bytes) -> int: ...

    @abstractmethod
    def read(self, size: int = BUF_SIZE, timeout: float = DEFAULT_TIMEOUT) -> bytes:
        """Return 0..size bytes. Empty bytes == timeout (NOT an error, caller decides)."""

    def flush_input(self, timeout: float = 0.05) -> int:
        """Drain stale bytes left by an aborted previous exchange. Returns bytes dropped."""
        dropped = 0
        deadline = time.monotonic() + 1.0
        while time.monotonic() < deadline:
            chunk = self.read(BUF_SIZE, timeout)
            if not chunk:
                return dropped
            dropped += len(chunk)
            if dropped > 4 * 1024 * 1024:
                break
        raise TransportError("Input drain did not become idle; refusing to send another command")

    def close(self) -> None: ...

    def __enter__(self): return self
    def __exit__(self, *exc): self.close()


# ----------------------------------------------------------------------------- USB bulk
@dataclass
class UsbDeviceInfo:
    bus: int
    address: int
    vid: int
    pid: int
    manufacturer: str = ""
    product: str = ""
    serial: str = ""

    def __str__(self) -> str:
        return f"USB {self.vid:04x}:{self.pid:04x} bus{self.bus}/dev{self.address} {self.manufacturer} {self.product} {self.serial}".strip()


def _find_dll(names: tuple[str, ...]) -> Optional[str]:
    """Locate a libusb DLL: $HDS_LIBUSB, hdsstudio/lib/, next to the interpreter, cwd, then PATH."""
    import ctypes.util
    import os
    import sys
    here = os.path.dirname(os.path.abspath(__file__))
    dirs = [os.environ.get("HDS_LIBUSB", ""), os.path.join(here, "lib"), os.path.dirname(sys.executable), os.getcwd()]
    for d in dirs:
        for n in names:
            p = os.path.join(d, n) if d else ""
            if p and os.path.isfile(p):
                return p
    for n in names:
        p = ctypes.util.find_library(n.replace(".dll", ""))
        if p:
            return p
    return None


def _usb_backend():
    """libusb-1.0 first (WinUSB / libusbK / libusb0 drivers all work), then libusb-0.1
    (the libusb0.dll that ships with OWON's own driver package, bundled in hdsstudio/lib/)."""
    import usb.backend.libusb1 as b1
    import usb.backend.libusb0 as b0
    plans = ((b1, "libusb1", ("libusb-1.0.dll", "libusb-1.0.so.0", "libusb-1.0.dylib")),
             (b0, "libusb0", ("libusb0.dll", "libusb0_x86.dll", "libusb-0.1.so.4")))
    for mod, label, names in plans:
        path = _find_dll(names)
        try:
            be = mod.get_backend(find_library=(lambda _n, p=path: p) if path else None)
        except Exception as e:  # pragma: no cover
            log.debug("backend %s unavailable: %s", label, e)
            be = None
        if be is not None:
            log.info("pyusb backend: %s (%s)", label, path or "system")
            return be
    raise TransportError(
        "No libusb backend found. Expected hdsstudio/lib/libusb0.dll (OWON driver DLL) or libusb-1.0.dll on PATH; "
        "also make sure the scope is bound to the OWON (libusb0) or a WinUSB driver.")


def list_usb_devices(vid: int = OWON_VID, pid: int = OWON_PID) -> list[UsbDeviceInfo]:
    import usb.core
    import usb.util
    out: list[UsbDeviceInfo] = []
    for dev in usb.core.find(find_all=True, idVendor=vid, idProduct=pid, backend=_usb_backend()):
        info = UsbDeviceInfo(dev.bus or 0, dev.address or 0, dev.idVendor, dev.idProduct)
        for attr, idx in (("manufacturer", dev.iManufacturer), ("product", dev.iProduct), ("serial", dev.iSerialNumber)):
            try:
                if idx:
                    setattr(info, attr, usb.util.get_string(dev, idx) or "")
            except Exception:  # string descriptors are optional / may need privileges
                pass
        out.append(info)
    return out


class UsbBulkTransport(Transport):
    """Raw bulk IN/OUT, as the OWON app does it (ch.ntb.usb -> libusb-0.1).

    We deliberately do NOT call set_configuration()/clear_halt() unless `reset=True`:
    some OWON firmwares stop answering after those requests (reported for PDS; harmless
    to avoid on HDS)."""

    name = "usb"

    def __init__(self, vid: int = OWON_VID, pid: int = OWON_PID, serial: Optional[str] = None,
                 address: Optional[int] = None, reset: bool = False):
        import usb.core
        import usb.util
        self._usb, self._util = usb.core, usb.util
        be = _usb_backend()
        candidates = list(usb.core.find(find_all=True, idVendor=vid, idProduct=pid, backend=be))
        if address is not None:
            candidates = [d for d in candidates if d.address == address]
        if serial:
            candidates = [d for d in candidates if self._safe_serial(d) == serial]
        if not candidates:
            raise TransportError(f"No USB device {vid:04x}:{pid:04x} found (serial={serial}, address={address})")
        if len(candidates) > 1 and address is None and not serial:
            log.warning("%d OWON devices found, using the first; pass serial/address to pick one", len(candidates))
        self.dev = candidates[0]
        if reset:
            try:
                self.dev.set_configuration()
            except Exception as e:
                log.warning("set_configuration failed (continuing): %s", e)
        cfg = self.dev.get_active_configuration()
        intf = cfg[(0, 0)]
        self.intf_num = intf.bInterfaceNumber
        ep_out = self._util.find_descriptor(intf, custom_match=lambda e: self._util.endpoint_direction(e.bEndpointAddress) == self._util.ENDPOINT_OUT
                                                 and self._util.endpoint_type(e.bmAttributes) == self._util.ENDPOINT_TYPE_BULK)
        ep_in = self._util.find_descriptor(intf, custom_match=lambda e: self._util.endpoint_direction(e.bEndpointAddress) == self._util.ENDPOINT_IN
                                                and self._util.endpoint_type(e.bmAttributes) == self._util.ENDPOINT_TYPE_BULK)
        if ep_out is None or ep_in is None:
            raise TransportError("No bulk IN/OUT endpoint pair on interface 0")
        self.ep_out, self.ep_in = ep_out, ep_in
        self.max_packet = max(ep_in.wMaxPacketSize, 64)
        try:  # Windows (WinUSB/libusb0) usually does not need/allow this; Linux needs it if a kernel driver grabbed the device
            if self.dev.is_kernel_driver_active(self.intf_num):
                self.dev.detach_kernel_driver(self.intf_num)
        except Exception:
            pass
        try:
            self._util.claim_interface(self.dev, self.intf_num)
        except Exception as e:
            log.debug("claim_interface: %s (continuing)", e)
        log.info("USB open: ep_out=0x%02x ep_in=0x%02x maxpkt=%d", ep_out.bEndpointAddress, ep_in.bEndpointAddress, self.max_packet)

    def _safe_serial(self, d) -> str:
        try:
            return self._util.get_string(d, d.iSerialNumber) or ""
        except Exception:
            return ""

    def write(self, data: bytes) -> int:
        try:
            return self.ep_out.write(data, timeout=int(DEFAULT_TIMEOUT * 1000))
        except self._usb.USBError as e:
            raise TransportError(f"USB write failed: {e}") from e

    def read(self, size: int = BUF_SIZE, timeout: float = DEFAULT_TIMEOUT) -> bytes:
        try:
            return bytes(self.ep_in.read(size, timeout=int(timeout * 1000)))
        except self._usb.USBTimeoutError:
            return b""
        except self._usb.USBError as e:
            # libusb0 on Windows reports an ordinary idle read as generic USBError
            # with errno=None and '[_usb_reap_async] timeout error', not USBTimeoutError.
            message = str(e).lower()
            if getattr(e, "errno", None) in (110, 60) or "timed out" in message or ("libusb0" in message and "[_usb_reap_async] timeout error" in message):
                return b""
            raise TransportError(f"USB read failed: {e}") from e

    def close(self) -> None:
        try:
            self._util.release_interface(self.dev, self.intf_num)
            self._util.dispose_resources(self.dev)
        except Exception:
            pass


# ----------------------------------------------------------------------------- LAN
class LanTransport(Transport):
    """TCP socket, default port 3000 (OWON app pref 'Address=192.168.1.72:3000')."""

    name = "lan"

    def __init__(self, host: str, port: int = 3000, connect_timeout: float = 3.0):
        self.host, self.port = host, port
        try:
            self.sock = socket.create_connection((host, port), timeout=connect_timeout)
        except OSError as e:
            raise TransportError(f"LAN connect {host}:{port} failed: {e}") from e
        self.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        log.info("LAN open: %s:%d", host, port)

    def write(self, data: bytes) -> int:
        try:
            self.sock.sendall(data)
            return len(data)
        except OSError as e:
            raise TransportError(f"LAN write failed: {e}") from e

    def read(self, size: int = BUF_SIZE, timeout: float = DEFAULT_TIMEOUT) -> bytes:
        self.sock.settimeout(timeout)
        try:
            data = self.sock.recv(size)
        except socket.timeout:
            return b""
        except OSError as e:
            raise TransportError(f"LAN read failed: {e}") from e
        if data == b"":
            raise TransportError("LAN connection closed by scope")
        return data

    def close(self) -> None:
        try:
            self.sock.close()
        except OSError:
            pass


# ----------------------------------------------------------------------------- in-process
class LoopbackTransport(Transport):
    """Pairs with any object having `handle(request: bytes) -> bytes` (see sim.py).
    Replies are delivered in max_packet-sized chunks to exercise the real reassembly path."""

    name = "sim"

    def __init__(self, responder, max_packet: int = 512, latency: float = 0.0):
        self.responder, self.max_packet, self.latency = responder, max_packet, latency
        self._pending = bytearray()
        self._lock = threading.Lock()

    def write(self, data: bytes) -> int:
        with self._lock:
            self._pending += self.responder.handle(bytes(data))
        return len(data)

    def read(self, size: int = BUF_SIZE, timeout: float = DEFAULT_TIMEOUT) -> bytes:
        if self.latency:
            time.sleep(self.latency)
        with self._lock:
            n = min(size, self.max_packet, len(self._pending))
            chunk, self._pending = bytes(self._pending[:n]), self._pending[n:]
        return chunk
