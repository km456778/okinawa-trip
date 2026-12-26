import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTripServer } from '../server.mjs';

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

function request(method,{roomToken=room,key,body}={}){
  const headers={Authorization:'Bearer '+roomToken};
  if(key)headers['X-Device-Key']=key;
  if(body)headers['Content-Type']='application/json';
  return fetch(origin+'/api/family',{method,headers,body:body&&JSON.stringify(body)});
}

test('requires a valid invite and validates submitted coordinates',async()=>{
  assert.equal((await fetch(origin+'/api/family')).status,401);
  assert.equal((await request('GET',{roomToken:secret()})).status,401);
  const invalid=await request('PUT',{key:secret(),body:{name:'A',lat:91,lng:127,accuracy:5}});
  assert.equal(invalid.status,400);
  assert.deepEqual((await (await request('GET')).json()).members,[]);
});

test('shares only latest positions, stops one device, and expires silent devices',async()=>{
  const first=secret(),second=secret(),other=secret();
  const a={name:'成員甲',lat:26.2,lng:127.7,accuracy:6};
  const b={name:'成員乙',lat:26.5,lng:127.9,accuracy:10};
  const firstId=(await (await request('PUT',{key:first,body:a})).json()).id;
  const secondId=(await (await request('PUT',{key:second,body:b})).json()).id;
  assert.notEqual(firstId,first);
  assert.notEqual(firstId,secondId);
  await request('PUT',{key:first,body:{...a,lat:26.3}});
  const read=await request('GET');
  assert.equal(read.headers.get('Cache-Control'),'no-store');
  const list=(await read.json()).members;
  assert.equal(list.length,2);
  assert.equal(list.find(member=>member.id===firstId).lat,26.3);

  assert.equal((await request('DELETE',{key:other})).status,200);
  assert.equal((await (await request('GET')).json()).members.length,2);
  assert.equal((await request('DELETE',{key:first})).status,200);
  assert.equal((await request('PUT',{key:first,body:a})).status,409);
  assert.deepEqual((await (await request('GET')).json()).members.map(member=>member.id),[secondId]);
  time+=50000;
  assert.deepEqual((await (await request('GET')).json()).members,[]);
});

test('serves the page and Leaflet without exposing the data or source tree',async()=>{
  assert.equal((await (await fetch(origin+'/healthz')).json()).ok,true);
  assert.equal((await fetch(origin+'/')).status,200);
  assert.equal((await fetch(origin+'/vendor/leaflet.js')).status,200);
  assert.equal((await fetch(origin+'/src/data.json')).status,404);
  assert.equal((await fetch(origin+'/.git/config')).status,404);
});
