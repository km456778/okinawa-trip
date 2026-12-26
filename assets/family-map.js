const $=id=>document.getElementById(id);
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const keyName='okinawa-family-room';
const deviceStorage='okinawa-family-device-v1';
const nameStorage='okinawa-family-display-name';
const mapHash='#family-map';
const pollMs=3000;
const positionOptions={enableHighAccuracy:false,maximumAge:5000,timeout:10000};
const colors=['#11574e','#a14b20','#285998','#7c4059','#644586','#906426'];
let token='',connected=false,polling=false,current=null,stopping=false,savingName=false,fallbackDevice='';
let map,markers,mapSetup,needsFit=true,lastData=[];

function setStatus(message){$('family-status').textContent=message;}

function rememberRoom(value){
  token=value;
  try{
    if(value)sessionStorage.setItem(keyName,value);
    else sessionStorage.removeItem(keyName);
  }catch{}
}

function selectMap(){
  if(location.hash!==mapHash)location.hash=mapHash;
  else window.dispatchEvent(new Event('hashchange'));
}

function importInvite(){
  const candidate=new URLSearchParams(location.hash.slice(1)).get('family');
  if(!candidate)return;
  if(tokenPattern.test(candidate))rememberRoom(candidate);
  history.replaceState(null,'',mapHash);
  window.dispatchEvent(new Event('hashchange'));
}

async function api(method,room,session,body,{keepalive=false}={}){
  const headers={Authorization:'Bearer '+room,Accept:'application/json'};
  if(session){
    headers['X-Device-Key']=session.device;
    headers['X-Share-Key']=session.share;
  }
  if(body)headers['Content-Type']='application/json';
  const result=await fetch(new URL('./api/family',document.baseURI),{
    method,headers,body:body?JSON.stringify(body):undefined,
    cache:'no-store',keepalive,signal:AbortSignal.timeout(6000),
  });
  if(!result.headers.get('content-type')?.includes('application/json')){
    throw new Error('service_unavailable');
  }
  if(!result.ok)throw new Error((await result.json()).error||'request_failed');
  return result.json();
}

function updateControls(){
  $('family-join').hidden=connected;
  $('family-room').hidden=!connected;
  $('family-share').textContent=current?'停止分享位置':'開始分享位置';
  $('family-share').disabled=stopping;
  $('family-name').disabled=savingName;
  $('family-save-name').disabled=savingName;
  $('family-leave').disabled=stopping;
}

async function initMap(){
  if(map)return;
  if(mapSetup)return mapSetup;
  mapSetup=(async()=>{
    // Leaflet is served with the app so room credentials never reach a script CDN.
    const style=document.createElement('link');
    style.rel='stylesheet';style.href='./vendor/leaflet.css';
    const script=document.createElement('script');
    script.src='./vendor/leaflet.js';
    const load=element=>new Promise((resolve,reject)=>{
      element.addEventListener('load',resolve,{once:true});
      element.addEventListener('error',reject,{once:true});
      document.head.append(element);
    });
    try{await Promise.all([load(style),load(script)]);}catch(error){
      style.remove();script.remove();throw error;
    }
    const L=window.L;
    const animate=!window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    map=L.map('family-map-canvas',{scrollWheelZoom:false,zoomAnimation:animate,fadeAnimation:animate}).setView([26.48,127.9],9);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
      maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map);
    markers=L.layerGroup().addTo(map);
  })();
  try{await mapSetup;}finally{mapSetup=null;}
}

function timeLabel(seconds){
  if(seconds<10)return '剛剛更新';
  return seconds+' 秒前';
}

function drawMembers(data){
  lastData=data;
  const focused=document.activeElement.dataset.member;
  $('family-count').textContent=data.length+' 人分享中';
  $('family-empty').hidden=data.length>0;
  $('family-people').replaceChildren();
  markers?.clearLayers();
  for(const member of data){
    const mine=member.id===current?.id;
    const label=member.name+(mine?'（你）':'');
    const age=timeLabel(member.age);
    const color=colors[member.id.charCodeAt(0)%colors.length];
    const row=document.createElement('li');
    const button=document.createElement('button');
    button.type='button';
    button.dataset.member=member.id;
    button.textContent=label+' · '+age;
    button.style.setProperty('--pin',color);
    button.addEventListener('click',()=>map?.setView([member.lat,member.lng],15));
    row.append(button);
    $('family-people').append(row);
    if(markers){
      const popup=document.createElement('span');
      popup.textContent=label;
      window.L.circleMarker([member.lat,member.lng],{
        radius:mine?10:8,color:'#fff',weight:2,fillColor:color,fillOpacity:1,
      }).addTo(markers).bindTooltip(popup,{direction:'top',permanent:true,offset:[0,-9]});
    }
  }
  if(needsFit&&map&&data.length){
    needsFit=false;
    fitMembers();
  }
  if(focused)$('family-people').querySelector('[data-member="'+CSS.escape(focused)+'"]')?.focus({preventScroll:true});
}

