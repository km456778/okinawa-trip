import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash,createHmac,randomBytes } from 'node:crypto';
import { createTripServer } from '../server.mjs';
import { createFamilyApi,dispatchFamily } from '../family-api.mjs';
import { memoryPlanStore } from '../shared-plan.mjs';

const secret=()=>randomBytes(32).toString('base64url');
const room=secret();
let time=100000;
const server=createTripServer({roomToken:Buffer.from(room,'base64url').toString('base64'),now:()=>time});
let origin;

before(async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  origin='http://127.0.0.1:'+server.address().port;
});
after(async()=>{await new Promise(resolve=>server.close(resolve));});

function request(method,{roomToken=room,key,share,body,profile=false}={}){
  const headers={Authorization:'Bearer '+roomToken};
  if(key)headers['X-Device-Key']=key;
  if(share)headers['X-Share-Key']=share;
  if(body)headers['Content-Type']='application/json';
  return fetch(origin+'/api/family'+(profile?'/profile':''),{method,headers,body:body&&JSON.stringify(body)});
}

test('requires a valid invite and validates submitted coordinates',async()=>{
  assert.equal((await fetch(origin+'/api/family')).status,401);
  assert.equal((await request('GET',{roomToken:secret()})).status,401);
  assert.equal((await request('PUT',{roomToken:secret(),key:secret(),profile:true,body:{name:'外人'}})).status,401);
  const invalid=await request('POST',{key:secret(),share:secret(),body:{name:'A',lat:91,lng:127,accuracy:5}});
  assert.equal(invalid.status,400);
  assert.deepEqual((await (await request('GET')).json()).members,[]);
});

test('keeps the family roster independent from positions and preserves the last update',async()=>{
  const key=secret(),share=secret();
  const profileOptions={key,profile:true};
  const roomState=async()=>(await request('GET')).json();
  const registered=await request('PUT',{...profileOptions,body:{name:'只看地圖'}});
  assert.equal(registered.status,200);
  const {id}=await registered.json();
  const rosterMember=async()=>(await roomState()).roster.find(member=>member.id===id);
  assert.deepEqual(await rosterMember(),{id,name:'只看地圖',state:'never',lastPositionAt:null});
  assert.equal((await roomState()).members.length,0);
  const position={name:'只看地圖',lat:26.32,lng:127.8,accuracy:10};
  assert.equal((await request('POST',{key,share,body:position})).status,200);
  const firstTime=time;
  const live=await rosterMember();
  assert.deepEqual(live,{id,name:'只看地圖',state:'sharing',lastPositionAt:firstTime});
  time+=50000;
  assert.equal((await roomState()).members.length,0);
  assert.deepEqual(await rosterMember(),{...live,state:'stale'});
  assert.equal((await request('PUT',{key,share,body:position})).status,200);
  const lastTime=time;
  assert.equal((await request('DELETE',{key,share})).status,200);
  time+=5000;
  assert.equal((await request('PUT',{...profileOptions,body:{name:'改名後'}})).status,200);
  assert.deepEqual(await rosterMember(),{id,name:'改名後',state:'stopped',lastPositionAt:lastTime});
  assert.equal((await roomState()).members.length,0);
  assert.equal((await request('DELETE',profileOptions)).status,200);
  assert.equal(await rosterMember(),undefined);
});

test('shares only latest positions, stops one device, and expires silent devices',async()=>{
  const first=secret(),second=secret(),other=secret();
  const firstShare=secret(),secondShare=secret();
  const a={name:'成員甲',lat:26.2,lng:127.7,accuracy:6};
  const b={name:'成員乙',lat:26.5,lng:127.9,accuracy:10};
  const firstId=(await (await request('POST',{key:first,share:firstShare,body:a})).json()).id;
  const secondId=(await (await request('POST',{key:second,share:secondShare,body:b})).json()).id;
  assert.notEqual(firstId,first);
  assert.notEqual(firstId,secondId);
  await request('PUT',{key:first,share:firstShare,body:{...a,lat:26.3}});
  const read=await request('GET');
  assert.equal(read.headers.get('Cache-Control'),'no-store');
  const list=(await read.json()).members;
  assert.equal(list.length,2);
  assert.equal(list.find(member=>member.id===firstId).lat,26.3);

  assert.equal((await request('DELETE',{key:other,share:firstShare})).status,200);
  assert.equal((await (await request('GET')).json()).members.length,2);
  assert.equal((await request('DELETE',{key:first,share:firstShare})).status,200);
  assert.equal((await request('PUT',{key:first,share:firstShare,body:a})).status,409);
  assert.deepEqual((await (await request('GET')).json()).members.map(member=>member.id),[secondId]);
  time+=50000;
  assert.deepEqual((await (await request('GET')).json()).members,[]);
  assert.equal((await request('PUT',{key:second,share:secondShare,body:b})).status,200);
  assert.equal((await request('DELETE',{key:second,share:secondShare})).status,200);
});

