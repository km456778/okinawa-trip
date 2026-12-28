import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { createReadStream } from 'node:fs';
import { readFile,stat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { memoryPlanStore } from './shared-plan.mjs';
import { createFamilyApi, dispatchFamily, isFamilyRoute, json, normalizeRoomToken } from './family-api.mjs';

const FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/assets/trip.css', ['assets/trip.css', 'text/css; charset=utf-8']],
  ['/assets/okinawa-coast.jpg', ['assets/okinawa-coast.jpg', 'image/jpeg']],
  ['/assets/itinerary.js', ['assets/itinerary.js', 'text/javascript; charset=utf-8']],
  ['/assets/google-maps.mjs', ['assets/google-maps.mjs', 'text/javascript; charset=utf-8']],
  ['/assets/room-access.js', ['assets/room-access.js', 'text/javascript; charset=utf-8']],
  ['/assets/site-move.js', ['assets/site-move.js', 'text/javascript; charset=utf-8']],
  ['/assets/family-map.js', ['assets/family-map.js', 'text/javascript; charset=utf-8']],
  ['/vendor/leaflet.js', ['node_modules/leaflet/dist/leaflet.js', 'text/javascript; charset=utf-8']],
  ['/vendor/leaflet.css', ['node_modules/leaflet/dist/leaflet.css', 'text/css; charset=utf-8']],
  ['/vendor/images/layers.png', ['node_modules/leaflet/dist/images/layers.png', 'image/png']],
  ['/vendor/images/layers-2x.png', ['node_modules/leaflet/dist/images/layers-2x.png', 'image/png']],
]);

async function sendJson(response,result){
  response.writeHead(result.status,Object.fromEntries(result.headers));
  response.end(Buffer.from(await result.arrayBuffer()));
}

export function createTripServer({roomToken,now=Date.now,rosterStore,planStore,moveOrigin}={}) {
  const plans=planStore??rosterStore?.plans??memoryPlanStore();
  const api=createFamilyApi({roomToken,now,rosterStore,plans});
  const target=moveOrigin?new URL(moveOrigin):null;
  const planStorage=target||planStore?'postgres':rosterStore?'redis':'memory';
  if(target&&(target.protocol!=='https:'||target.origin+'/'!==target.href)){
    throw new Error('TRIP_MOVE_ORIGIN must be an HTTPS origin.');
  }
  const cleanup=setInterval(api.expire,5000);
  cleanup.unref();

  async function handle(request,response){
    response.setHeader('X-Content-Type-Options','nosniff');
    response.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
    response.setHeader('Permissions-Policy','geolocation=(self)');
    const url=new URL(request.url,'http://local');
    const {pathname}=url;
    if(pathname==='/healthz'&&request.method==='GET')return sendJson(response,json(200,{ok:true,planStorage}));
    const migrationRoster=pathname==='/api/family/migration-roster';
    if(migrationRoster&&target)return sendJson(response,json(404,{error:'not_found'}));
    if(isFamilyRoute(pathname)||migrationRoster){
      const body=['GET','HEAD'].includes(request.method)?{}:{body:Readable.toWeb(request),duplex:'half'};
      const familyRequest=new Request('http://local'+pathname,{method:request.method,headers:request.headers,...body});
      let result;
      if(migrationRoster){
        if(request.method!=='GET')return sendJson(response,json(405,{error:'method_not_allowed'}));
        result=await api.family(familyRequest,false);
        if(result.ok)result=json(200,{roster:(await result.json()).roster});
      }else if(target){
        const headers=new Headers();
        for(const name of ['authorization','content-type','x-device-key','x-share-key']){
          if(familyRequest.headers.has(name))headers.set(name,familyRequest.headers.get(name));
        }
        result=await fetch(new URL(pathname,target),{
          method:familyRequest.method,headers,body:familyRequest.body,duplex:'half',
          redirect:'error',signal:AbortSignal.timeout(5500),
        });
      }else{
        result=await dispatchFamily(api,familyRequest,pathname);
      }
      return sendJson(response,result);
    }
    if(target&&['/','/index.html'].includes(pathname)&&!url.searchParams.has('legacy')&&['GET','HEAD'].includes(request.method)){
      const template=await readFile(new URL('./worker/legacy.html',import.meta.url),'utf8');
      response.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
      return response.end(request.method==='HEAD'?undefined:template.replaceAll('__TRIP_DESTINATION__',target.origin));
    }
    const file=FILES.get(pathname);
    if(!file||!['GET','HEAD'].includes(request.method))return sendJson(response,json(404,{error:'not_found'}));
    const path=new URL(file[0],import.meta.url);
    const info=await stat(path);
    response.writeHead(200,{'Content-Type':file[1],'Content-Length':info.size,'Cache-Control':'no-cache'});
    if(request.method==='HEAD')return response.end();
    const stream=createReadStream(path);
    response.on('close',()=>stream.destroy());
    stream.on('error',()=>response.destroy());
    stream.pipe(response);
  }

  const server=createServer({requestTimeout:10000},(request,response)=>{
    handle(request,response).catch(()=>{
      if(response.headersSent)response.destroy();
      else void sendJson(response,json(500,{error:'server_error'}));
    });
  });
  server.on('close',()=>{
    clearInterval(cleanup);
    rosterStore?.close();
    if(planStore)void planStore.close().catch(()=>{});
  });
  return server;
}

if(typeof process!=='undefined'&&process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const port=Number(process.env.PORT||8080);
  const host=process.env.TRIP_HOST||'127.0.0.1';
  const roomToken=normalizeRoomToken(process.env.TRIP_ROOM_TOKEN);
  const moveOrigin=process.env.TRIP_MOVE_ORIGIN;
  const rosterStore=!moveOrigin&&process.env.TRIP_ROSTER_REDIS_URL
    ?await (await import('./roster-store.mjs')).openRosterStore(process.env.TRIP_ROSTER_REDIS_URL,roomToken)
    :undefined;
  let planStore;
  if(!moveOrigin&&process.env.TRIP_PLAN_DATABASE_URL){
    const {openPostgresPlanStore,migratePlanStore}=await import('./durable-plan.mjs');
    let phase='postgres_connection';
    try{
      planStore=await openPostgresPlanStore(process.env.TRIP_PLAN_DATABASE_URL,roomToken);
      phase='migration';
      const outcome=await migratePlanStore(rosterStore?.plans,planStore);
      console.log(outcome.migrated?'Durable family itinerary cutover completed.':'Durable family itinerary connected.');
    }catch(error){
      if(planStore)await planStore.close().catch(()=>{});
      rosterStore?.close();
      const code=typeof error?.code==='string'&&/^[A-Z0-9_]{2,32}$/.test(error.code)?error.code:'unknown';
      console.error('Durable itinerary startup failed ('+phase+', '+code+').');
      process.exitCode=1;
      throw new Error('Family itinerary storage did not start.');
    }
  }
  createTripServer({roomToken,rosterStore,planStore,moveOrigin}).listen(port,host,()=>{
    console.log('Okinawa trip server listening on '+host+':'+port);
  });
}