function fitMembers(){
  if(!map)return;
  if(lastData.length===0)map.setView([26.48,127.9],9);
  else map.fitBounds(lastData.map(({lat,lng})=>[lat,lng]),{padding:[28,28],maxZoom:15});
}

function inMap(){
  return location.hash===mapHash&&!document.body.classList.contains('locked')&&!document.hidden;
}

async function poll(){
  if(!token||polling||!inMap())return;
  polling=true;
  const room=token;
  try{
    const {members,serverTime}=await api('GET',room);
    if(token!==room)return;
    const joined=!connected;
    connected=true;
    updateControls();
    const data=members.map(member=>({...member,age:Math.max(0,Math.floor((serverTime-member.updatedAt)/1000))}));
    try{await initMap();}catch{
      if(token===room)setStatus('底圖暫時無法載入，仍可查看分享名單。');
    }
    if(token!==room)return;
    if(inMap())map?.invalidateSize({pan:false});
    drawMembers(data);
    if(!current&&!stopping&&map&&(joined||$('family-status').textContent.startsWith('家庭地圖服務目前連不上')))setStatus('');
  }catch(error){
    if(token!==room)return;
    if(error.message==='invalid_invite'){
      void stopSharing();
      connected=false;
      rememberRoom('');
      updateControls();
      setStatus('這個邀請連結已失效。請向家人索取新的連結。');
    }else{
      setStatus('家庭地圖服務目前連不上；連線恢復後會自動更新。');
    }
    drawMembers([]);
  }finally{polling=false;}
}

function newKey(){
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
}

function readDeviceKey(){
  try{
    const stored=localStorage.getItem(deviceStorage);
    if(tokenPattern.test(stored??''))return stored;
    fallbackDevice||=newKey();
    localStorage.setItem(deviceStorage,fallbackDevice);
  }catch{
    fallbackDevice||=newKey();
  }
  return fallbackDevice;
}

function deviceKey(){
  return navigator.locks?navigator.locks.request(deviceStorage,readDeviceKey):readDeviceKey();
}

function enteredName(){
  const input=$('family-name'),name=input.value.trim();
  if(!name||name.length>24||/[\p{Cc}\p{Cf}]/u.test(name)){
    setStatus('請填寫 1 到 24 個字的暱稱。');
    input.focus();
    return '';
  }
  input.value=name;
  try{localStorage.setItem(nameStorage,name);}catch{}
  return name;
}

function publish(session,position){
  if(current!==session||document.hidden||session.pending||Date.now()-session.sentAt<3500)return;
  const {latitude:lat,longitude:lng,accuracy}=position.coords;
  session.sentAt=Date.now();
  session.firstSentAt||=session.sentAt;
  if(!session.id&&session.sentAt-session.firstSentAt>45_000){
    void stopSharing({message:'無法開始分享位置，請重試。'});
    return;
  }
  session.pending=api(session.id?'PUT':'POST',session.room,session,{name:session.name,lat,lng,accuracy})
    .then(({id})=>{
      if(current!==session)return;
      session.id=id;
      setStatus('位置分享中。');
      void poll();
    })
    .catch(error=>{
      if(current!==session)return;
      if(error.message==='share_replaced'){
        void stopSharing({release:false,message:'這台裝置已改由另一個分頁分享位置。'});
      }else if(error.message==='share_inactive'){
        void stopSharing({release:false,message:'位置分享已中斷，請重新開啟分享。'});
      }else{
        setStatus('位置暫時傳不出去，會在連線恢復時重試。');
      }
    })
    .finally(()=>{session.pending=null;});
}

