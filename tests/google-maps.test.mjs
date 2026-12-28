import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapFromGoogleLink,resolveGoogleMapLink } from '../assets/google-maps.mjs';
import { parsePlanUpdate } from '../shared-plan.mjs';

const short='https://maps.app.goo.gl/SampleStop1';
const pinned='https://www.google.com/maps/place/古宇利大橋/@26.6,127.8,12z/data=!4m5!3m4!3d26.682!4d128.023!16sExample?g_st=ic';

test('uses a shared pin over the map viewport and removes tracking parameters',()=>{
  const {name,map}=mapFromGoogleLink(pinned);
  assert.equal(name,'古宇利大橋');
  assert.equal(map.lat,26.682);
  assert.equal(map.lng,128.023);
  assert.equal(new URL(map.url).search,'');
  const viewport=mapFromGoogleLink('https://www.google.com/maps/place/古宇利大橋/@26.6,127.8,12z');
  assert.equal(viewport.name,'古宇利大橋');
  assert.equal(viewport.map.lat,undefined);
});

test('reads documented map search and direction links without swapping the starting point',()=>{
  const search=mapFromGoogleLink('https://maps.google.com/?q=26.215,127.689');
  assert.equal(search.map.lng,127.689);
  const route=mapFromGoogleLink('https://www.google.com/maps/dir/?api=1&origin=26,127&destination=那霸空港&destination_place_id=ChIJsample');
  assert.equal(route.name,'那霸空港');
  assert.equal(route.map.placeId,'ChIJsample');
  assert.equal(route.map.lat,undefined);
});

test('resolves a short link without following or requesting an off-domain destination',async()=>{
  const sent=[];
  const place=await resolveGoogleMapLink(short,{fetchLink:async (url,options)=>{
    sent.push(url);
    assert.equal(options.redirect,'manual');
    return new Response(null,{status:302,headers:{Location:new URL(pinned).href}});
  }});
  assert.equal(place.name,'古宇利大橋');
  assert.deepEqual(sent,[short]);
  const bad=await resolveGoogleMapLink(short,{fetchLink:async url=>{
    sent.push(url);
    return new Response(null,{status:302,headers:{Location:'https://www.google.com.example.org/maps/place/x'}});
  }});
  assert.equal(bad,null);
  assert.deepEqual(sent,[short,short]);
  assert.equal(mapFromGoogleLink('https://other.example/maps/place/x'),null);
  assert.equal(mapFromGoogleLink('https://www.google.com@localhost/maps/place/x'),null);
});

test('preserves map links and coordinates through shared itinerary validation',()=>{
  const map=mapFromGoogleLink(pinned).map;
  const stop={id:'link-stop',ref:'',custom:'順路想去的地方',time:'15:00',duration:30,note:'',map};
  const payload=entry=>({revision:0,entries:{'4/11':[entry]}});
  assert.deepEqual(parsePlanUpdate(payload(stop)).entries['4/11'][0],stop);
  assert.equal(parsePlanUpdate(payload({...stop,map:{...map,lat:91}})),null);
  assert.equal(parsePlanUpdate(payload({...stop,map:{url:'javascript:alert(1)'}})),null);
});
