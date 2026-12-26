import { createServer } from 'node:http';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { memoryPlanStore,parsePlanUpdate } from './shared-plan.mjs';

const SECRET = /^[A-Za-z0-9_-]{43}$/;
const LIVE_MS = 50_000;
const RETIRED_MS = 120_000;
const SESSION_MS = 15 * 60_000;
const MAX_ACTIVE = 12;
const MAX_RETIRED = 120;
const MAX_MEMBERS = 40;
const BODY_LIMIT = 1024;
const FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/assets/trip.css', ['assets/trip.css', 'text/css; charset=utf-8']],
  ['/assets/okinawa-coast.jpg', ['assets/okinawa-coast.jpg', 'image/jpeg']],
  ['/assets/itinerary.js', ['assets/itinerary.js', 'text/javascript; charset=utf-8']],
  ['/assets/room-access.js', ['assets/room-access.js', 'text/javascript; charset=utf-8']],
  ['/assets/family-map.js', ['assets/family-map.js', 'text/javascript; charset=utf-8']],
  ['/vendor/leaflet.js', ['node_modules/leaflet/dist/leaflet.js', 'text/javascript; charset=utf-8']],
  ['/vendor/leaflet.css', ['node_modules/leaflet/dist/leaflet.css', 'text/css; charset=utf-8']],
  ['/vendor/images/layers.png', ['node_modules/leaflet/dist/images/layers.png', 'image/png']],
  ['/vendor/images/layers-2x.png', ['node_modules/leaflet/dist/images/layers-2x.png', 'image/png']],
]);

const digest = value => createHash('sha256').update(value).digest();

function normalizeRoomToken(value){
  if(SECRET.test(value??''))return value;
  if(/^[A-Za-z0-9+/]{43}=$/.test(value??''))return Buffer.from(value,'base64').toString('base64url');
  throw new Error('TRIP_ROOM_TOKEN must contain a 32-byte base64url or base64 token.');
}

function json(response, status, body) {
  response.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  response.end(JSON.stringify(body));
}

async function readBody(request,limit=BODY_LIMIT) {
  if(request.headers['content-type']?.split(';')[0]!=='application/json')return null;
  let size=0;
  const chunks=[];
  for await(const chunk of request){
    size+=chunk.length;
    if(size>limit)return null;
    chunks.push(chunk);
  }
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return null;}
}

function displayName(value) {
  const name=typeof value==='string'?value.trim():'';
  return name&&name.length<=24&&!/[\p{Cc}\p{Cf}]/u.test(name)?name:null;
}

function validPosition(body) {
  return body&&Number.isFinite(body.lat)&&Math.abs(body.lat)<=90&&
    Number.isFinite(body.lng)&&Math.abs(body.lng)<=180&&
    Number.isFinite(body.accuracy)&&body.accuracy>=0&&body.accuracy<=100000;
}

