import { createClient } from '@redis/client';
import { createHash } from 'node:crypto';

const SAVE_PLAN=`
if redis.call('EXISTS', KEYS[2]) == 1 then return 'migrating' end
local current = redis.call('GET', KEYS[1])
if current then
  local plan = cjson.decode(current)
  if plan.revision ~= tonumber(ARGV[1]) then return 'conflict' end
elseif tonumber(ARGV[1]) ~= 0 then
  return 'conflict'
end
redis.call('SET', KEYS[1], ARGV[2])
return 'ok'
`;

const FREEZE_PLAN=`
local gate = redis.call('GET', KEYS[2])
if gate == 'sealed' then return {'sealed', ''} end
if gate and gate ~= ARGV[1] then return {'busy', ''} end
redis.call('SET', KEYS[2], ARGV[1], 'PX', 120000)
return {'locked', redis.call('GET', KEYS[1]) or ''}
`;

const SEAL_PLAN=`
if redis.call('GET', KEYS[2]) ~= ARGV[1] then return 0 end
if (redis.call('GET', KEYS[1]) or '') ~= ARGV[2] then return 0 end
redis.call('SET', KEYS[2], 'sealed')
return 1
`;

const RELEASE_PLAN=`
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
return redis.call('DEL', KEYS[1])
`;

export async function openRosterStore(url,roomToken){
  const client=createClient({url,disableOfflineQueue:true,socket:{connectTimeout:5000,reconnectStrategy:retries=>Math.min(1000*(retries+1),5000)}});
  client.on('error',()=>console.error('Family roster storage connection failed.'));
  await client.connect();
  const roomId=createHash('sha256').update(roomToken).digest('base64url');
  const key='okinawa:roster:v1:'+roomId;
  const planKey='okinawa:itinerary:v1:'+roomId;
  const gateKey=planKey+':cutover';
  try{
    const profiles=new Map(Object.entries(await client.hGetAll(key)).map(([id,value])=>[id,JSON.parse(value)]));
    return {
      profiles,
      write:(id,profile)=>client.hSet(key,id,JSON.stringify(profile)),
      remove:id=>client.hDel(key,id),
      plans:{
        read:async()=>{
          const record=await client.get(planKey);
          return record?JSON.parse(record):null;
        },
        write:(record,expected)=>client.eval(SAVE_PLAN,{
          keys:[planKey,gateKey],arguments:[String(expected),JSON.stringify(record)],
        }),
        freeze:lease=>client.eval(FREEZE_PLAN,{keys:[planKey,gateKey],arguments:[lease]}),
        seal:async(lease,snapshot)=>(await client.eval(SEAL_PLAN,{keys:[planKey,gateKey],arguments:[lease,snapshot]}))===1,
        release:lease=>client.eval(RELEASE_PLAN,{keys:[gateKey],arguments:[lease]}),
      },
      close:()=>client.destroy(),
    };
  }catch(error){
    client.destroy();
    throw error;
  }
}
