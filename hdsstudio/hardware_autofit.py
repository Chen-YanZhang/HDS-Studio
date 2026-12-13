"""Conservative, one-plan auto arrangement for the verified HDS242 V6.1.0 profile.

Not the instrument front-panel AUTO command. No searches across trigger/probe/coupling.
Reject clipped or unstable input rather than iteratively driving ranges to their limits.
"""
from __future__ import annotations
import math
import time
import logging
import numpy as np
from .protocol import VDIV_1X,TIMEBASES,parse_si
from .scpi import ScpiError
from .control import verified_control
log=logging.getLogger(__name__)


def supported(dev) -> bool:
    return bool(dev.idn and dev.idn.model.upper()=='HDS242' and dev.idn.firmware.upper()=='V6.1.0'
                and dev.q.offset_command_unit=='div' and dev.q.horizontal_head_unit=='codes'
                and dev.q.paired_screen_bytes)


def stable_frames(dev):
    """Three settled observations; use worst-case extrema, never the first post-change frame."""
    frames=[]
    for _ in range(3):
        time.sleep(.25);frames.append(dev.capture())
    names=sorted(frames[-1].traces)
    if not names:raise ScpiError('AUTO: no enabled waveform')
    bounds={}
    for name in names:
        traces=[f.traces.get(name) for f in frames]
        if any(t is None or len(t.volts)<4 or not np.isfinite(t.volts).all() for t in traces):
            raise ScpiError('AUTO: incomplete capture; no adjustment')
        if any(np.any(t.codes<=-127) or np.any(t.codes>=126) for t in traces):
            raise ScpiError('AUTO: input already clipped. Choose a wider V/div once before automatic layout.')
        # Stop if displayed settings changed during sampling (another operator/client).
        settings={(t.head.scale,t.head.probe,t.head.offset,t.head.coupling,t.head.inverse) for t in traces}
        if len(settings)!=1:raise ScpiError('AUTO: channel settings changed during capture')
        arrays=[-t.volts if t.head.inverse else t.volts for t in traces]
        lows=[float(a.min()) for a in arrays];highs=[float(a.max()) for a in arrays]
        span=max(highs)-min(lows);unit=traces[-1].head.volts_per_code(dev.q)
        if max(highs)-min(highs)>max(span*.15,unit*5) or max(lows)-min(lows)>max(span*.15,unit*5):
            raise ScpiError('AUTO: signal is changing; keep current settings and retry when stable')
        bounds[name]=(min(lows),max(highs))
    return frames[-1],bounds