export function createTripServer({roomToken,now=Date.now,rosterStore,planStore}={}) {
  const roomDigest=digest(normalizeRoomToken(roomToken));
  const plans=planStore??rosterStore?.plans??memoryPlanStore();
  const planStorage=planStore?'postgres':rosterStore?'redis':'memory';
  const profiles=rosterStore?.profiles??new Map();
  const sessions=new Map();
  const retired=new Map();
  const expire=()=>{
    const time=now();
    for(const [id,session] of sessions){
      if(time-session.touchedAt>=SESSION_MS)sessions.delete(id);
      else if(session.position&&time-session.position.updatedAt>=LIVE_MS)session.position=null;
    }
    for(const [id,until] of retired)if(time>=until)retired.delete(id);
  };
  const cleanup=setInterval(expire,5000);
  cleanup.unref();

  function saveProfile(id,profile){
    profiles.set(id,profile);
    return rosterStore?.write(id,profile);
  }

  function memberState(id,profile){
    if(sessions.get(id)?.position)return 'sharing';
    if(profile.lastPositionAt===null)return 'never';
    return profile.stopped?'stopped':'stale';
  }

  function retire(id,lease,time){
    const key=id+':'+lease;
    if(!retired.has(key)&&retired.size>=MAX_RETIRED)return false;
    retired.set(key,time+RETIRED_MS);
    return true;
  }

  function allowedRoom(request){
    const auth=request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    return !!auth&&timingSafeEqual(roomDigest,digest(auth));
  }

  function getDeviceId(request){
    const device=request.headers['x-device-key'];
    if(!SECRET.test(typeof device==='string'?device:''))return null;
    return createHmac('sha256',roomDigest).update(device).digest('base64url');
  }

  async function familyPlan(request,response){
    if(!allowedRoom(request))return json(response,401,{error:'invalid_invite'});
    const snapshot=plan=>({
      exists:!!plan,revision:plan?.revision??0,entries:plan?.entries??{},
    });
    if(request.method==='GET')return json(response,200,snapshot(await plans.read()));
    if(request.method!=='PUT')return json(response,405,{error:'method_not_allowed'});
    const update=parsePlanUpdate(await readBody(request,640*1024));
    if(!update)return json(response,400,{error:'invalid_plan'});
    const plan={revision:update.revision+1,entries:update.entries};
    const outcome=await plans.write(plan,update.revision);
    if(outcome==='conflict')return json(response,409,{error:'plan_changed'});
    if(outcome==='migrating')return json(response,503,{error:'plan_migrating'});
    return json(response,200,snapshot(plan));
  }

  async function family(request,response,isProfile){
    if(!allowedRoom(request))return json(response,401,{error:'invalid_invite'});
    expire();
    const method=request.method;
    if(method==='GET'&&!isProfile){
      const members=[];
      for(const [id,session] of sessions){
        const profile=profiles.get(id);
        if(session.position&&profile)members.push({id,name:profile.name,...session.position});
      }
      const roster=[...profiles].map(([id,profile])=>({
        id,name:profile.name,lastPositionAt:profile.lastPositionAt,state:memberState(id,profile),
      }));
      return json(response,200,{serverTime:now(),members,roster});
    }
    if(!['POST','PUT','PATCH','DELETE'].includes(method))return json(response,405,{error:'method_not_allowed'});

    const id=getDeviceId(request);
    if(!id)return json(response,400,{error:'invalid_device'});
    if(isProfile){
      if(method==='PUT'){
        const name=displayName((await readBody(request))?.name);
        if(!name)return json(response,400,{error:'invalid_name'});
        const profile=profiles.get(id);
        if(!profile&&profiles.size>=MAX_MEMBERS)return json(response,429,{error:'roster_full'});
        await saveProfile(id,{lastPositionAt:null,stopped:false,...profile,name});
        return json(response,200,{id});
      }
      if(method==='DELETE'){
        const session=sessions.get(id);
        if(session&&!retire(id,session.lease,now()))return json(response,429,{error:'room_busy'});
        sessions.delete(id);
        profiles.delete(id);
        await rosterStore?.remove(id);
        return json(response,200,{ok:true});
      }
      return json(response,405,{error:'method_not_allowed'});
    }

    const share=request.headers['x-share-key'];
    if(!SECRET.test(typeof share==='string'?share:''))return json(response,400,{error:'share_key_required'});
    const lease=digest(share).toString('base64url');
    const retirement=id+':'+lease;
    const body=method==='DELETE'?null:await readBody(request);
    if((method==='POST'||method==='PUT')&&!validPosition(body))return json(response,400,{error:'invalid_position'});
    const name=method==='DELETE'?null:displayName(body?.name);
    if(method!=='DELETE'&&!name)return json(response,400,{error:'invalid_name'});
    expire();
    const time=now();
    let session=sessions.get(id);
    const profile=profiles.get(id);

    if(method==='DELETE'){
      const removed=session?.lease===lease;
      const retiredNow=retire(id,lease,time);
      if(removed){
        sessions.delete(id);
        if(profile)await saveProfile(id,{...profile,stopped:true});
      }
      if(!removed&&!retiredNow)return json(response,429,{error:'room_busy'});
      return json(response,200,{ok:true});
    }
    if(retired.has(retirement))return json(response,409,{error:session?'share_replaced':'share_inactive'});
    if(method==='POST'){
      if(!session&&sessions.size>=MAX_ACTIVE)return json(response,429,{error:'room_full'});
      if(!profile&&profiles.size>=MAX_MEMBERS)return json(response,429,{error:'roster_full'});
      if(session&&session.lease!==lease&&!retire(id,session.lease,time))return json(response,429,{error:'room_busy'});
      if(!session||session.lease!==lease){
        session={lease,touchedAt:time,position:null};
        sessions.set(id,session);
      }
    }else if(session?.lease!==lease){
      return json(response,409,{error:session?'share_replaced':'share_inactive'});
    }
    if(method==='PATCH'){
      await saveProfile(id,{...profile,name});
      return json(response,200,{id});
    }
    session.touchedAt=time;
    session.position={lat:body.lat,lng:body.lng,accuracy:body.accuracy,updatedAt:time};
    await saveProfile(id,{name:profile?.name??name,lastPositionAt:time,stopped:false});
    return json(response,200,{id});
  }

  async function handle(request,response){
    response.setHeader('X-Content-Type-Options','nosniff');
    response.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
    response.setHeader('Permissions-Policy','geolocation=(self)');
    const pathname=new URL(request.url,'http://local').pathname;
    if(pathname==='/healthz'&&request.method==='GET')return json(response,200,{ok:true,planStorage});
    if(pathname==='/api/family'||pathname==='/api/family/profile')return family(request,response,pathname.endsWith('/profile'));
    if(pathname==='/api/family/itinerary')return familyPlan(request,response);
    const file=FILES.get(pathname);
    if(!file||!['GET','HEAD'].includes(request.method))return json(response,404,{error:'not_found'});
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
      else json(response,500,{error:'server_error'});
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
  const rosterStore=process.env.TRIP_ROSTER_REDIS_URL
    ?await (await import('./roster-store.mjs')).openRosterStore(process.env.TRIP_ROSTER_REDIS_URL,roomToken)
    :undefined;
  let planStore;
  if(process.env.TRIP_PLAN_DATABASE_URL){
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
  createTripServer({roomToken,rosterStore,planStore}).listen(port,host,()=>{
    console.log('Okinawa trip server listening on '+host+':'+port);
  });
}