async function startSharing(){
  if(!connected||current||stopping)return;
  const name=enteredName();
  if(!name)return;
  if(!window.isSecureContext||!navigator.geolocation){
    setStatus('這個網址無法使用 GPS，請透過 HTTPS 開啟家庭地圖。');
    return;
  }
  const session={name,room:token,share:newKey(),sentAt:0,firstSentAt:0,pending:null};
  current=session;
  updateControls();
  setStatus('正在取得這台裝置的位置…');
  try{session.device=await deviceKey();}catch{session.device=readDeviceKey();}
  if(current!==session)return;
  const failure=error=>{
    if(current!==session)return;
    if(error.code===1){
      void stopSharing({message:'未取得定位權限，位置分享已關閉。'});
    }else{
      setStatus('還在等候 GPS 訊號。你可以移到空曠處，或隨時停止分享。');
    }
  };
  const receive=position=>publish(session,position);
  session.refresh=()=>{
    if(current===session&&!document.hidden){
      navigator.geolocation.getCurrentPosition(receive,failure,positionOptions);
    }
  };
  session.watch=navigator.geolocation.watchPosition(receive,failure,positionOptions);
  session.heartbeat=setInterval(session.refresh,12000);
}

async function stopSharing({message='已停止分享位置。',unloading=false,release=true}={}){
  const session=current;
  if(!session)return;
  current=null;
  if(session.watch!==undefined)navigator.geolocation.clearWatch(session.watch);
  clearInterval(session.heartbeat);
  if(!release||!session.firstSentAt){
    updateControls();
    if(!unloading)setStatus(message);
    void poll();
    return;
  }
  stopping=true;
  updateControls();
  drawMembers(lastData.filter(member=>member.id!==session.id));
  if(!unloading)setStatus('正在從家人地圖移除位置…');
  try{
    if(!unloading)await session.pending;
    await api('DELETE',session.room,session,undefined,{keepalive:unloading});
    if(!unloading)setStatus(message);
  }catch{
    if(!unloading)setStatus('這台裝置已停止傳送。連不上服務，舊位置會在 50 秒內消失。');
  }finally{
    stopping=false;
    if(!unloading)updateControls();
    if(!unloading)void poll();
  }
}

try{token=sessionStorage.getItem(keyName)||'';}catch{}
try{$('family-name').value=localStorage.getItem(nameStorage)||'';}catch{}
importInvite();
updateControls();
$('family-share').addEventListener('click',()=>current?void stopSharing():void startSharing());
$('family-profile').addEventListener('submit',async event=>{
  event.preventDefault();
  if(savingName)return;
  const name=enteredName();
  if(!name)return;
  const session=current;
  if(!session){setStatus('已儲存顯示暱稱。');return;}
  session.name=name;
  savingName=true;
  updateControls();
  try{
    await session.pending;
    if(current!==session)return;
    if(session.id)await api('PATCH',session.room,session,{name});
    if(current===session)setStatus('已儲存顯示暱稱。');
    void poll();
  }catch{
    if(current===session)setStatus('暱稱已儲存在這台裝置，下次成功更新位置時會同步。');
  }finally{
    savingName=false;
    updateControls();
  }
});
$('family-fit').addEventListener('click',fitMembers);
$('family-copy').addEventListener('click',async()=>{
  const invite=new URL('./',document.baseURI);
  invite.hash=new URLSearchParams({family:token}).toString();
  try{await navigator.clipboard.writeText(invite.href);setStatus('已複製邀請連結，只分享給家人。');}
  catch{
    $('family-invite-output').hidden=false;
    $('family-invite-output').value=invite.href;
    $('family-invite-output').select();
  }
});
$('family-join').addEventListener('submit',event=>{
  event.preventDefault();
  let invite;
  try{invite=new URL($('family-invite').value.trim());}catch{}
  const candidate=invite&&new URLSearchParams(invite.hash.slice(1)).get('family');
  if(!invite||!tokenPattern.test(candidate??'')){
    setStatus('請貼上完整的家庭地圖邀請連結。');
    return;
  }
  if(invite.origin!==location.origin||invite.pathname!==new URL('./',document.baseURI).pathname){
    setStatus('此連結屬於另一個網址。請從家人傳來的邀請連結開啟。');
    return;
  }
  rememberRoom(candidate);
  $('family-invite').value='';
  setStatus('正在加入家庭地圖…');
  selectMap();
  void poll();
});
$('family-leave').addEventListener('click',async()=>{
  await stopSharing();
  rememberRoom('');
  connected=false;
  needsFit=true;
  $('family-invite-output').value='';
  $('family-invite-output').hidden=true;
  drawMembers([]);
  updateControls();
  setStatus('已離開家庭地圖。');
});
window.addEventListener('hashchange',()=>{importInvite();void poll();});
window.addEventListener('trip:unlocked',()=>void poll());
window.addEventListener('trip:locking',()=>void stopSharing({unloading:true}));
window.addEventListener('pagehide',()=>void stopSharing({unloading:true}));
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden){current?.refresh();void poll();}
});
setInterval(()=>void poll(),pollMs);
void poll();
