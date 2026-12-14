"""Local waveform recording library and bounded background writer.

Internal SQLite store; portable .hdsrec is validated JSON + base64 frames, NOT executable
code or a database accepted from a user. No caller-supplied filesystem paths are used.
"""
from __future__ import annotations
import base64
import json
import logging
import math
from pathlib import Path
import queue
import sqlite3
import shutil
import struct
import threading
import time
import uuid
from typing import Any
import numpy as np

log = logging.getLogger(__name__)
MAX_BYTES = 32 * 1024 * 1024
MAX_FRAMES = 10000
MAX_IMPORT = 48 * 1024 * 1024
MAX_BLOCK = 2 * 1024 * 1024
FORMAT = 'hds-studio-recording'


def validate_frame(block: bytes) -> dict:
    """Validate the exact binary frame structure used by the local viewer."""
    if not 8 <= len(block) <= MAX_BLOCK:
        raise ValueError('Invalid frame length')
    size = struct.unpack_from('<I', block)[0]
    if not 2 <= size <= min(65536, len(block)-4):
        raise ValueError('Invalid frame metadata length')
    meta = json.loads(block[4:4+size])
    def number(value):
        return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
    if not isinstance(meta, dict) or meta.get('type') != 'frame':
        raise ValueError('Not a waveform frame')
    if not all(number(meta.get(k)) for k in ('t', 'dt', 't0')) or meta['dt'] <= 0:
        raise ValueError('Invalid frame timing')
    head = meta.get('head')
    if not isinstance(head, dict) or not number(head.get('timebase')) or head['timebase'] <= 0:
        raise ValueError('Invalid timebase')
    if not number(head.get('hoffset')):
        raise ValueError('Invalid horizontal offset')
    for key in ('fullscreen', 'datalen'):
        if not isinstance(head.get(key), int) or not 1 <= head[key] <= 1000000:
            raise ValueError('Invalid point count')
    if head.get('samplerate') is not None and (not number(head['samplerate']) or head['samplerate']<=0):
        raise ValueError('Invalid sample rate')
    if str(head.get('acq_type','')).lower() not in ('sample','samp','peak','average') or str(head.get('datatype','')).lower() not in ('screen','depmem'):
        raise ValueError('Unsupported acquisition metadata')
    if not isinstance(head.get('runstatus'), str) or len(head['runstatus'])>20:
        raise ValueError('Invalid run status')
    if head.get('depmem','').upper() not in ('4K','8K','4096','8192',''):
        raise ValueError('Unsupported memory metadata')
    channels = head.get('channels')
    traces = meta.get('traces')
    if not isinstance(channels,list) or not 1<=len(channels)<=2 or not isinstance(traces,list) or not 1<=len(traces)<=2:
        raise ValueError('Expected one or two physical channels')
    seen=set()
    for ch in channels:
        if not isinstance(ch,dict) or ch.get('name') not in ('CH1','CH2') or ch['name'] in seen:
            raise ValueError('Invalid or duplicate channel')
        seen.add(ch['name'])
        if ch.get('index') != int(ch['name'][-1]) or ch.get('coupling') not in ('AC','DC','GND'):
            raise ValueError('Invalid channel configuration')
        if ch.get('probe') not in (1,10,100,1000) or not number(ch.get('vdiv')) or ch['vdiv']<=0:
            raise ValueError('Invalid channel scaling')
        if not all(number(ch.get(k)) for k in ('offset_codes','offset_div')):
            raise ValueError('Invalid channel offset')
        if not all(isinstance(ch.get(k),bool) for k in ('display','inverse')):
            raise ValueError('Invalid channel switches')
        if ch.get('frequency') is not None and not number(ch['frequency']):
            raise ValueError('Invalid channel frequency')
    offset=4+size; trace_names=set()
    for trace in traces:
        if not isinstance(trace,dict) or trace.get('name') not in seen or trace['name'] in trace_names:
            raise ValueError('Invalid trace channel')
        trace_names.add(trace['name'])
        n=trace.get('n');clip=trace.get('clip')
        if not isinstance(n,int) or not 2<=n<=1000000 or offset+4*n>len(block):
            raise ValueError('Invalid trace sample count')
        if not isinstance(clip,list) or len(clip)!=2 or any(not isinstance(v,int) or v<0 for v in clip):
            raise ValueError('Invalid clip counts')
        if not np.isfinite(np.frombuffer(block,dtype='<f4',count=n,offset=offset)).all():
            raise ValueError('Nonfinite waveform values')
        offset+=4*n
    if offset!=len(block):
        raise ValueError('Trailing or missing waveform data')
    # Trigger fields must not inject markup through existing template rendering.
    trig=head.get('trig')
    if not isinstance(trig,dict):
        raise ValueError('Invalid trigger metadata')
    def safe_tree(obj):
        if isinstance(obj,str):
            if len(obj)>200 or any(x in obj for x in ('<','>','&','"',"'")):
                raise ValueError('Unsafe metadata text')
        elif isinstance(obj,dict):
            for k,v in obj.items():safe_tree(k);safe_tree(v)
        elif isinstance(obj,list):
            for v in obj:safe_tree(v)
        elif obj is not None and not isinstance(obj,bool) and not number(obj):
            raise ValueError('Unsupported metadata value')
    safe_tree(meta)
    return meta


