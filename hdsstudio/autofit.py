"""Bounded capture-driven auto layout. Uses device settings, never rescales sample values."""
from __future__ import annotations
import logging
import numpy as np
from .protocol import VDIV_1X, TIMEBASES, parse_si
from .scpi import ScpiError
log = logging.getLogger(__name__)


def auto_layout(dev) -> dict:
    """Fit enabled physical channels into separated lanes; return measured verification.

    No coupling/probe changes. At most eight recaptures. Command writes are not rolled back
    on failure; errors must remain visible. Offset conversion follows the configured quirk.
    """
    # This loop was validated only against the simulator. It must never drive real hardware
    # until scaling, offset commands and settling/readback semantics are independently verified.
    if getattr(dev.scpi.t, "name", "") != "sim":
        raise ScpiError("PC AUTO is disabled for real hardware: scaling/control calibration is incomplete. Use AUTO on the instrument. No settings were sent.")
    with dev.scpi.lock:
        frame = dev.capture()
        names = [c.name for c in frame.head.channels if c.display and c.name in frame.traces]
        if not names:
            raise ScpiError('AUTO: no enabled channel with samples')
        warnings = []
        centers = {n: (2.0 if i == 0 else -2.0) if len(names) == 2 else 0.0 for i,n in enumerate(names)}
        height = 2.8 if len(names) == 2 else 5.6
        # Frequency comes from the current device report, not a hardcoded simulation frequency.
        hz = next((frame.traces[n].head.frequency for n in names if frame.traces[n].head.frequency and frame.traces[n].head.frequency > 0), None)
        if hz and np.isfinite(hz):
            valid = [s for s in TIMEBASES if parse_si(s) >= 5e-9]
            chosen = min(valid, key=lambda s: abs(np.log(parse_si(s)/(3.0/hz/12.0))))
            dev.set_timebase(chosen)
        else:
            warnings.append('No valid frequency report: timebase retained')
        dev.set_h_offset(0)
        for attempt in range(8):
            frame = dev.capture()
            changed = False
            for name in names:
                t = frame.traces.get(name)
                if t is None or len(t.volts) < 2 or not np.isfinite(t.volts).all():
                    raise ScpiError('AUTO: invalid or missing samples for '+name)
                ch=t.head; vdiv=ch.volts_per_div(dev.q)
                # Account for existing display inversion without changing its state.
                values = -t.volts if ch.inverse else t.volts
                lo,hi=float(values.min()),float(values.max());mid=(lo+hi)/2
                scales=[parse_si(v)*ch.probe for v in VDIV_1X]
                clipped=bool(np.any(t.codes<=-128) or np.any(t.codes>=127))
                need=max((hi-lo)/height,scales[0])
                if clipped: need=max(need,vdiv*1.8)
                scale=next((v for v in scales if v>=need),scales[-1])
                off=centers[name]-mid/scale
                # Current hardware contract: integer codes or integer divisions.
                factor=25 if dev.q.offset_unit=='codes' else 1
                offset=int(round(off*factor))
                offset=max(-200,min(200,offset))
                current=ch.offset
                if not np.isclose(scale,vdiv,rtol=1e-6) or offset!=current:
                    dev.set_scale(ch.index,scale,probe=ch.probe)
                    dev.set_offset(ch.index,offset)
                    changed=True
            if not changed: break
        frame=dev.capture();result=[]
        for name in names:
            t=frame.traces[name];c=t.head;v=c.volts_per_div(dev.q)
            a=(-t.volts if c.inverse else t.volts)/v+c.offset_codes(dev.q)/25
            low,high=float(a.min()),float(a.max())
            clipped=bool(np.any(t.codes<=-128) or np.any(t.codes>=127))
            if low < -3.9 or high > 3.9 or clipped:
                warnings.append(name+': cannot fully fit current signal within available settings')
            result.append({'name':name,'vdiv':v,'offset_div':c.offset_codes(dev.q)/25,'min_div':low,'max_div':high})
        separated=len(result)<2 or result[0]['min_div']>result[1]['max_div']
        if not separated:warnings.append('Channels still overlap; inspect signal/range')
        log.info('AUTO layout result %s warnings=%s',result,warnings)
        return {'channels':result,'separated':separated,'warnings':warnings,'timebase':frame.head.timebase,'iterations':attempt+1}
