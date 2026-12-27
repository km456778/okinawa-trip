import { DurableObject } from 'cloudflare:workers';
import { neon } from '@neondatabase/serverless';
import { createFamilyApi,dispatchFamily,displayName,isFamilyRoute,json,managementInvitationPath,normalizeRoomToken } from '../family-api.mjs';
import { planRoomId,postgresPlanQueries } from '../postgres-plan-queries.mjs';

const profilePrefix='profile:';
const profileKey=id=>profilePrefix+id;

async function loadRoster(storage,rosterSeed){
  if(!await storage.get('rosterInitialized')){
    const initial={rosterInitialized:true};
    if(rosterSeed){
      const roster=JSON.parse(rosterSeed);
      if(!Array.isArray(roster)||roster.length>40)throw new Error('Invalid existing family roster.');
      for(const {id,name,lastPositionAt,state} of roster){
        if(!/^[A-Za-z0-9_-]{43}$/.test(id)||!displayName(name)||
            (lastPositionAt!==null&&!Number.isSafeInteger(lastPositionAt))){
          throw new Error('Invalid existing family member.');
        }
        initial[profileKey(id)]={name,lastPositionAt,stopped:state==='stopped'};
      }
    }
    await storage.put(initial);
  }
  const records=await storage.list({prefix:profilePrefix});
  const profiles=new Map(),removedProfiles=new Set();
  for(const [key,record] of records){
    const id=key.slice(profilePrefix.length);
    if(record.removed)removedProfiles.add(id);
    else profiles.set(id,record);
  }
  return {
    profiles,removedProfiles,
    write:(id,profile)=>storage.put(profileKey(id),profile),
    remove:(id,rememberRemoval)=>rememberRemoval
      ?storage.put(profileKey(id),{removed:true})
      :storage.delete(profileKey(id)),
  };
}

export class FamilyRoom extends DurableObject {
  constructor(ctx,env){
    super(ctx,env);
    const roomToken=normalizeRoomToken(env.TRIP_ROOM_TOKEN);
    this.api=ctx.blockConcurrencyWhile(async()=>{
      const storage=ctx.storage;
      const rosterStore=await loadRoster(storage,env.TRIP_INITIAL_ROSTER);
      const inviteStore={
        initial:await storage.get('currentInvite'),
        write:value=>storage.put('currentInvite',value),
      };
      const plans=postgresPlanQueries((text,values)=>neon(env.TRIP_PLAN_DATABASE_URL,{
        fetchOptions:{signal:AbortSignal.timeout(6500)},
      }).query(text,values,{fullResults:true}),planRoomId(roomToken));
      return createFamilyApi({roomToken,rosterStore,plans,adminId:env.TRIP_ROSTER_ADMIN_ID,inviteStore});
    });
  }

  async fetch(request){
    return dispatchFamily(await this.api,request,new URL(request.url).pathname);
  }
}

export default {
  async fetch(request,env){
    const {pathname}=new URL(request.url);
    if(pathname==='/healthz'&&request.method==='GET'){
      return json(200,{ok:true,planStorage:'postgres',hosting:'cloudflare'});
    }
    if(!isFamilyRoute(pathname))return json(404,{error:'not_found'});
    if(pathname!==managementInvitationPath&&!/^Bearer [A-Za-z0-9_-]{43}$/.test(request.headers.get('authorization')??'')){
      return json(401,{error:'invalid_invite'});
    }
    if(pathname===managementInvitationPath&&!/^[A-Za-z0-9_-]{43}$/.test(request.headers.get('x-device-key')??'')){
      return json(403,{error:'not_admin'});
    }
    try{
      const roomToken=normalizeRoomToken(env.TRIP_ROOM_TOKEN);
      return await env.FAMILY_ROOMS.getByName(planRoomId(roomToken)).fetch(request);
    }catch{
      console.error('Family room request failed.');
      return json(503,{error:'service_unavailable'});
    }
  },
};
