"""Verified UI setters: one write followed by bounded, independent HEAD readback.

Never retries the write. Real hardware may acknowledge settings before the waveform
has settled; two unrecorded captures are discarded before a confirmed response.
"""
from __future__ import annotations
import math
import time
from typing import Any, Callable
from .protocol import TIMEBASES, VDIV_1X, parse_si
from .scpi import ScpiError


def _numeric(value: Any) -> float:
    value = float(value)
    if not math.isfinite(value):
        raise ValueError('Parameter must be finite')
    return value


def verified_control(dev, command: str, value: Any, channel: int, extra: dict, action: Callable, on_confirmed_frame=None) -> Any:
    """Run a setter atomically; the server sends errors instead of unconfirmed success.

    Simulated transport keeps legacy responses for existing UI/protocol tests. The
    caller controls dispatch; this function never generates speculative command names.
    """
    if getattr(dev.scpi.t, 'name', '') == 'sim':
        return action()
    if command == 'set_average':
        raise ValueError('Average mode is unverified for this instrument; no command was sent')
    if command == 'single':
        raise ValueError('Remote single-shot arming is unverified; no command was sent')
    if command in ('set_offset','set_scale','set_probe','set_display','set_coupling','set_invert','set_trigger_source','set_trigger_channel') and channel not in (1,2):
        raise ValueError('Channel must be CH1 or CH2')
    numeric = command in ('set_timebase','set_h_offset','set_offset','set_scale','set_trigger_level')
    v = _numeric(value) if numeric and not isinstance(value,str) else value
    if command == 'set_h_offset' and abs(_numeric(value)) > 6:
        raise ValueError('Horizontal position is limited to +/-6 div during hardware validation')
    if command == 'set_trigger_level' and abs(_numeric(value)) > 10000:
        raise ValueError('Trigger level outside software limit')
    if command == 'set_trigger_channel':
        slope_req = str(extra.get('slope', 'RISE')).upper()
        if slope_req not in ('RISE', 'FALL'):
            raise ValueError('Trigger slope must be RISE or FALL')
        level_req = _numeric(extra.get('level', 0.0))
        if abs(level_req) > 10000:
            raise ValueError('Trigger level outside software limit')
    with dev.scpi.lock:
        if command == 'set_scale':
            before = dev.read_head().channel(channel)
            probe = _numeric(extra.get('probe',1))
            if before is None or probe != before.probe:
                raise ValueError('Probe setting changed; wait for readback before changing V/div')
            wanted = parse_si(value) if isinstance(value,str) else _numeric(value)
            if not any(math.isclose(wanted, parse_si(s)*probe, rel_tol=.005) for s in VDIV_1X):
                raise ValueError('Scale is not a supported range for the current probe')
        elif command == 'set_timebase':
            wanted = parse_si(value) if isinstance(value,str) else _numeric(value)
            if not any(math.isclose(wanted,parse_si(s),rel_tol=.005) for s in TIMEBASES if parse_si(s)>=5e-9):
                raise ValueError('Timebase is not a supported HDS242 range')
        else:
            wanted=value
        result=action()
        written_at=time.monotonic()
        def inspect(head):
            ch=head.channel(channel)
            trig=head.trig.get('items',{})
            if command=='set_scale':return ch.volts_per_div(dev.q) if ch else None,wanted,.005
            if command=='set_timebase':return head.timebase,wanted,.00000000001
            if command=='set_h_offset':return head.hoffset,_numeric(value),.041
            if command=='set_offset':return ch.offset_codes(dev.q)/25 if ch else None,_numeric(value)/25,.041
            if command=='set_probe':return ch.probe if ch else None,parse_si(value),.001
            if command=='set_display':return ch.display if ch else None,bool(value),None
            if command=='set_coupling':return ch.coupling if ch else None,str(value).upper(),None
            if command=='set_invert':
                # Missing inverse in HEAD is not proof of OFF.
                return ch.inverse if ch and 'inverse' in ch.raw else None,bool(value),None
            if command=='set_mem_depth':return head.depmem.upper(),str(value).upper(),None
            if command=='set_acquire_mode':return head.acq_type.lower()[:4],str(value).lower()[:4],None
            if command=='set_trigger_source':return str(trig.get('channel','')).upper(),'CH'+str(channel),None
            if command=='set_trigger_coupling':return str(trig.get('coupling','')).upper(),str(value).upper(),None
            if command=='set_trigger_slope':return str(trig.get('edge','')).upper(),str(value).upper(),None
            if command=='set_trigger_sweep':return str(head.trig.get('sweep',trig.get('sweep',''))).lower()[:4],str(value).lower()[:4],None
            if command=='set_trigger_level':
                raw=trig.get('level');return parse_si(raw) if raw is not None else None,_numeric(value),.001
            if command=='set_trigger_channel':
                ch_obs=str(trig.get('channel','')).upper()
                edge_obs=str(trig.get('edge','')).upper()
                raw=trig.get('level')
                lv_obs=parse_si(raw) if raw is not None else None
                if ch_obs!='CH'+str(channel) or edge_obs!=slope_req:
                    return (ch_obs,edge_obs,lv_obs),('CH'+str(channel),slope_req,level_req),None
                return lv_obs,level_req,.001
            raise ValueError('Setter has no readback verifier: '+command)
        observed=None
        for attempt in range(4):
            # Read immediately: USB/query time counts toward settling rather than being added to it.
            if attempt:time.sleep(.08)
            head=dev.read_head();observed,expected,tolerance=inspect(head)
            match=observed==expected if tolerance is None else observed is not None and math.isclose(float(observed),float(expected),rel_tol=.005,abs_tol=tolerance)
            if match:
                # Prevent old ADC samples paired with new gain settings from reaching UI/recordings.
                # Retain the previous earliest sampling boundary (550 ms after the write)
                # for timebase/gain/coupling changes. Do useful readback work inside it.
                remaining=.55-(time.monotonic()-written_at)
                if remaining>0:time.sleep(remaining)
                for _ in range(2):
                    confirmed_frame = dev.capture()
                if on_confirmed_frame is not None:
                    actual, requested, tol = inspect(confirmed_frame.head)
                    still_matches = actual == requested if tol is None else actual is not None and math.isclose(float(actual), float(requested), rel_tol=.005, abs_tol=tol)
                    if not still_matches:
                        raise ScpiError('Setting changed during final capture; no preview published')
                    on_confirmed_frame(confirmed_frame)
                return result
        raise ScpiError(f'{command} was sent once but not confirmed: requested={expected!r}, readback={observed!r}. No automatic retry or further adjustment.')
