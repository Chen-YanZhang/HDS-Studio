"""Loopback-only library endpoints with session token and same-origin checks."""
from __future__ import annotations
import asyncio
import json
import secrets
import sqlite3
from urllib.parse import urlsplit
from aiohttp import web
from .recordings import MAX_IMPORT


def install_library_api(app: web.Application) -> None:
    """Register bounded local file operations; no external filesystem path accepted."""
    app['library_token']=secrets.token_urlsafe(32)

    @web.middleware
    async def guard(request,handler):
        # This is a local instrument controller, not a LAN/public service.
        host=request.host.lower()
        parsed=urlsplit('http://'+host)
        if parsed.hostname not in ('127.0.0.1','localhost','::1') or request.remote not in ('127.0.0.1','::1'):
            raise web.HTTPForbidden(text='Local access only')
        origin=request.headers.get('Origin')
        if origin and origin!=f'{request.scheme}://{request.host}':
            raise web.HTTPForbidden(text='Cross-origin access denied')
        if request.path.startswith('/api/library') or request.path.startswith('/api/record'):
            if not secrets.compare_digest(request.headers.get('X-HDS-Token',''),app['library_token']):
                raise web.HTTPForbidden(text='Missing session token')
        try:return await handler(request)
        except web.HTTPException:raise
        except (ValueError,TypeError,KeyError,UnicodeError) as e:
            return web.json_response({'error':str(e)},status=400)
        except (OSError,sqlite3.Error):
            return web.json_response({'error':'Local storage error; check backend logs and disk space'},status=500)
    app.middlewares.append(guard)

    async def library_list(request):
        hub=app['hub']
        try:
            storage = await asyncio.to_thread(hub.library.storage_status)
        except (OSError, sqlite3.Error):
            storage = None  # Missing telemetry must not prevent access to recordings.
        return web.json_response({'files':await asyncio.to_thread(hub.library.list),'recorder':hub.recorder.status(),'available':hub.dev is not None,'storage':storage})

    async def start(request):
        hub=app['hub'];data=await request.json()
        if hub.dev is None or not hub.acq._thread or not hub.acq._thread.is_alive():raise ValueError('No live acquisition; use USB or --sim to record')
        identity=hub.hello()['idn'] or {}
        source='sim' if hub.transport_name=='sim' else 'lan' if hub.transport_name.startswith('lan') else 'usb'
        result=await asyncio.to_thread(hub.recorder.start,data.get('name','Recording'),source,identity,data.get('interval',0))
        hub.update_acq_pacing()
        return web.json_response(result)

    async def stop(request):
        hub=app['hub']
        result=await asyncio.to_thread(hub.recorder.stop)
        hub.update_acq_pacing()
        return web.json_response(result)
    async def info(request):return web.json_response(await asyncio.to_thread(app['hub'].library.info,request.match_info['rid']))
    async def frames_batch(request):
        start=int(request.query.get('start','0'))
        count=int(request.query.get('count','32'))
        block=await asyncio.to_thread(app['hub'].library.frames_batch,request.match_info['rid'],start,count)
        return web.Response(body=block,content_type='application/octet-stream')
    async def frame(request):
        block=await asyncio.to_thread(app['hub'].library.frame,request.match_info['rid'],int(request.match_info['seq']))
        return web.Response(body=block,content_type='application/octet-stream')
    async def export(request):
        rid=request.match_info['rid']
        lib=app['hub'].library
        await asyncio.to_thread(lib.export_header,rid)
        resp=web.StreamResponse(status=200,headers={'Content-Type':'application/json; charset=utf-8'})
        await resp.prepare(request)
        it=lib.export_chunks(rid)
        try:
            while True:
                chunk=await asyncio.to_thread(next,it,None)
                if chunk is None:
                    break
                await resp.write(chunk)
            await resp.write_eof()
        finally:
            it.close()
        return resp
    async def rename(request):
        data=await request.json();await asyncio.to_thread(app['hub'].library.rename,request.match_info['rid'],data.get('name',''))
        return web.json_response({'ok':True})
    async def delete(request):
        hub=app['hub'];rid=request.match_info['rid'];state=hub.recorder.status()
        if state['id']==rid and (state['active'] or state['flushing']):raise ValueError('Stop and finalize recording before deleting')
        await asyncio.to_thread(hub.library.delete,rid);return web.json_response({'ok':True})
    async def import_file(request):
        raw=await request.read()
        if len(raw)>MAX_IMPORT:raise ValueError('File too large')
        rid=await asyncio.to_thread(app['hub'].library.import_data,raw)
        return web.json_response({'id':rid})

    app.router.add_get('/api/library',library_list)
    app.router.add_post('/api/record/start',start)
    app.router.add_post('/api/record/stop',stop)
    app.router.add_post('/api/library/import',import_file)
    app.router.add_get('/api/library/{rid}',info)
    app.router.add_get('/api/library/{rid}/frames',frames_batch)
    app.router.add_get('/api/library/{rid}/frames/{seq}',frame)
    app.router.add_get('/api/library/{rid}/export',export)
    app.router.add_patch('/api/library/{rid}',rename)
    app.router.add_delete('/api/library/{rid}',delete)
