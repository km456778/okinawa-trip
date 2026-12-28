import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { parsePlanUpdate } from './shared-plan.mjs';
import { mapFromGoogleLink,resolveGoogleMapLink } from './assets/google-maps.mjs';

const SECRET = /^[A-Za-z0-9_-]{43}$/;
const LIVE_MS = 50_000;
const RETIRED_MS = 120_000;
const SESSION_MS = 15 * 60_000;
const MAX_ACTIVE = 12;
const MAX_RETIRED = 120;
const MAX_MEMBERS = 40;
const BODY_LIMIT = 1024;
const mapImportPath='/api/family/map-link';
const digest = value => createHash('sha256').update(value).digest();
export const managementInvitationPath='/api/family/admin/invitation';
const memberPath=/^\/api\/family\/members\/([A-Za-z0-9_-]{43})$/;

export function isFamilyRoute(path){
  return ['/api/family','/api/family/profile','/api/family/itinerary',mapImportPath,managementInvitationPath].includes(path)||
    memberPath.test(path);
}

export function dispatchFamily(api,request,path){
  if(path==='/api/family/itinerary')return api.familyPlan(request);
  if(path===mapImportPath)return api.importMap(request);
  if(path===managementInvitationPath)return api.manageInvitation(request);
  const member=path.match(memberPath);
  return member?api.manageMember(request,member[1]):api.family(request,path==='/api/family/profile');
}

function hasRoomAuthorization(request,roomDigest){
  const auth=request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  return !!auth&&timingSafeEqual(roomDigest,digest(auth));
}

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

export function createFamilyApi({roomToken,now=Date.now,rosterStore,plans,adminId,inviteStore}){
  const identityToken=normalizeRoomToken(roomToken);
  const roomDigest=digest(identityToken);
  let invitation=inviteStore?.initial??identityToken;
  let invitationDigest=digest(invitation);
  let rotating=false;
  const allowsRoom=request=>hasRoomAuthorization(request,invitationDigest);

  const profiles=rosterStore?.profiles??new Map();
  const removedProfiles=rosterStore?.removedProfiles??new Set();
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
    removedProfiles.delete(id);
    return rosterStore?.write(id,profile);
  }

  async function removeMember(id,rememberRemoval){
    const session=sessions.get(id);
    if(session&&!retire(id,session.lease,now()))return json(429,{error:'room_busy'});
    sessions.delete(id);
    profiles.delete(id);
    if(rememberRemoval)removedProfiles.add(id);
    await rosterStore?.remove(id,rememberRemoval);
    return json(200,{ok:true});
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

  const isAdmin=id=>SECRET.test(adminId??'')&&id===adminId;

  async function manageInvitation(request){
    if(!inviteStore||!isAdmin(getDeviceId(request)))return json(403,{error:'not_admin'});
    if(request.method==='GET')return json(200,{invitation});
    if(request.method!=='PUT')return json(405,{error:'method_not_allowed'});
    if(!allowsRoom(request))return json(401,{error:'invalid_invite'});
    if(rotating)return json(409,{error:'invite_rotating'});
    rotating=true;
    try{
      const next=randomBytes(32).toString('base64url');
      await inviteStore.write(next);
      invitation=next;
      invitationDigest=digest(next);
      sessions.clear();
      retired.clear();
      return json(200,{invitation});
    }finally{
      rotating=false;
    }
  }

  async function manageMember(request,id){
    if(!allowsRoom(request))return json(401,{error:'invalid_invite'});
    if(!isAdmin(getDeviceId(request)))return json(403,{error:'not_admin'});
    if(request.method!=='DELETE')return json(405,{error:'method_not_allowed'});
    if(id===adminId)return json(409,{error:'cannot_remove_admin'});
    if(!profiles.has(id))return json(404,{error:'unknown_member'});
    expire();
    return removeMember(id,true);
  }

  async function familyPlan(request){
    if(!allowsRoom(request))return json(401,{error:'invalid_invite'});
    const snapshot=plan=>({
      exists:!!plan,revision:plan?.revision??0,entries:plan?.entries??{},
    });
    if(request.method==='GET')return json(200,snapshot(await plans.read()));
    if(request.method!=='PUT')return json(405,{error:'method_not_allowed'});
    const update=parsePlanUpdate(await readBody(request,2*1024*1024));
    if(!allowsRoom(request))return json(401,{error:'invalid_invite'});
    if(!update)return json(400,{error:'invalid_plan'});
    const plan={revision:update.revision+1,entries:update.entries};
    const outcome=await plans.write(plan,update.revision);
    if(outcome==='conflict')return json(409,{error:'plan_changed'});
    if(outcome==='migrating')return json(503,{error:'plan_migrating'});
    return json(200,snapshot(plan));
  }

  async function importMap(request){
    if(!allowsRoom(request))return json(401,{error:'invalid_invite'});
    if(request.method!=='POST')return json(405,{error:'method_not_allowed'});
    const body=await readBody(request,12*1024);
    if(!allowsRoom(request))return json(401,{error:'invalid_invite'});
    const place=mapFromGoogleLink(body?.url);
    if(!place)return json(400,{error:'invalid_maps_link'});
    if(!place.short)return json(200,place);
    let resolved;
    try{resolved=await resolveGoogleMapLink(place.map.url);}
    catch{return json(200,place);}
    return resolved?json(200,resolved):json(400,{error:'invalid_maps_link'});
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
      const viewerId=getDeviceId(request);
      return json(200,{serverTime:now(),members,roster,...(viewerId?{
        viewerId,canManage:isAdmin(viewerId),removed:removedProfiles.has(viewerId),
      }:{})});
    }
    if(!['POST','PUT','PATCH','DELETE'].includes(method))return json(405,{error:'method_not_allowed'});

    const id=getDeviceId(request);
    if(!id)return json(400,{error:'invalid_device'});
    if(isProfile){
      if(method==='PUT'){
        const body=await readBody(request);
        if(!allowsRoom(request))return json(401,{error:'invalid_invite'});
        const name=displayName(body?.name);
        if(!name)return json(400,{error:'invalid_name'});
        if(removedProfiles.has(id)&&body?.manual!==true)return json(409,{error:'member_removed'});
        const profile=profiles.get(id);
        if(!profile&&profiles.size>=MAX_MEMBERS)return json(429,{error:'roster_full'});
        await saveProfile(id,{lastPositionAt:null,stopped:false,...profile,name});
        return json(200,{id});
      }
      if(method==='DELETE'){
        if(removedProfiles.has(id))return json(200,{ok:true});
        return removeMember(id,false);
      }
      return json(405,{error:'method_not_allowed'});
    }

    const share=request.headers.get('x-share-key');
    if(!SECRET.test(typeof share==='string'?share:''))return json(400,{error:'share_key_required'});
    const lease=digest(share).toString('base64url');
    const retirement=id+':'+lease;
    const body=method==='DELETE'?null:await readBody(request);
    if(!allowsRoom(request))return json(401,{error:'invalid_invite'});
    if(removedProfiles.has(id)){
      return method==='DELETE'?json(200,{ok:true}):json(409,{error:'member_removed'});
    }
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

  return {expire,family,familyPlan,importMap,manageInvitation,manageMember};
}
