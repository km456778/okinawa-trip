import { createHash,randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { parsePlanUpdate } from './shared-plan.mjs';

const SCHEMA=`
  CREATE TABLE IF NOT EXISTS trip_family_itinerary (
    room_id text PRIMARY KEY,
    revision bigint NOT NULL CHECK (revision >= 0),
    entries jsonb NOT NULL,
    ready boolean NOT NULL DEFAULT false
  )
`;

export async function openPostgresPlanStore(url,roomToken){
  const connection=new URL(url);
  if(!['postgres:','postgresql:'].includes(connection.protocol))throw new Error('Invalid itinerary database connection.');
  if(!['localhost','127.0.0.1','[::1]'].includes(connection.hostname))connection.searchParams.set('sslmode','verify-full');
  const pool=new Pool({
    connectionString:connection.href,enableChannelBinding:true,max:4,
    connectionTimeoutMillis:8000,query_timeout:15000,idleTimeoutMillis:10000,
  });
  pool.on('error',()=>console.error('Idle itinerary database connection closed.'));
  const roomId=createHash('sha256').update(roomToken).digest('base64url');
  try{await pool.query(SCHEMA);}catch(error){await pool.end();throw error;}
  async function stored(){
    const result=await pool.query('SELECT revision, entries, ready FROM trip_family_itinerary WHERE room_id = $1',[roomId]);
    const row=result.rows[0];
    return row?{...row,revision:Number(row.revision)}:null;
  }
  return {
    stored,
    async stage(plan){
      const result=await pool.query(`
        INSERT INTO trip_family_itinerary (room_id, revision, entries, ready)
        VALUES ($1, $2, $3::jsonb, false)
        ON CONFLICT (room_id) DO UPDATE SET revision=EXCLUDED.revision, entries=EXCLUDED.entries
        WHERE NOT trip_family_itinerary.ready
      `,[roomId,plan.revision,JSON.stringify(plan.entries)]);
      return result.rowCount===1;
    },
    async activate(){
      const result=await pool.query('UPDATE trip_family_itinerary SET ready=true WHERE room_id = $1',[roomId]);
      return result.rowCount===1;
    },
    async read(){
      const row=await stored();
      if(!row?.ready)throw new Error('Durable itinerary is not active.');
      return row.revision?{revision:row.revision,entries:row.entries}:null;
    },
    async write(next,expected){
      const result=await pool.query(`
        UPDATE trip_family_itinerary SET revision=$2, entries=$3::jsonb
        WHERE room_id=$1 AND ready AND revision=$4
      `,[roomId,next.revision,JSON.stringify(next.entries),expected]);
      return result.rowCount===1?'ok':'conflict';
    },
    close:()=>pool.end(),
  };
}

export async function migratePlanStore(source,target){
  if((await target.stored())?.ready)return {migrated:false};
  if(!source)throw new Error('Existing itinerary storage is required for the first cutover.');
  const lease=randomUUID();
  for(let attempt=0;attempt<10;attempt++){
    const [state,snapshot]=await source.freeze(lease);
    if(state==='busy'){
      if((await target.stored())?.ready)return {migrated:false};
      await new Promise(resolve=>setTimeout(resolve,1000));
      continue;
    }
    if(state==='sealed'){
      if(!await target.stored()||!await target.activate())throw new Error('Sealed itinerary migration has no target record.');
      return {migrated:true};
    }
    if(state!=='locked')throw new Error('Cannot lock the existing itinerary.');
    let sealed=false;
    try{
      const plan=snapshot?parsePlanUpdate(JSON.parse(snapshot)):{revision:0,entries:{}};
      if(!plan||snapshot&&plan.revision===0)throw new Error('Existing itinerary revision is invalid.');
      if(!await target.stage(plan)){
        if((await target.stored())?.ready)return {migrated:false};
        throw new Error('Cannot stage the existing itinerary.');
      }
      if(!await source.seal(lease,snapshot))throw new Error('Source changed before itinerary cutover.');
      sealed=true;
      if(!await target.activate())throw new Error('Cannot activate the durable itinerary.');
      return {migrated:true,revision:plan.revision};
    }finally{
      if(!sealed)await source.release(lease);
    }
  }
  throw new Error('Another itinerary cutover did not complete.');
}
