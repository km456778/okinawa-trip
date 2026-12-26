import { createHash } from 'node:crypto';

export const planRoomId=roomToken=>createHash('sha256').update(roomToken).digest('base64url');

export function postgresPlanQueries(query,roomId){
  async function stored(){
    const result=await query('SELECT revision, entries, ready FROM trip_family_itinerary WHERE room_id = $1',[roomId]);
    const row=result.rows[0];
    return row?{...row,revision:Number(row.revision)}:null;
  }
  return {
    stored,
    async read(){
      const row=await stored();
      if(!row?.ready)throw new Error('Durable itinerary is not active.');
      return row.revision?{revision:row.revision,entries:row.entries}:null;
    },
    async write(next,expected){
      const result=await query(`
        UPDATE trip_family_itinerary SET revision=$2, entries=$3::jsonb
        WHERE room_id=$1 AND ready AND revision=$4
      `,[roomId,next.revision,JSON.stringify(next.entries),expected]);
      return result.rowCount===1?'ok':'conflict';
    },
  };
}