test('uses one marker per device and rejects old tabs after starting a new share',async()=>{
  const key=secret(),oldShare=secret(),newShare=secret(),reopenedShare=secret();
  const a={name:'成員甲',lat:26.2,lng:127.7,accuracy:6};
  const open=await request('POST',{key,share:oldShare,body:a});
  assert.equal(open.status,200);
  const original=(await open.json()).id;
  const replace=await request('POST',{key,share:newShare,body:{...a,lat:26.3}});
  assert.equal((await replace.json()).id,original);
  assert.equal((await request('PUT',{key,share:oldShare,body:a})).status,409);
  assert.equal((await request('POST',{key,share:oldShare,body:a})).status,409);
  assert.equal((await request('DELETE',{key,share:oldShare})).status,200);
  const members=async()=>(await (await request('GET')).json()).members;
  assert.equal((await members()).length,1);
  assert.equal((await members())[0].lat,26.3);
  const beforeRename=(await members())[0].updatedAt;
  time+=10000;
  assert.equal((await request('PATCH',{key,share:oldShare,body:{name:'過期分頁'}})).status,409);
  assert.equal((await request('PATCH',{key,share:newShare,body:{name:'新暱稱'}})).status,200);
  assert.equal((await members())[0].name,'新暱稱');
  assert.equal((await members())[0].updatedAt,beforeRename);
  assert.equal((await request('DELETE',{key,share:newShare})).status,200);
  assert.equal((await members()).length,0);
  const reopened=await request('POST',{key,share:reopenedShare,body:a});
  assert.equal((await reopened.json()).id,original);
  assert.equal((await request('DELETE',{key,share:reopenedShare})).status,200);
});

test('serves the page and Leaflet without exposing the data or source tree',async()=>{
  assert.equal((await (await fetch(origin+'/healthz')).json()).ok,true);
  assert.equal((await fetch(origin+'/')).status,200);
  assert.equal((await fetch(origin+'/assets/itinerary.js')).status,200);
  assert.equal((await fetch(origin+'/vendor/leaflet.js')).status,200);
  assert.equal((await fetch(origin+'/src/data.json')).status,404);
  assert.equal((await fetch(origin+'/.git/config')).status,404);
});

test('exports only an authorized roster for the move, with no coordinates',async()=>{
  const key=secret(),share=secret();
  const profile={name:'搬移名單驗收',lat:26.37,lng:127.74,accuracy:10};
  assert.equal((await request('POST',{key,share,body:profile})).status,200);
  const endpoint=origin+'/api/family/migration-roster';
  assert.equal((await fetch(endpoint)).status,401);
  const exported=await (await fetch(endpoint,{headers:{Authorization:'Bearer '+room}})).json();
  assert.deepEqual(Object.keys(exported),['roster']);
  const member=exported.roster.find(({name})=>name===profile.name);
  assert.equal(member.state,'sharing');
  assert.deepEqual(Object.keys(member).sort(),['id','lastPositionAt','name','state']);
  assert.equal((await request('DELETE',{key,profile:true})).status,200);
});

test('offers the old-origin draft transfer and lets users return to the original planner',async()=>{
  const moving=createTripServer({roomToken:room,moveOrigin:'https://fixture.workers.dev'});
  await new Promise(resolve=>moving.listen(0,'127.0.0.1',resolve));
  try{
    const host='http://127.0.0.1:'+moving.address().port;
    const bridge=await fetch(host+'/');
    assert.equal(bridge.status,200);
    assert.equal(bridge.headers.get('Cache-Control'),'no-store');
    assert.match(await bridge.text(),/<meta name="legacy-target" content="https:\/\/fixture\.workers\.dev">/);
    assert.match(await (await fetch(host+'/?legacy=1')).text(),/id="plan-import"/);
    assert.equal((await fetch(host+'/assets/site-move.js')).status,200);
  }finally{await new Promise(resolve=>moving.close(resolve));}
});

test('lets invited family members co-edit one itinerary and protects it from stale writes',async()=>{
  const editor=secret(),viewer=secret();
  const planRequest=(method,{key,token=room,body}={})=>{
    const headers={Authorization:'Bearer '+token,'X-Device-Key':key??''};
    if(body)headers['Content-Type']='application/json';
    return fetch(origin+'/api/family/itinerary',{method,headers,body:body&&JSON.stringify(body)});
  };
  const first={revision:0,entries:{'4/10':[{id:'sample',ref:'bise',custom:'',time:'09:30',duration:60,note:'集合'}]}};
  assert.equal((await planRequest('GET',{key:viewer,token:secret()})).status,401);
  assert.equal((await planRequest('GET',{key:viewer})).status,200);
  assert.equal((await (await planRequest('GET',{key:viewer})).json()).exists,false);
  const published=await planRequest('PUT',{key:editor,body:first});
  assert.equal(published.status,200);
  assert.equal((await published.json()).revision,1);
  const read=await planRequest('GET',{key:viewer});
  assert.equal(read.headers.get('Cache-Control'),'no-store');
  assert.deepEqual(await read.json(),{exists:true,revision:1,entries:first.entries});
  assert.equal((await planRequest('PUT',{key:viewer,token:secret(),body:{...first,revision:1}})).status,401);
  assert.equal((await planRequest('PUT',{key:editor,body:first})).status,409);
  const invalid={revision:1,entries:{'4/10':[{...first.entries['4/10'][0],time:'31:00'}]}};
  assert.equal((await planRequest('PUT',{key:editor,body:invalid})).status,400);
  assert.equal((await planRequest('PUT',{key:viewer,body:{revision:1,entries:{'4/11':first.entries['4/10']}}})).status,200);
  assert.equal((await (await planRequest('GET',{key:editor})).json()).entries['4/11'][0].id,'sample');
});