def clean_name(name: str) -> str:
    """Names are display-only, never filesystem paths."""
    if not isinstance(name,str):raise ValueError('Name must be text')
    name=name.strip()
    if not name or len(name)>100 or any(ord(c)<32 for c in name):raise ValueError('Name must contain 1–100 printable characters')
    return name


class RecordingLibrary:
    """Durable library with IDs, bounded file sizes, parameterized SQL and crash recovery."""
    def __init__(self, directory: Path):
        directory.mkdir(parents=True, exist_ok=True)
        self.directory = directory.resolve()
        self.lock=threading.RLock()
        self.db=sqlite3.connect(str(directory/'recordings.sqlite3'),check_same_thread=False,timeout=5)
        self.db.row_factory=sqlite3.Row
        with self.db:
            self.db.execute('PRAGMA journal_mode=WAL')
            self.db.execute('PRAGMA foreign_keys=ON')
            self.db.executescript('''CREATE TABLE IF NOT EXISTS recordings (
                id TEXT PRIMARY KEY,name TEXT NOT NULL,created REAL NOT NULL,source TEXT NOT NULL,
                device TEXT NOT NULL,interval REAL NOT NULL,state TEXT NOT NULL,error TEXT NOT NULL DEFAULT '',
                frames INTEGER NOT NULL DEFAULT 0,bytes INTEGER NOT NULL DEFAULT 0,dropped INTEGER NOT NULL DEFAULT 0);
                CREATE TABLE IF NOT EXISTS frames (rid TEXT NOT NULL REFERENCES recordings(id) ON DELETE CASCADE,
                seq INTEGER NOT NULL,elapsed REAL NOT NULL,payload BLOB NOT NULL,PRIMARY KEY(rid,seq));''')
            self.db.execute("UPDATE recordings SET state='interrupted',error='Previous process ended before recording was finalized' WHERE state='recording'")

    def storage_status(self) -> dict:
        """Report approximate file sizes and volume space without checkpointing or VACUUM.

        Payload bytes, SQLite reusable pages, and whole-volume free bytes are separate
        metrics. All recordings count, including entries beyond the UI listing limit.
        """
        with self.lock:
            row = self.db.execute('SELECT COUNT(*), COALESCE(SUM(frames),0), COALESCE(SUM(bytes),0) FROM recordings').fetchone()
            page_size = self.db.execute('PRAGMA page_size').fetchone()[0]
            reusable = self.db.execute('PRAGMA freelist_count').fetchone()[0] * page_size
            sizes = {}
            for suffix in ('', '-wal', '-shm'):
                path = self.directory / ('recordings.sqlite3' + suffix)
                try:
                    sizes[suffix or 'main'] = path.stat().st_size
                except FileNotFoundError:
                    sizes[suffix or 'main'] = 0
            disk = shutil.disk_usage(self.directory)
            return {'library_bytes': sum(sizes.values()), 'database_bytes': sizes['main'],
                    'wal_bytes': sizes['-wal'], 'shared_memory_bytes': sizes['-shm'],
                    'reusable_database_bytes': reusable, 'payload_bytes': row[2],
                    'recording_count': row[0], 'frame_count': row[1],
                    'disk_total_bytes': disk.total, 'disk_used_bytes': disk.used,
                    'disk_free_bytes': disk.free,
                    'low_disk_space': disk.free < max(1024**3, disk.total * .05),
                    'limits': {'recording_bytes': MAX_BYTES, 'recording_frames': MAX_FRAMES,
                               'import_bytes': MAX_IMPORT, 'list_entries': 500},
                    'directory': str(self.directory), 'sampled_at': time.time()}

    def create(self,name: str,source: str,device: dict,interval: float) -> str:
        rid=uuid.uuid4().hex
        with self.lock,self.db:
            self.db.execute('INSERT INTO recordings(id,name,created,source,device,interval,state) VALUES(?,?,?,?,?,?,?)',
                            (rid,clean_name(name),time.time(),source,json.dumps(device),interval,'recording'))
        return rid

    def list(self) -> list[dict]:
        with self.lock:
            return [self._row(r) for r in self.db.execute('SELECT * FROM recordings ORDER BY created DESC LIMIT 500')]

    @staticmethod
    def _row(r) -> dict:
        d=dict(r);d['device']=json.loads(d['device']);return d

    def info(self,rid: str) -> dict:
        with self.lock:
            row=self.db.execute('SELECT * FROM recordings WHERE id=?',(rid,)).fetchone()
            if row is None:raise ValueError('Recording not found')
            out=self._row(row)
            out['times']=[r[0] for r in self.db.execute('SELECT elapsed FROM frames WHERE rid=? ORDER BY seq',(rid,))]
            return out

    def append(self,rid: str,elapsed: float,payload: bytes) -> None:
        self.append_batch(rid, [(elapsed, payload)])

    def append_batch(self, rid: str, items: list[tuple[float, bytes]]) -> tuple[int, int]:
        """Insert a batch of frames in one transaction; commit valid prefix before raising on limit."""
        if not items:
            return 0, 0
        rows_to_insert = []
        added_bytes = 0
        limit_hit = False
        with self.lock:
            with self.db:
                row = self.db.execute('SELECT frames,bytes FROM recordings WHERE id=?', (rid,)).fetchone()
                if row is None:
                    raise ValueError('Recording missing')
                cur_frames, cur_bytes = int(row['frames']), int(row['bytes'])
                for elapsed, payload in items:
                    if cur_frames >= MAX_FRAMES or cur_bytes + len(payload) > MAX_BYTES:
                        limit_hit = True
                        break
                    rows_to_insert.append((rid, cur_frames, elapsed, payload))
                    cur_frames += 1
                    cur_bytes += len(payload)
                    added_bytes += len(payload)
                if rows_to_insert:
                    self.db.executemany('INSERT INTO frames VALUES(?,?,?,?)', rows_to_insert)
                    self.db.execute('UPDATE recordings SET frames=?,bytes=? WHERE id=?', (cur_frames, cur_bytes, rid))
        if limit_hit:
            raise ValueError('Recording size limit reached')
        return len(rows_to_insert), added_bytes

    def finish(self,rid: str,state='complete',error='',dropped=0):
        with self.lock,self.db:self.db.execute('UPDATE recordings SET state=?,error=?,dropped=? WHERE id=?',(state,error,dropped,rid))

    def frame(self,rid: str,index: int) -> bytes:
        with self.lock:
            row=self.db.execute('SELECT payload FROM frames WHERE rid=? AND seq=?',(rid,index)).fetchone()
            if row is None:raise ValueError('Frame not found')
            return bytes(row[0])

    def frames_batch(self, rid: str, start: int = 0, count: int = 32) -> bytes:
        """Pack up to 64 frames as u32 count | [u32 seq | u32 len | payload]*."""
        if start < 0:
            raise ValueError('Invalid frame start index')
        count = max(1, min(64, int(count)))
        with self.lock:
            exists = self.db.execute('SELECT 1 FROM recordings WHERE id=?', (rid,)).fetchone()
            if exists is None:
                raise ValueError('Recording not found')
            rows = self.db.execute(
                'SELECT seq, payload FROM frames WHERE rid=? AND seq>=? AND seq<? ORDER BY seq',
                (rid, start, start + count),
            ).fetchall()
        parts = [struct.pack('<I', len(rows))]
        for row in rows:
            payload = bytes(row['payload'])
            parts.append(struct.pack('<II', int(row['seq']), len(payload)))
            parts.append(payload)
        return b''.join(parts)

    def rename(self,rid: str,name: str):
        with self.lock,self.db:
            self.info(rid);self.db.execute('UPDATE recordings SET name=? WHERE id=?',(clean_name(name),rid))

    def delete(self,rid: str):
        with self.lock,self.db:
            if self.info(rid)['state']=='recording':raise ValueError('Stop recording before deleting')
            self.db.execute('DELETE FROM recordings WHERE id=?',(rid,))

    def export_header(self, rid: str) -> dict:
        with self.lock:
            info = self.info(rid)
            if info['state'] == 'recording':
                raise ValueError('Stop recording before exporting')
        return {
            'format': FORMAT, 'version': 1, 'name': info['name'], 'source': info['source'],
            'device': info['device'], 'interval': info['interval'],
            'state': info['state'], 'error': info['error'], 'dropped': info['dropped'],
        }

    def export_chunks(self, rid: str, batch_size: int = 32):
        header = self.export_header(rid)
        prefix = json.dumps(header, ensure_ascii=False, allow_nan=False)[:-1] + ',"frames":['
        yield prefix.encode('utf-8')
        first = True
        after_seq = -1
        while True:
            with self.lock:
                rows = self.db.execute(
                    'SELECT seq, elapsed, payload FROM frames WHERE rid=? AND seq>? ORDER BY seq LIMIT ?',
                    (rid, after_seq, batch_size),
                ).fetchall()
            if not rows:
                break
            items = []
            for row in rows:
                after_seq = int(row['seq'])
                entry = json.dumps(
                    {'elapsed': row['elapsed'], 'data': base64.b64encode(row['payload']).decode('ascii')},
                    ensure_ascii=False, allow_nan=False,
                )
                items.append(entry if first else ',' + entry)
                first = False
            yield ''.join(items).encode('utf-8')
        yield b']}'

    def export(self,rid: str) -> bytes:
        return b''.join(self.export_chunks(rid))

    def import_data(self,raw: bytes) -> str:
        if len(raw)>MAX_IMPORT:raise ValueError('Import exceeds 48 MiB')
        data=json.loads(raw)
        if not isinstance(data,dict) or data.get('format')!=FORMAT or data.get('version')!=1:raise ValueError('Only HDS Studio .hdsrec version 1 is supported')
        name=clean_name(data.get('name',''));source=data.get('source');device=data.get('device',{})
        state=data.get('state','imported');error=data.get('error','');dropped=data.get('dropped',0)
        if state not in ('complete','imported','interrupted','error') or not isinstance(error,str) or len(error)>2048:
            raise ValueError('Invalid completion metadata')
        if not isinstance(dropped,int) or isinstance(dropped,bool) or dropped<0:raise ValueError('Invalid drop count')
        if source not in ('sim','usb','lan','offline','unknown') or not isinstance(device,dict):raise ValueError('Invalid source metadata')
        if len(json.dumps(device))>2048 or any(not isinstance(v,str) or len(v)>200 or any(c in v for c in '<>&\"\'\r\n') for v in device.values()):raise ValueError('Invalid device identity')
        frames=data.get('frames');interval=data.get('interval',0)
        if not isinstance(interval,(int,float)) or not math.isfinite(interval) or not 0<=interval<=3600:raise ValueError('Invalid recording interval')
        if not isinstance(frames,list) or not 1<=len(frames)<=MAX_FRAMES:raise ValueError('Invalid frame list')
        checked=[];total=0;previous=-1.0
        for row in frames:
            if not isinstance(row, dict) or not isinstance(row.get('data'), str):
                raise ValueError('Invalid recording frame entry')
            if len(row['data']) > ((MAX_BLOCK+2)//3)*4:
                raise ValueError('Encoded frame exceeds size limit')
            elapsed=row.get('elapsed')
            if not isinstance(elapsed,(int,float)) or not math.isfinite(elapsed) or not previous<=elapsed<=31536000:raise ValueError('Invalid frame timestamp')
            previous=elapsed;block=base64.b64decode(row.get('data',''),validate=True);validate_frame(block)
            total+=len(block)
            if total>MAX_BYTES:raise ValueError('Recording exceeds 32 MiB')
            checked.append((elapsed,block))
        # Validation is complete before any write; import never overwrites an existing record.
        with self.lock,self.db:
            rid=uuid.uuid4().hex
            self.db.execute('INSERT INTO recordings(id,name,created,source,device,interval,state,frames,bytes) VALUES(?,?,?,?,?,?,?,?,?)',(rid,name,time.time(),source,json.dumps(device),interval,'imported',len(checked),total))
            self.db.execute('UPDATE recordings SET state=?,error=?,dropped=? WHERE id=?',('imported' if state in ('complete','imported') else state,error,dropped,rid))
            self.db.executemany('INSERT INTO frames VALUES(?,?,?,?)',[(rid,i,e,b) for i,(e,b) in enumerate(checked)])
        return rid

    def close(self):
        with self.lock:self.db.close()


class Recorder:
    """Acquisition submits to a bounded queue; a separate writer commits frames.

    Browser visibility is irrelevant. Full queues drop frames with a visible counter.
    Closing the server drains the queue before finalizing. Process crashes retain all
    committed frames and mark the record interrupted at the next startup.
    """
    def __init__(self,library: RecordingLibrary):
        self.library=library;self.lock=threading.RLock();self.rid=None;self.active=False
        self.writer=None;self.pending=None;self.dropped=0;self.error='';self.written=0;self.bytes=0
        self.interval=0.;self.start_time=0.;self.last_time=-math.inf

    def start(self,name,source,device,interval=0.) -> dict:
        if not isinstance(interval,(int,float)) or not math.isfinite(interval) or not 0<=interval<=3600:raise ValueError('Interval must be 0–3600 seconds')
        with self.lock:
            if self.active or self.writer and self.writer.is_alive():raise ValueError('A recording is already active')
            self.rid=self.library.create(name,source,device,interval);self.interval=interval
            self.active=True;self.dropped=0;self.error='';self.written=0;self.bytes=0
            self.start_time=time.monotonic();self.last_time=-math.inf;self.pending=queue.Queue(maxsize=128)
            self.writer=threading.Thread(target=self._write,name='hds-record-writer',daemon=False);self.writer.start()
            return self.status()

    def submit(self,block: bytes):
        with self.lock:
            if not self.active:return
            now=time.monotonic()
            if now-self.last_time<self.interval:return
            try:self.pending.put_nowait((now-self.start_time,block));self.last_time=now
            except queue.Full:self.dropped+=1

    def fail(self,message: str):
        with self.lock:
            if self.active:self.error=message;self.active=False

    def _write(self):
        try:
            while True:
                try:
                    first = self.pending.get(timeout=.1)
                except queue.Empty:
                    with self.lock:
                        if not self.active:
                            break
                    continue
                batch = [first]
                while len(batch) < 32:
                    try:
                        batch.append(self.pending.get_nowait())
                    except queue.Empty:
                        break
                try:
                    added_frames, added_bytes = self.library.append_batch(self.rid, batch)
                    with self.lock:
                        self.written += added_frames
                        self.bytes += added_bytes
                finally:
                    for _ in batch:
                        self.pending.task_done()
        except Exception as e:
            log.exception('Recording writer stopped')
            try:
                info = self.library.info(self.rid)
                with self.lock:
                    self.written = int(info['frames'])
                    self.bytes = int(info['bytes'])
            except Exception:
                pass
            with self.lock:
                self.error = str(e)
                self.active = False
        finally:
            try:
                self.library.finish(self.rid, 'error' if self.error else 'complete', self.error, self.dropped)
            except Exception:
                log.exception('Could not finalize recording metadata')

    def stop(self) -> dict:
        with self.lock:self.active=False;worker=self.writer
        if worker:worker.join(timeout=10)
        if worker and worker.is_alive():raise ValueError('Recorder is still flushing; wait before closing')
        return self.status()

    def status(self) -> dict:
        with self.lock:return {'id':self.rid,'active':self.active,'flushing':bool(self.writer and self.writer.is_alive() and not self.active),'frames':self.written,'bytes':self.bytes,'dropped':self.dropped,'error':self.error,'interval':self.interval}
