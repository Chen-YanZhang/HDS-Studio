"""Windows launch geometry: maximize only a newly opened, matching application window."""
from __future__ import annotations
import ctypes
from ctypes import wintypes
import logging
import os
import threading
import time

log = logging.getLogger(__name__)


def _windows() -> list[tuple[int, str, int]]:
    """Enumerate visible top-level windows, preserving pointer-sized HWND values."""
    if os.name != 'nt':
        return []
    user = ctypes.WinDLL('user32', use_last_error=True)
    user.IsWindowVisible.argtypes = [wintypes.HWND]
    user.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    user.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    user.EnumWindows.argtypes = [callback_type, wintypes.LPARAM]
    rows = []
    @callback_type
    def collect(hwnd, _):
        if user.IsWindowVisible(hwnd):
            length = user.GetWindowTextLengthW(hwnd)
            text = ctypes.create_unicode_buffer(length + 1)
            user.GetWindowTextW(hwnd, text, length + 1)
            pid = wintypes.DWORD()
            user.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            rows.append((int(hwnd), text.value, pid.value))
        return True
    user.EnumWindows(collect, 0)
    return rows


def window_snapshot() -> set[int]:
    """Capture handles before launching; existing windows are never touched."""
    return {hwnd for hwnd, _, _ in _windows()}


def _process_path(pid: int) -> str:
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    handle = kernel.OpenProcess(0x1000, False, pid)
    if not handle:
        return ''
    try:
        size = wintypes.DWORD(32768)
        buf = ctypes.create_unicode_buffer(size.value)
        return buf.value if kernel.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)) else ''
    finally:
        kernel.CloseHandle(handle)


def maximize_new_window(before: set[int], executable: str, title: str = 'HDS Studio', timeout: float = 20.0, on_closed=None) -> bool:
    """Wait for exact title + executable on a NEW handle, maximize and verify IsZoomed.

    Does not change monitor, DPI, system settings, other windows, or persistent window styles.
    A user may restore/resize normally after the one-time startup operation.
    """
    if os.name != 'nt':
        return False
    user = ctypes.WinDLL('user32', use_last_error=True)
    user.ShowWindowAsync.argtypes = [wintypes.HWND, ctypes.c_int]
    user.IsZoomed.argtypes = [wintypes.HWND]
    deadline = time.monotonic() + timeout
    expected = os.path.normcase(os.path.abspath(executable))
    while time.monotonic() < deadline:
        for hwnd, text, pid in _windows():
            if hwnd in before or text.strip() != title:
                continue
            if os.path.normcase(_process_path(pid)) != expected:
                continue
            user.ShowWindowAsync(hwnd, 3)  # SW_MAXIMIZE, respects current monitor work area
            time.sleep(.15)
            if user.IsZoomed(hwnd):
                log.info('Verified maximized application window: hwnd=%s title=%s', hwnd, title)
                if on_closed is not None:
                    user.IsWindow.argtypes = [wintypes.HWND]
                    # Track this exact handle+PID, never browser process lifetime (Edge reuses processes).
                    while user.IsWindow(hwnd):
                        current_pid = wintypes.DWORD()
                        user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
                        user.GetWindowThreadProcessId(hwnd, ctypes.byref(current_pid))
                        if current_pid.value != pid:
                            break
                        time.sleep(.3)
                    log.info('Application window closed; requesting backend cleanup')
                    on_closed()
                return True
        time.sleep(.15)
    log.warning('No new matching window could be maximized within %.1fs; existing windows were not modified', timeout)
    return False


def maximize_after_launch(before: set[int], executable: str, on_closed=None) -> None:
    """Non-blocking one-time startup check, independent of the acquisition loop."""
    if os.name == 'nt':
        threading.Thread(target=maximize_new_window, args=(before, executable), kwargs={'on_closed': on_closed}, name='hds-window-fit', daemon=True).start()
