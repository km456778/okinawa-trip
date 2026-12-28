const maxUrlLength=2048;
const domains=new Set(['google.com','google.com.tw','google.co.jp','google.com.hk','google.co.uk','google.com.au','google.co.kr','google.ca']);
const redirectCodes=new Set([301,302,303,307,308]);
const mapPaths=/^\/maps(?:\/(?:place|search|dir|@|data=)[^\s]*)?\/?$/;
const placeIdPattern=/^[A-Za-z0-9_-]{1,255}$/;
const coordinateNumber='-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)';
const coordinatePair=new RegExp('^(?:loc:\\s*)?('+coordinateNumber+'),\\s*('+coordinateNumber+')$','i');
const encodedPin=new RegExp('!3d('+coordinateNumber+')!4d('+coordinateNumber+')(?=!|$)','g');
const lookupParams=new Set(['api','query','query_place_id','destination','destination_place_id','q','daddr',
  'center','ll','z','zoom','cid','ftid','data','map_action','place_id']);

export function googleMapUrl(value){
  if(typeof value!=='string'||value.length>maxUrlLength)return null;
  let url;
  try{url=new URL(value.trim());}catch{return null;}
  if(url.protocol!=='https:'||url.port||url.username||url.password||url.href.length>maxUrlLength)return null;
  url.hash='';
  const {hostname:host,pathname:path}=url;
  const short=host==='maps.app.goo.gl'&&/^\/[A-Za-z0-9_-]{4,128}\/?$/.test(path)||
    host==='goo.gl'&&/^\/maps\/[A-Za-z0-9_-]{4,128}\/?$/.test(path);
  if(short)return {url,short:true};
  const domain=host.replace(/^(?:www|maps)\./,'');
  if(!domains.has(domain)||!(mapPaths.test(path)||host.startsWith('maps.')&&path==='/'))return null;
  return {url,short:false};
}

function coordinates(lat,lng){
  return typeof lat==='number'&&typeof lng==='number'&&Number.isFinite(lat)&&Number.isFinite(lng)&&
    Math.abs(lat)<=90&&Math.abs(lng)<=180?{lat,lng}:null;
}

function coordinatesFromText(text){
  const match=text?.trim().match(coordinatePair);
  return match?coordinates(Number(match[1]),Number(match[2])):null;
}

function decodePart(value){
  try{return decodeURIComponent(value.replaceAll('+',' '));}catch{return value;}
}

export function mapFromGoogleLink(value){
  const match=googleMapUrl(value);
  if(!match)return null;
  if(match.short)return {name:'',map:{url:match.url.href},short:true};
  const {url}=match;
  for(const key of [...url.searchParams.keys()]){
    if(!lookupParams.has(key))url.searchParams.delete(key);
  }
  const parts=url.pathname.split('/').filter(Boolean);
  const direction=parts[1]==='dir'||url.searchParams.has('destination')||url.searchParams.has('daddr');
  const tail=parts.slice(2).filter(part=>!part.startsWith('@')&&!part.startsWith('data='));
  const text=(direction
    ?url.searchParams.get('destination')||url.searchParams.get('daddr')||decodePart(tail.at(-1)??'')
    :parts[1]==='place'&&tail[0]?decodePart(tail[0])
    :url.searchParams.get('query')||url.searchParams.get('q')||
      (parts[1]==='search'?decodePart(tail[0]??''):''))||'';
  const pointFromText=coordinatesFromText(text);
  let pin=pointFromText;
  if(!pin&&!direction){
    const data=[...parts.filter(part=>part.startsWith('data=')),url.searchParams.get('data')??''].join('!');
    const pins=[...new Set([...decodePart(data).matchAll(encodedPin)].map(hit=>hit[1]+','+hit[2]))];
    if(pins.length===1)pin=coordinatesFromText(pins[0]);
  }
  const placeId=url.searchParams.get(direction?'destination_place_id':'query_place_id')||url.searchParams.get('place_id');
  const name=pointFromText?'':text.replace(/[\p{Cc}\p{Cf}]/gu,'').trim().slice(0,80);
  return {name,map:{url:url.href,...pin,...(placeIdPattern.test(placeId??'')?{placeId}:{})},short:false};
}

export function normalizePlanMap(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const parsed=mapFromGoogleLink(value.url);
  if(!parsed)return null;
  const supplied='lat' in value||'lng' in value;
  const point=supplied?coordinates(value.lat,value.lng):null;
  if(supplied&&!point)return null;
  return {...parsed.map,...point};
}

export async function resolveGoogleMapLink(value,{fetchLink=fetch,signal=AbortSignal.timeout(5000)}={}){
  const initial=mapFromGoogleLink(value);
  if(!initial||!initial.short)return initial;
  let current=initial.map.url;
  const seen=new Set();
  for(let hop=0;hop<5&&!seen.has(current);hop++){
    seen.add(current);
    const response=await fetchLink(current,{redirect:'manual',signal});
    const next=response.headers.get('location');
    await response.body?.cancel();
    if(!redirectCodes.has(response.status)||!next)return initial;
    const parsed=mapFromGoogleLink(new URL(next,current).href);
    if(!parsed)return null;
    if(!parsed.short)return parsed;
    current=parsed.map.url;
  }
  return initial;
}
