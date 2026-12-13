"""HDS Studio — protocol layer for OWON HDS200-series handheld oscilloscopes (HDS242 first).

Layers (bottom-up):
    transport.py  raw byte pipes: USB bulk (pyusb), LAN TCP socket, simulator
    scpi.py       SCPI framing: write / query / query_block (4-byte LE length prefix)
    protocol.py   HDS data model: HEAD JSON -> dataclasses, sample decoding, SI parsing
    device.py     HDS200 driver: capture(), setters, run/stop, DMM ...
    sim.py        in-process simulated HDS242 (develop & test without hardware)

Sources of truth, in order: OWON "HDS200 Series SCPI Protocol" manual, OWON's own PC app
(decompiled com.owon.uppersoft.hds 1.2.11), then hardware verification (see Quirks).
"""
__version__ = "0.9.13"