test('lets invited devices read a Google Maps link and share it as part of an itinerary',async()=>{
  const link='https://www.google.com/maps/place/%E9%82%A3%E9%9C%B8/data=!3d26.214!4d127.684';
  const headers={Authorization:'Bearer '+room,'Content-Type':'application/json'};
  const lookup=origin+'/api/family/map-link';
  const body=JSON.stringify({url:link});
  assert.equal((await fetch(lookup,{method:'POST',headers:{'Content-Type':'application/json'},body})).status,401);
  const parsed=await fetch(lookup,{method:'POST',headers,body});
  assert.equal(parsed.status,200);
  const {name,map}=await parsed.json();
  assert.equal(name,'那霸');
  assert.equal(map.lat,26.214);
  const url=origin+'/api/family/itinerary';
  const {revision,entries}=await (await fetch(url,{headers})).json();
  const stop={id:'map-example',ref:'',custom:name,time:'12:00',duration:30,note:'',map};
  const next={...entries,'4/14':[stop]};
  assert.equal((await fetch(url,{method:'PUT',headers,body:JSON.stringify({revision,entries:next})})).status,200);
  const secondPhone=await fetch(url,{headers:{Authorization:'Bearer '+room,'X-Device-Key':secret()}});
  assert.deepEqual((await secondPhone.json()).entries['4/14'],[stop]);
});

test('binds management to one device and rotates invites without changing the room or its itinerary',async()=>{
  const initial=secret(),adminDevice=secret(),guestDevice=secret();
  const roomDigest=createHash('sha256').update(initial).digest();
  const adminId=createHmac('sha256',roomDigest).update(adminDevice).digest('base64url');
  let persisted;
  const plans=memoryPlanStore(),profiles=new Map(),removedProfiles=new Set();
  const startApi=()=>createFamilyApi({
    roomToken:initial,adminId,plans,rosterStore:{profiles,removedProfiles,write:async()=>{},remove:async()=>{}},
    inviteStore:{initial:persisted,write:async token=>{persisted=token;}},
  });
  let api=startApi();
  const call=(path,method='GET',{key=guestDevice,invite=initial,body}={})=>{
    const headers={'X-Device-Key':key};
    if(invite)headers.Authorization='Bearer '+invite;
    if(body)headers['Content-Type']='application/json';
    return dispatchFamily(api,new Request('http://test'+path,{
      method,headers,body:body&&JSON.stringify(body),
    }),path);
  };
  const family='/api/family',profile=family+'/profile',plan=family+'/itinerary',settings=family+'/admin/invitation';
  const guest=await call(profile,'PUT',{body:{name:'可以共編的家人'}});
  const guestId=(await guest.json()).id;
  await call(profile,'PUT',{key:adminDevice,body:{name:'裝置管理員'}});
  assert.equal((await (await call(family)).json()).canManage,false);
  assert.equal((await (await call(family,'GET',{key:adminDevice})).json()).canManage,true);
  assert.equal((await call(settings,'GET',{key:adminId,invite:''})).status,403);
  assert.equal((await call(settings,'PUT')).status,403);
  assert.equal((await call(family+'/members/'+guestId,'DELETE')).status,403);
  assert.equal((await call(family+'/members/'+adminId,'DELETE',{key:adminDevice})).status,409);
  assert.equal((await call(family+'/members/'+guestId,'DELETE',{key:adminDevice})).status,200);
  assert.equal((await call(profile,'PUT',{body:{name:'自動註冊'}})).status,409);
  assert.equal(await call(profile,'PUT',{body:{name:'手動重新加入',manual:true}}).then(r=>r.status),200);
  const entries={'4/10':[{id:'proof',ref:'bise',custom:'',time:'10:10',duration:25,note:'原行程'}]};
  assert.equal((await call(plan,'PUT',{body:{revision:0,entries}})).status,200);
  const rotated=await call(settings,'PUT',{key:adminDevice});
  assert.equal(rotated.status,200);
  const {invitation}=await rotated.json();
  assert.notEqual(invitation,initial);
  assert.equal((await call(family)).status,401);
  assert.equal((await call(plan)).status,401);
  api=startApi();
  assert.deepEqual(await (await call(settings,'GET',{key:adminDevice,invite:''})).json(),{invitation});
  assert.deepEqual(await (await call(plan,'GET',{invite:invitation})).json(),{exists:true,revision:1,entries});
  assert.equal((await (await call(family,'GET',{invite:invitation,key:adminDevice})).json()).viewerId,adminId);
});
