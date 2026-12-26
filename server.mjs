import { createServer } from 'node:http';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const SECRET = /^[A-Za-z0-9_-]{43}$/;
const LIVE_MS = 50_000;
const RETIRED_MS = 120_000;
const SESSION_MS = 15 * 60_000;
const MAX_ACTIVE = 12;
const MAX_RETIRED = 120;
const BODY_LIMIT = 1024;
const FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/assets/trip.css', ['assets/trip.css', 'text/css; charset=utf-8']],
  ['/assets/okinawa-coast.jpg', ['assets/okinawa-coast.jpg', 'image/jpeg']],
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

async function readBody(request) {
  if(request.headers['content-type']?.split(';')[0]!=='application/json')return null;
  let size=0;
  const chunks=[];
  for await(const chunk of request){
    size+=chunk.length;
    if(size>BODY_LIMIT)return null;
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

export function createTripServer({roomToken,now=Date.now}={}) {
  const roomDigest=digest(normalizeRoomToken(roomToken));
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

  async function family(request,response){
    const auth=request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if(!auth||!timingSafeEqual(roomDigest,digest(auth)))return json(response,401,{error:'invalid_invite'});
    expire();
    const method=request.method;
    if(method==='GET'){
      const members=[];
      for(const [id,session] of sessions){
        if(session.position)members.push({id,name:session.name,...session.position});
      }
      return json(response,200,{serverTime:now(),members});
    }
    if(!['POST','PUT','PATCH','DELETE'].includes(method))return json(response,405,{error:'method_not_allowed'});

    const device=request.headers['x-device-key'];
    if(!SECRET.test(typeof device==='string'?device:''))return json(response,400,{error:'invalid_device'});
    const share=request.headers['x-share-key'];
    if(!SECRET.test(typeof share==='string'?share:''))return json(response,400,{error:'share_key_required'});
    const id=createHmac('sha256',roomDigest).update(device).digest('base64url');
    const lease=digest(share).toString('base64url');
    const retirement=id+':'+lease;
    const body=method==='DELETE'?null:await readBody(request);
    if((method==='POST'||method==='PUT')&&!validPosition(body))return json(response,400,{error:'invalid_position'});
    const name=method==='DELETE'?null:displayName(body?.name);
    if(method!=='DELETE'&&!name)return json(response,400,{error:'invalid_name'});
    expire();
    const time=now();
    let session=sessions.get(id);

    if(method==='DELETE'){
      const removed=session?.lease===lease;
      if(removed)sessions.delete(id);
      if(!retired.has(retirement)&&retired.size>=MAX_RETIRED){
        return removed?json(response,200,{ok:true}):json(response,429,{error:'room_busy'});
      }
      retired.set(retirement,time+RETIRED_MS);
      return json(response,200,{ok:true});
    }
    if(retired.has(retirement))return json(response,409,{error:session?'share_replaced':'share_inactive'});
    if(method==='POST'){
      if(!session&&sessions.size>=MAX_ACTIVE)return json(response,429,{error:'room_full'});
      if(session&&session.lease!==lease){
        if(retired.size>=MAX_RETIRED)return json(response,429,{error:'room_busy'});
        retired.set(id+':'+session.lease,time+RETIRED_MS);
      }
      if(!session||session.lease!==lease){
        session={lease,name,touchedAt:time,position:null};
        sessions.set(id,session);
      }
    }else if(session?.lease!==lease){
      return json(response,409,{error:session?'share_replaced':'share_inactive'});
    }
    session.name=name;
    if(method==='PATCH')return json(response,200,{id});
    session.touchedAt=time;
    session.position={lat:body.lat,lng:body.lng,accuracy:body.accuracy,updatedAt:time};
    return json(response,200,{id});
  }

  async function handle(request,response){
    response.setHeader('X-Content-Type-Options','nosniff');
    response.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
    response.setHeader('Permissions-Policy','geolocation=(self)');
    const pathname=new URL(request.url,'http://local').pathname;
    if(pathname==='/healthz'&&request.method==='GET')return json(response,200,{ok:true});
    if(pathname==='/api/family')return family(request,response);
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
  server.on('close',()=>clearInterval(cleanup));
  return server;
}

if(typeof process!=='undefined'&&process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const port=Number(process.env.PORT||8080);
  const host=process.env.TRIP_HOST||'127.0.0.1';
  createTripServer({roomToken:process.env.TRIP_ROOM_TOKEN}).listen(port,host,()=>{
    console.log('Okinawa trip server listening on '+host+':'+port);
  });
}
