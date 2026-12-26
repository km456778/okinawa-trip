import { createClient } from '@redis/client';
import { createHash } from 'node:crypto';

export async function openRosterStore(url,roomToken){
  const client=createClient({url,disableOfflineQueue:true,socket:{connectTimeout:5000,reconnectStrategy:retries=>Math.min(1000*(retries+1),5000)}});
  client.on('error',()=>console.error('Family roster storage connection failed.'));
  await client.connect();
  const key='okinawa:roster:v1:'+createHash('sha256').update(roomToken).digest('base64url');
  try{
    const profiles=new Map(Object.entries(await client.hGetAll(key)).map(([id,value])=>[id,JSON.parse(value)]));
    return {
      profiles,
      write:(id,profile)=>client.hSet(key,id,JSON.stringify(profile)),
      remove:id=>client.hDel(key,id),
      close:()=>client.destroy(),
    };
  }catch(error){
    client.destroy();
    throw error;
  }
}
