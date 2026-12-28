import { normalizePlanMap } from './assets/google-maps.mjs';

const DAY=/^(?:[1-9]|1[0-2])\/(?:[1-9]|[12][0-9]|3[01])$/;
const ID=/^[a-zA-Z0-9_-]{1,64}$/;
const TIME=/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;

export function parsePlanUpdate(body){
  const {revision,entries}=body??{};
  if(!Number.isSafeInteger(revision)||revision<0||!entries||Array.isArray(entries)||typeof entries!=='object')return null;
  const days=Object.entries(entries);
  if(days.length>14)return null;
  const plan={};
  const used=new Set();
  for(const [day,items] of days){
    if(!DAY.test(day)||!Array.isArray(items)||items.length>40)return null;
    plan[day]=[];
    for(const item of items){
      if(!item||typeof item!=='object')return null;
      const {id,ref,custom,time,duration,note}=item;
      if(typeof id!=='string'||!ID.test(id)||used.has(id))return null;
      if(typeof ref!=='string'||(ref&&!ID.test(ref)))return null;
      if(typeof custom!=='string'||custom.length>80||(!ref&&!custom.trim()))return null;
      if(typeof time!=='string'||(time&&!TIME.test(time)))return null;
      if(!Number.isInteger(duration)||duration<5||duration>1440)return null;
      if(typeof note!=='string'||note.length>180)return null;
      used.add(id);
      const map=item.map===undefined?undefined:normalizePlanMap(item.map);
      if(item.map!==undefined&&(!map||ref))return null;
      plan[day].push({id,ref,custom,time,duration,note,...(map?{map}:{})});
    }
  }
  return {revision,entries:plan};
}
export function memoryPlanStore(){
  let plan=null;
  return {
    read:()=>plan,
    write:(record,expected)=>{
      if((plan?.revision??0)!==expected)return 'conflict';
      plan=record;
      return 'ok';
    },
  };
}
