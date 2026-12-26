import { DurableObject } from 'cloudflare:workers';
import { neon } from '@neondatabase/serverless';
import { createFamilyApi,displayName,json,normalizeRoomToken,roomAuthorized } from '../family-api.mjs';
import { planRoomId,postgresPlanQueries } from '../postgres-plan-queries.mjs';

const profilePrefix='profile:';
const profileKey=id=>profilePrefix+id;

async function loadRoster(storage,legacyOrigin,roomToken){
  if(!await storage.get('rosterInitialized')){
    const initial={rosterInitialized:true};
    if(legacyOrigin){
      const response=await fetch(new URL('/api/family/migration-roster',legacyOrigin),{
        headers:{Authorization:'Bearer '+roomToken},
        signal:AbortSignal.timeout(20_000),
        redirect:'error',
      });
      if(!response.ok)throw new Error('Cannot read the existing family roster.');
      const {roster}=await response.json();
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
  return {
    profiles:new Map([...records].map(([key,value])=>[key.slice(profilePrefix.length),value])),
    write:(id,profile)=>storage.put(profileKey(id),profile),
    remove:id=>storage.delete(profileKey(id)),
  };
}

export class FamilyRoom extends DurableObject {
  constructor(ctx,env){
    super(ctx,env);
    const roomToken=normalizeRoomToken(env.TRIP_ROOM_TOKEN);
    this.api=ctx.blockConcurrencyWhile(async()=>{
      const rosterStore=await loadRoster(ctx.storage,env.TRIP_LEGACY_ORIGIN,roomToken);
      return createFamilyApi({roomToken,rosterStore});
    });
  }

  async fetch(request){
    return (await this.api).family(request,new URL(request.url).pathname==='/api/family/profile');
  }
}

export default {
  async fetch(request,env){
    const {pathname}=new URL(request.url);
    const isPlan=pathname==='/api/family/itinerary';
    const isMap=pathname==='/api/family'||pathname==='/api/family/profile';
    if(pathname==='/healthz'&&request.method==='GET'){
      return json(200,{ok:true,planStorage:'postgres',hosting:'cloudflare'});
    }
    if(!isPlan&&!isMap)return json(404,{error:'not_found'});
    try{
      const roomToken=normalizeRoomToken(env.TRIP_ROOM_TOKEN);
      if(!roomAuthorized(request,roomToken))return json(401,{error:'invalid_invite'});
      const roomId=planRoomId(roomToken);
      if(isMap)return await env.FAMILY_ROOMS.getByName(roomId).fetch(request);
      const sql=neon(env.TRIP_PLAN_DATABASE_URL,{fetchOptions:{signal:AbortSignal.timeout(6500)}});
      const plans=postgresPlanQueries((text,values)=>sql.query(text,values,{fullResults:true}),roomId);
      return await createFamilyApi({roomToken,plans}).familyPlan(request);
    }catch{
      console.error(isPlan?'Family itinerary request failed.':'Family map request failed.');
      return json(503,{error:'service_unavailable'});
    }
  },
};