def hardware_auto_layout(dev) -> dict:
    """At most one timebase change + one scale/offset plan per enabled channel.

    Every setter is independently verified. On failure restore the saved scale, offset
    and time position with readback; restoration errors are explicitly reported.
    """
    if not supported(dev):raise ScpiError('AUTO: this hardware/firmware profile is not verified')
    with dev.scpi.lock:
        baseline=dev.read_head()
        if baseline.runstatus.upper()=='STOP':
            raise ScpiError('AUTO requires fresh running data. Remote RUN is not verified on this firmware; press the instrument Run/Stop key first.')
        saved={c.name:{'scale':c.volts_per_div(dev.q),'offset':int(round(c.offset_codes(dev.q))),'probe':c.probe,'channel':c.index}
               for c in baseline.channels if c.display}
        if not saved:raise ScpiError('AUTO: no enabled channel')
        if abs(baseline.hoffset)>6 or any(abs(v['offset'])>200 for v in saved.values()):
            raise ScpiError('AUTO: existing position exceeds validated software range; use the instrument to recenter')
        warnings=[];mutated=False;actions=[]
        def apply(cmd,value,ch,fn,extra=None):
            nonlocal mutated
            mutated=True
            answer=verified_control(dev,cmd,value,ch,extra or {},fn)
            actions.append({'command':cmd,'channel':ch,'value':value})
            return answer
        try:
            frame,bounds=stable_frames(dev)
            # Timebase only from a positive observed frequency; do not invent frequency from noise.
            hz=next((c.frequency for c in frame.head.channels if c.display and c.frequency and math.isfinite(c.frequency) and c.frequency>0),None)
            if hz:
                target=min((parse_si(v) for v in TIMEBASES if parse_si(v)>=5e-9),key=lambda x:abs(math.log(x/(3/hz/12))))
                if not math.isclose(target,frame.head.timebase,rel_tol=.005):
                    apply('set_timebase',target,1,lambda:dev.set_timebase(target))
            else:warnings.append('No reliable frequency: timebase retained; this operation only fits the current record')
            if frame.head.hoffset:
                apply('set_h_offset',0,1,lambda:dev.set_h_offset(0))
            # New timebase may reveal previously unseen extrema: recapture before planning voltage ranges.
            frame,bounds=stable_frames(dev)
            names=sorted(saved);height=2.6 if len(names)==2 else 5.2
            plan=[]
            for i,name in enumerate(names):
                ch=frame.head.channel(saved[name]['channel']);lo,hi=bounds[name];mid=(lo+hi)/2
                center=(2 if i==0 else -2) if len(names)==2 else 0
                need=max((hi-lo)*1.15/height,ch.volts_per_div(dev.q)*.25)
                candidates=[parse_si(v)*ch.probe for v in VDIV_1X]
                scale=next((v for v in candidates if v>=need),None)
                if scale is None:raise ScpiError(name+': cannot fit within supported scales')
                offset=round((center-mid/scale)*25)
                if abs(offset)>150:raise ScpiError(name+': required offset exceeds conservative +/-6 div limit')
                plan.append((ch.index,scale,int(offset),ch.probe,ch.volts_per_div(dev.q),ch.offset_codes(dev.q)))
            for channel,scale,offset,probe,current_scale,current_offset in plan:
                if not math.isclose(scale,current_scale,rel_tol=.005):
                    apply('set_scale',scale,channel,lambda:dev.set_scale(channel,scale,probe),{'probe':probe})
                if abs(offset-current_offset)>1:
                    apply('set_offset',offset,channel,lambda:dev.set_offset(channel,offset))
            final,bounds=stable_frames(dev);result=[]
            for name in names:
                c=final.head.channel(saved[name]['channel']);scale=c.volts_per_div(dev.q);off=c.offset_codes(dev.q)/25
                lo,hi=bounds[name];low=lo/scale+off;high=hi/scale+off
                if low < -3.85 or high >3.85:raise ScpiError(name+': final waveform does not fit')
                result.append({'name':name,'vdiv':scale,'offset_div':off,'min_div':low,'max_div':high})
            separated=len(result)==1 or result[0]['min_div']>result[1]['max_div']+.2
            if not separated:raise ScpiError('Final channels still overlap')
            log.info('Hardware AUTO verified: %s',result)
            return {'channels':result,'timebase':final.head.timebase,'separated':separated,'warnings':warnings,'actions':actions,'mode':'verified-one-plan'}
        except Exception as exc:
            failures=[]
            if mutated:
                restores=[('set_timebase',baseline.timebase,1,lambda:dev.set_timebase(baseline.timebase),{}),
                          ('set_h_offset',baseline.hoffset,1,lambda:dev.set_h_offset(baseline.hoffset),{})]
                for v in saved.values():
                    restores.extend([('set_scale',v['scale'],v['channel'],lambda v=v:dev.set_scale(v['channel'],v['scale'],v['probe']),{'probe':v['probe']}),
                                     ('set_offset',v['offset'],v['channel'],lambda v=v:dev.set_offset(v['channel'],v['offset']),{})])
                for cmd,val,ch,fn,extra in restores:
                    try:verified_control(dev,cmd,val,ch,extra,fn)
                    except Exception as e:failures.append(str(e))
            suffix='; rollback errors: '+' | '.join(failures) if failures else '; previous settings restored' if mutated else '; no settings sent'
            raise ScpiError(str(exc)+suffix) from exc
