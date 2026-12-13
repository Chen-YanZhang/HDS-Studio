"""Native HDS242 AUTO: one command, bounded read-only settling observations.

Stable metadata is evidence of settled readback, not an undocumented completion ACK.
No software layout, rollback or automatic command retries occur here.
"""
import time
from .scpi import ScpiError


def supported(dev):
    return getattr(dev.scpi.t, 'name', '') == 'sim' or bool(
        dev.idn and dev.idn.model.upper() == 'HDS242' and dev.idn.firmware.upper() == 'V6.1.0')


def signature(h):
    items=h.trig.get('items', {})
    return (h.timebase,h.hoffset,h.acq_type,h.depmem,
            tuple((c.name,c.display,c.scale,c.probe,c.offset,c.coupling,c.inverse) for c in h.channels),
            items.get('channel'),items.get('edge'),items.get('level'),items.get('coupling'),
            h.trig.get('sweep',items.get('sweep')))


def native_auto(dev, *, timeout=8.0, minimum_wait=2.0, poll_interval=.2):
    """Return a settled Frame and metadata after one native autoset command.

    Minimum wait avoids accepting unchanged pre-AUTO settings as completion immediately.
    At most 24 reads; failures never resend AUTO or invoke the previous software algorithm.
    """
    if not supported(dev):raise ScpiError('Native AUTO is not verified for this device/firmware')
    with dev.scpi.lock:
        started=time.monotonic()
        dev.scpi.write(':AUTOset ON')
        previous=None;matches=0;last_error=''
        for _ in range(24):
            remaining=timeout-(time.monotonic()-started)
            if remaining<=0:break
            time.sleep(min(poll_interval,remaining))
            try:
                h=dev.read_head();key=signature(h)
                matches=matches+1 if key==previous else 1;previous=key
                if time.monotonic()-started>=minimum_wait and matches>=2:
                    # One final capture for display; never set scale/offset/timebase from the PC.
                    frame=dev.capture()
                    if signature(frame.head)!=key:
                        matches=0;previous=signature(frame.head);continue
                    return {'frame':frame,'mode':'native','command':':AUTOset ON',
                            'elapsed':round(time.monotonic()-started,3),
                            'verification':'stable-readback','warnings':[]}
            except ScpiError as exc:
                last_error=str(exc);matches=0;previous=None
        raise ScpiError('Native AUTO was sent once, but stable readback was not obtained. '
                        'The instrument may have changed settings; no retry or rollback was sent. '+last_error)
