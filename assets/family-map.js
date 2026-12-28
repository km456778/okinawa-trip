const $=id=>document.getElementById(id);
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const nameStorage='okinawa-family-display-name';
const previousOrigin=document.querySelector('meta[name=family-previous-origin]')?.content;
const mapHash='#family-map';
const adminInvite='./api/family/admin/invitation';
const rotateButton=$('family-rotate');
const rememberFamily=$('family-remember');
const pollMs=3000;
const positionOptions={enableHighAccuracy:false,maximumAge:5000,timeout:10000};
const colors=['#11574e','#a14b20','#285998','#7c4059','#644586','#906426'];
const memberLabels={sharing:'分享中',stopped:'已停止分享',stale:'位置未更新',never:'尚未分享'};
const locationClock=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Tokyo',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
let token=tripRoom.token,connected=false,polling=false,current=null,stopping=false,savingName=false,leaving=false;
let profile=null,profileQueue=Promise.resolve(),savedName='';
let viewerId=null,canManage=false,managing=false,recoveryChecked=false;
let map,markers,mapSetup,needsFit=true,lastData=[],lastRoster=[];

function setStatus(message){$('family-status').textContent=message;}

function rememberRoom(value){
  if(token!==value){
    profile=null;
    viewerId=null;
    canManage=false;
    connected=false;
  }
  token=value;
  tripRoom.remember(value);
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

async function api(method,room,session,body,{keepalive=false,profileOnly=false,endpoint}={}){
  const headers={Accept:'application/json'};
  if(room)headers.Authorization='Bearer '+room;
  if(session){
    headers['X-Device-Key']=session.device;
    if(session.share)headers['X-Share-Key']=session.share;
  }
  if(body)headers['Content-Type']='application/json';
  const result=await fetch(new URL(endpoint??(profileOnly?'./api/family/profile':'./api/family'),document.baseURI),{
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
  $('family-join').hidden=connected||!!token;
  $('family-room').hidden=!connected;
  if(token&&!connected&&!$('family-status').textContent)setStatus('正在恢復家庭房間…');
  $('family-share').textContent=current?'停止分享位置':'開始分享位置';
  $('family-share').disabled=stopping||leaving;
  $('family-name').disabled=savingName||leaving;
  $('family-save-name').disabled=savingName||leaving;
  $('family-leave').disabled=stopping||savingName||leaving;
  if(rotateButton){
    rotateButton.hidden=!canManage;
    rotateButton.disabled=managing||leaving;
  }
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

function memberLabel(member){
  return member.name+(member.id===(viewerId??profile?.id??current?.id)?'（你）':'');
}

function drawMembers(data,roster){
  lastData=data;
  lastRoster=roster;
  const focused=document.activeElement.dataset.member;
  const focusedRemoval=document.activeElement.dataset.removeMember;
  $('family-count').textContent=data.length+' 人分享中';
  $('family-roster-count').textContent=roster.length+' 位成員';
  $('family-empty').hidden=roster.length>0;
  $('family-people').replaceChildren();
  markers?.clearLayers();
  const live=new Map(data.map(member=>[member.id,member]));
  const people=[...roster].sort((a,b)=>Number(live.has(b.id))-Number(live.has(a.id)));
  for(const person of people){
    const position=live.get(person.id);
    const row=document.createElement('li');
    row.className='family-person';
    row.dataset.member=person.id;
    const info=document.createElement('div');
    info.className='family-person-info';
    const name=document.createElement('span');
    name.className='family-person-name';
    name.textContent=memberLabel(person);
    if(canManage&&person.id===viewerId)name.textContent+=' · 管理員';
    const status=document.createElement('span');
    status.className='family-person-state';
    status.dataset.state=person.state;
    status.textContent=memberLabels[person.state];
    const meta=document.createElement('p');
    meta.className='family-person-meta';
    if(person.lastPositionAt===null){
      meta.textContent='尚無位置更新';
    }else{
      const time=document.createElement('time');
      const date=new Date(person.lastPositionAt);
      time.dateTime=date.toISOString();
      time.textContent=locationClock.format(date);
      meta.append('最後定位　',time,'（日本時間）');
    }
    info.append(name,status,meta);
    row.append(info);
    const actions=document.createElement('div');
    actions.className='family-member-actions';
    if(position){
      const button=document.createElement('button');
      button.type='button';
      button.dataset.member=person.id;
      button.textContent='看地圖';
      button.setAttribute('aria-label','在地圖上查看'+memberLabel(person));
      button.addEventListener('click',()=>{
        if(!map)return;
        $('family-map-canvas').scrollIntoView({block:'center'});
        map.setView([position.lat,position.lng],15);
      });
      actions.append(button);
    }
    if(canManage&&person.id!==viewerId){
      const remove=document.createElement('button');
      remove.type='button';
      remove.dataset.removeMember=person.id;
      remove.textContent='移除';
      remove.setAttribute('aria-label','從家庭名單移除'+person.name);
      remove.addEventListener('click',()=>void removeFamilyMember(person));
      actions.append(remove);
    }
    if(actions.childElementCount)row.append(actions);
    $('family-people').append(row);
  }
  for(const member of data){
    const mine=member.id===(viewerId??profile?.id??current?.id);
    const color=colors[member.id.charCodeAt(0)%colors.length];
    if(markers){
      const popup=document.createElement('span');
      popup.textContent=memberLabel(member);
      window.L.circleMarker([member.lat,member.lng],{
        radius:mine?10:8,color:'#fff',weight:2,fillColor:color,fillOpacity:1,
      }).addTo(markers).bindTooltip(popup,{direction:'top',permanent:true,offset:[0,-9]});
    }
  }
  if(needsFit&&map&&data.length){
    needsFit=false;
    fitMembers();
  }
  if(focused)$('family-people').querySelector('button[data-member="'+CSS.escape(focused)+'"]')?.focus({preventScroll:true});
  if(focusedRemoval)$('family-people').querySelector('button[data-remove-member="'+CSS.escape(focusedRemoval)+'"]')?.focus({preventScroll:true});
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
  if(polling||leaving||managing||!inMap()||(!token&&(recoveryChecked||!tripRoom.keepsRoom)))return;
  polling=true;
  let room=token;
  try{
    const identity={device:await tripRoom.deviceKey()};
    if(token!==room)return;
    if(!room){
      recoveryChecked=true;
      try{
        const {invitation}=await api('GET','',identity,undefined,{endpoint:adminInvite});
        if(token!==room||!tokenPattern.test(invitation))return;
        rememberRoom(invitation);
        room=invitation;
      }catch{return;}
    }
    let snapshot=await api('GET',room,identity);
    if(token!==room||managing)return;
    tripRoom.confirm(room);
    connected=true;
    viewerId=snapshot.viewerId??null;
    canManage=snapshot.canManage===true;
    updateControls();
    if(snapshot.removed&&current)void stopSharing({release:false,message:'這台裝置已從家庭名單移除。'});
    if(!snapshot.removed&&savedName&&!savingName&&!leaving&&(!profile||!snapshot.roster.some(member=>member.id===profile.id))){
      try{
        const existing=await registerProfile(room,savedName);
        if(existing&&token===room)snapshot=await api('GET',room,identity);
      }catch{
        if(token===room)setStatus('暱稱暫時無法加入家庭清單，連線恢復後會再試。');
      }
    }
    try{await initMap();}catch{
      if(token===room)setStatus('底圖暫時無法載入，仍可查看分享名單。');
    }
    if(token!==room)return;
    if(inMap())map?.invalidateSize({pan:false});
    if(!leaving)drawMembers(snapshot.members,snapshot.roster);
    const status=$('family-status').textContent;
    if(!current&&!stopping&&map&&(['正在加入家庭地圖…','正在恢復家庭房間…'].includes(status)||status.startsWith('家庭地圖服務目前連不上')))setStatus('');
  }catch(error){
    if(token!==room)return;
    if(error.message==='invalid_invite'){
      void stopSharing({release:false});
      rememberRoom('');
      recoveryChecked=false;
      updateControls();
      setStatus('這個邀請連結已失效。請向家人索取新的連結。');
    }else{
      setStatus('家庭地圖服務目前連不上；連線恢復後會自動更新。');
    }
    drawMembers([],[]);
  }finally{polling=false;}
}

function registerProfile(room,name,manual=false){
  const save=profileQueue.then(async()=>{
    if(token!==room||leaving)return null;
    const device=await tripRoom.deviceKey();
    if(token!==room||leaving)return null;
    const {id}=await api('PUT',room,{device},{name,manual},{profileOnly:true});
    if(token!==room)return null;
    profile={id,device,name};
    return profile;
  });
  profileQueue=save.catch(()=>{});
  return save;
}

function enteredName(){
  const input=$('family-name'),name=input.value.trim();
  if(!name||name.length>24||/[\p{Cc}\p{Cf}]/u.test(name)){
    setStatus('請填寫 1 到 24 個字的暱稱。');
    input.focus();
    return '';
  }
  input.value=name;
  savedName=name;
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
      }else if(error.message==='member_removed'){
        void stopSharing({release:false,message:'這台裝置已從家庭名單移除。'});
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
  const session={name,room:token,share:tripRoom.newKey(),sentAt:0,firstSentAt:0,pending:null};
  current=session;
  updateControls();
  setStatus('正在取得這台裝置的位置…');
  try{
    const registered=await registerProfile(session.room,name,true);
    if(current!==session||!registered)return;
    session.device=registered.device;
  }catch{
    if(current===session)void stopSharing({release:false,message:'無法同步成員資料，請稍後再開啟分享。'});
    return;
  }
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
  const stoppedAt=lastRoster.map(member=>member.id===session.id?{...member,state:'stopped'}:member);
  drawMembers(lastData.filter(member=>member.id!==session.id),stoppedAt);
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

try{savedName=localStorage.getItem(nameStorage)||'';}catch{}
$('family-name').value=savedName;
if(rememberFamily){
  rememberFamily.checked=tripRoom.keepsRoom;
  rememberFamily.addEventListener('change',()=>tripRoom.setKeepsRoom(rememberFamily.checked));
}
importInvite();
updateControls();
$('family-share').addEventListener('click',()=>current?void stopSharing():void startSharing());
$('family-profile').addEventListener('submit',async event=>{
  event.preventDefault();
  if(savingName)return;
  const name=enteredName();
  if(!name)return;
  const room=token;
  if(current)current.name=name;
  savingName=true;
  updateControls();
  try{
    await registerProfile(room,name,true);
    if(token===room)setStatus('已將顯示暱稱同步到家庭清單。');
    void poll();
  }catch{
    if(token===room)setStatus('暱稱已儲存在這台裝置，家庭清單暫時無法同步。');
  }finally{
    savingName=false;
    updateControls();
  }
});
$('family-fit').addEventListener('click',fitMembers);
async function copyFamilyInvite(message){
  const invite=new URL('./',document.baseURI);
  invite.hash=new URLSearchParams({family:token}).toString();
  try{await navigator.clipboard.writeText(invite.href);setStatus(message);}
  catch{
    $('family-invite-output').hidden=false;
    $('family-invite-output').value=invite.href;
    $('family-invite-output').select();
    setStatus('請複製上方的家庭邀請連結。');
  }
}
$('family-copy').addEventListener('click',()=>void copyFamilyInvite('已複製邀請連結，只分享給家人。'));

async function removeFamilyMember(person){
  if(!canManage||managing||!window.confirm('要將「'+person.name+'」從家庭名單移除嗎？'))return;
  managing=true;
  updateControls();
  const room=token;
  try{
    await api('DELETE',room,{device:await tripRoom.deviceKey()},undefined,{endpoint:'./api/family/members/'+person.id});
    if(token!==room)return;
    drawMembers(lastData.filter(member=>member.id!==person.id),lastRoster.filter(member=>member.id!==person.id));
    setStatus('已移除「'+person.name+'」。');
  }catch{
    if(token===room)setStatus('暫時無法移除這台裝置，請稍後再試。');
  }finally{
    managing=false;
    updateControls();
    void poll();
  }
}

rotateButton?.addEventListener('click',async()=>{
  if(!canManage||managing||!window.confirm('換發後，原邀請會立即失效，家人需要用新連結重新加入。確定要換發嗎？'))return;
  managing=true;
  const room=token;
  updateControls();
  try{
    const {invitation}=await api('PUT',room,{device:await tripRoom.deviceKey()},undefined,{endpoint:adminInvite});
    if(token!==room||!tokenPattern.test(invitation))return;
    rememberRoom(invitation);
    tripRoom.confirm(invitation);
    void stopSharing({release:false});
    await copyFamilyInvite('新邀請已複製，請傳給家人。');
  }catch{
    if(token===room)setStatus('暫時無法換發邀請，請稍後再試。');
  }finally{
    managing=false;
    updateControls();
    void poll();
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
  const currentInvite=invite.origin===location.origin&&invite.pathname===new URL('./',document.baseURI).pathname;
  const previousInvite=invite.origin===previousOrigin&&invite.pathname==='/';
  if(!currentInvite&&!previousInvite){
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
  if(leaving)return;
  leaving=true;
  updateControls();
  try{
    await stopSharing();
    await profileQueue;
    if(profile)await api('DELETE',token,profile,undefined,{profileOnly:true});
    recoveryChecked=true;
    rememberRoom('');
    profile=null;
    connected=false;
    needsFit=true;
    $('family-invite-output').value='';
    $('family-invite-output').hidden=true;
    drawMembers([],[]);
    setStatus('已退出家庭清單。');
  }catch{
    setStatus('暫時無法退出家庭清單，請稍後重試。');
  }finally{
    leaving=false;
    updateControls();
  }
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
