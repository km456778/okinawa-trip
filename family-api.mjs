import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { parsePlanUpdate } from './shared-plan.mjs';

const SECRET = /^[A-Za-z0-9_-]{43}$/;
const LIVE_MS = 50_000;
const RETIRED_MS = 120_000;
const SESSION_MS = 15 * 60_000;
const MAX_ACTIVE = 12;
const MAX_RETIRED = 120;
const MAX_MEMBERS = 40;
const BODY_LIMIT = 1024;
const digest = value => createHash('sha256').update(value).digest();

function hasRoomAuthorization(request,roomDigest){
  const auth=request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  return !!auth&&timingSafeEqual(roomDigest,digest(auth));
}

export const roomAuthorized=(request,roomToken)=>hasRoomAuthorization(request,digest(roomToken));

export function normalizeRoomToken(value){
  if(SECRET.test(value??''))return value;
  if(/^[A-Za-z0-9+/]{43}=$/.test(value??''))return Buffer.from(value,'base64').toString('base64url');
  throw new Error('TRIP_ROOM_TOKEN must contain a 32-byte base64url or base64 token.');
}

export function json(status,body){
  return Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
}

async function readBody(request,limit=BODY_LIMIT) {
  if(request.headers.get('content-type')?.split(';')[0]!=='application/json')return null;
  if(!request.body)return null;
  let size=0;
  const chunks=[];
  for await(const chunk of request.body){
    size+=chunk.length;
    if(size>limit)return null;
    chunks.push(chunk);
  }
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return null;}
}

export function displayName(value) {
  const name=typeof value==='string'?value.trim():'';
  return name&&name.length<=24&&!/[\p{Cc}\p{Cf}]/u.test(name)?name:null;
}

function validPosition(body) {
  return body&&Number.isFinite(body.lat)&&Math.abs(body.lat)<=90&&
    Number.isFinite(body.lng)&&Math.abs(body.lng)<=180&&
    Number.isFinite(body.accuracy)&&body.accuracy>=0&&body.accuracy<=100000;
}

export function createFamilyApi({roomToken,now=Date.now,rosterStore,plans}){
  const roomDigest=digest(normalizeRoomToken(roomToken));
  const allowsRoom=request=>hasRoomAuthorization(request,roomDigest);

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

  function getDeviceId(request){
    const device=request.headers.get('x-device-key');
    if(!SECRET.test(typeof device==='string'?device:''))return null;
    return createHmac('sha256',roomDigest).update(device).digest('base64url');
  }

  async function familyPlan(request){
    if(!allowsRoom(request))return json(401,{error:'invalid_invite'});
    const snapshot=plan=>({
      exists:!!plan,revision:plan?.revision??0,entries:plan?.entries??{},
    });
    if(request.method==='GET')return json(200,snapshot(await plans.read()));
    if(request.method!=='PUT')return json(405,{error:'method_not_allowed'});
    const update=parsePlanUpdate(await readBody(request,640*1024));
    if(!update)return json(400,{error:'invalid_plan'});
    const plan={revision:update.revision+1,entries:update.entries};
    const outcome=await plans.write(plan,update.revision);
    if(outcome==='conflict')return json(409,{error:'plan_changed'});
    if(outcome==='migrating')return json(503,{error:'plan_migrating'});
    return json(200,snapshot(plan));
  }

  async function family(request,isProfile){
    if(!allowsRoom(request))return json(401,{error:'invalid_invite'});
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
      return json(200,{serverTime:now(),members,roster});
    }
    if(!['POST','PUT','PATCH','DELETE'].includes(method))return json(405,{error:'method_not_allowed'});

    const id=getDeviceId(request);
    if(!id)return json(400,{error:'invalid_device'});
    if(isProfile){
      if(method==='PUT'){
        const name=displayName((await readBody(request))?.name);
        if(!name)return json(400,{error:'invalid_name'});
        const profile=profiles.get(id);
        if(!profile&&profiles.size>=MAX_MEMBERS)return json(429,{error:'roster_full'});
        await saveProfile(id,{lastPositionAt:null,stopped:false,...profile,name});
        return json(200,{id});
      }
      if(method==='DELETE'){
        const session=sessions.get(id);
        if(session&&!retire(id,session.lease,now()))return json(429,{error:'room_busy'});
        sessions.delete(id);
        profiles.delete(id);
        await rosterStore?.remove(id);
        return json(200,{ok:true});
      }
      return json(405,{error:'method_not_allowed'});
    }

    const share=request.headers.get('x-share-key');
    if(!SECRET.test(typeof share==='string'?share:''))return json(400,{error:'share_key_required'});
    const lease=digest(share).toString('base64url');
    const retirement=id+':'+lease;
    const body=method==='DELETE'?null:await readBody(request);
    if((method==='POST'||method==='PUT')&&!validPosition(body))return json(400,{error:'invalid_position'});
    const name=method==='DELETE'?null:displayName(body?.name);
    if(method!=='DELETE'&&!name)return json(400,{error:'invalid_name'});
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
      if(!removed&&!retiredNow)return json(429,{error:'room_busy'});
      return json(200,{ok:true});
    }
    if(retired.has(retirement))return json(409,{error:session?'share_replaced':'share_inactive'});
    if(method==='POST'){
      if(!session&&sessions.size>=MAX_ACTIVE)return json(429,{error:'room_full'});
      if(!profile&&profiles.size>=MAX_MEMBERS)return json(429,{error:'roster_full'});
      if(session&&session.lease!==lease&&!retire(id,session.lease,time))return json(429,{error:'room_busy'});
      if(!session||session.lease!==lease){
        session={lease,touchedAt:time,position:null};
        sessions.set(id,session);
      }
    }else if(session?.lease!==lease){
      return json(409,{error:session?'share_replaced':'share_inactive'});
    }
    if(method==='PATCH'){
      await saveProfile(id,{...profile,name});
      return json(200,{id});
    }
    session.touchedAt=time;
    session.position={lat:body.lat,lng:body.lng,accuracy:body.accuracy,updatedAt:time};
    await saveProfile(id,{name:profile?.name??name,lastPositionAt:time,stopped:false});
    return json(200,{id});
  }

  return {allowsRoom,expire,family,familyPlan};
}
