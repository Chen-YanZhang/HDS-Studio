"""Device and firmware capability profiles for OWON HDS200 series."""
from __future__ import annotations

import dataclasses
from dataclasses import dataclass, field
from typing import Optional

from .protocol import Idn, Quirks


@dataclass
class DeviceProfile:
    """Centralized capability flags and protocol quirks for a device/firmware."""

    name: str
    offset_command_unit: str = "unknown"
    horizontal_head_unit: str = "div"
    paired_screen_bytes: bool = False
    offset_div_round_bias: float = 0.0
    native_auto: bool = False
    hardware_run_stop: bool = False
    single_rearm: bool = False
    acquire_average: bool = False
    dmm_range_control: bool = False
    dmm_rel_control: bool = False
    dmm_auto_aliases_range: bool = False
    has_awg: bool = False
    reasons: dict[str, dict[str, str]] = field(default_factory=dict)

    def apply_quirks(self, q: Quirks) -> None:
        """Apply protocol-level unit and byte-layout quirks onto a Quirks instance."""
        q.offset_command_unit = self.offset_command_unit
        q.horizontal_head_unit = self.horizontal_head_unit
        q.paired_screen_bytes = self.paired_screen_bytes
        q.offset_div_round_bias = self.offset_div_round_bias

    def to_dict(self) -> dict:
        """Return a JSON-serializable capability dictionary for clients."""
        return dataclasses.asdict(self)


def resolve_profile(idn: Optional[Idn], transport_name: str = "") -> DeviceProfile:
    """Resolve verified capabilities and protocol quirks from transport and *IDN?."""
    if transport_name == "sim":
        return DeviceProfile(
            name="sim",
            offset_command_unit="codes",
            horizontal_head_unit="div",
            paired_screen_bytes=False,
            offset_div_round_bias=0.0,
            native_auto=True,
            hardware_run_stop=True,
            single_rearm=True,
            acquire_average=True,
            dmm_range_control=False,
            dmm_rel_control=False,
            dmm_auto_aliases_range=False,
            has_awg=bool(idn and idn.has_awg),
            reasons={
                "dmm_range_control": {
                    "zh": "远程切档尚未验证有效，请使用机身按键",
                    "en": "Remote range switching is not verified. Use the instrument key.",
                },
                "dmm_rel_control": {
                    "zh": "量程/REL 回读尚未实现",
                    "en": "Range and REL readback not implemented",
                },
            },
        )

    if idn and idn.model.upper() == "HDS242" and idn.firmware.upper() == "V6.1.0":
        return DeviceProfile(
            name="HDS242-V6.1.0",
            offset_command_unit="div",
            horizontal_head_unit="codes",
            paired_screen_bytes=True,
            offset_div_round_bias=0.01,
            native_auto=True,
            hardware_run_stop=False,
            single_rearm=False,
            acquire_average=False,
            dmm_range_control=False,
            dmm_rel_control=False,
            dmm_auto_aliases_range=True,
            has_awg=False,
            reasons={
                "hardware_run_stop": {
                    "zh": "HDS242 当前固件未验证远程启停，请使用本机冻结或机身按键",
                    "en": "Remote run/stop unverified on HDS242 firmware; use PC view freeze or instrument key",
                },
                "single_rearm": {
                    "zh": "尚未完成真机验证",
                    "en": "Not verified on the physical device",
                },
                "acquire_average": {
                    "zh": "HDS242 当前固件不可用",
                    "en": "Unavailable on HDS242 current firmware",
                },
                "dmm_range_control": {
                    "zh": "HDS242无法使用",
                    "en": "Unavailable for HDS242 in this app",
                },
                "dmm_rel_control": {
                    "zh": "量程/REL 回读尚未实现",
                    "en": "Range and REL readback not implemented",
                },
            },
        )

    name = f"{idn.model}-{idn.firmware}".strip("-") if idn and idn.model else "generic-hds200"
    return DeviceProfile(
        name=name,
        offset_command_unit="unknown",
        horizontal_head_unit="div",
        paired_screen_bytes=False,
        offset_div_round_bias=0.0,
        native_auto=False,
        hardware_run_stop=False,
        single_rearm=False,
        acquire_average=False,
        dmm_range_control=False,
        dmm_rel_control=False,
        dmm_auto_aliases_range=False,
        has_awg=bool(idn and idn.has_awg),
        reasons={
            "native_auto": {
                "zh": "当前型号 / 固件待验证",
                "en": "Native AUTO not verified for this device",
            },
            "hardware_run_stop": {
                "zh": "当前型号 / 固件待验证",
                "en": "Current model / firmware not verified",
            },
            "single_rearm": {
                "zh": "当前型号 / 固件待验证",
                "en": "Current model / firmware not verified",
            },
            "acquire_average": {
                "zh": "当前型号 / 固件待验证",
                "en": "Current model / firmware not verified",
            },
            "dmm_range_control": {
                "zh": "当前型号待验证",
                "en": "Current model not verified",
            },
            "dmm_rel_control": {
                "zh": "当前型号待验证",
                "en": "Current model not verified",
            },
        },
    )
