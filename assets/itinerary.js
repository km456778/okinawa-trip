import { mapFromGoogleLink,normalizePlanMap } from './google-maps.mjs';

export function createTripPlanner({days,places,spots,escapeText,formatMinutes,roadMinutes,directions,placeLink,onChange,showPlanner}){
  const $=id=>document.getElementById(id);
  const storageKey='oki-itinerary-v1';
  const timePattern=/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
  const fixed=Object.entries(places).map(([id,place])=>({id,...place}));
  const catalog=new Map([...spots,...fixed].map(place=>[place.id,place]));
  const dayKeys=new Set(days.map(day=>day.d));
  const dateLabel=(day,index)=>'第 '+(index+1)+' 天 · '+day.d+'（'+day.w+'）';
  const normalizeTime=time=>typeof time==='string'&&timePattern.test(time)?time:'';
  const toMinutes=time=>{const [hours,minutes]=time.split(':').map(Number);return hours*60+minutes;};
  const mapInput=$('plan-map-input');
  let state={day:days[0].d,entries:{}},storageAvailable=true,editing=null,toastTimer;
  let room=tripRoom.token,shared=null;
  let polling=false,writing=false,connectionError='',editorRevision=0,editorRoom='';
  let selectedMap=null,mapRequest=null;

  function storedEntries(input){
    const output={};
    for(const key of dayKeys){
      if(!Array.isArray(input?.[key]))continue;
      output[key]=input[key].filter(item=>item&&typeof item.id==='string'&&
        (catalog.has(item.ref)||typeof item.custom==='string'&&item.custom.trim())&&
        Number.isInteger(item.duration)&&item.duration>=5&&item.duration<=1440).slice(0,40)
        .map(item=>{
          const {map,...stop}=item;
          const location=!item.ref&&normalizePlanMap(map);
          return {...stop,time:normalizeTime(item.time),custom:String(item.custom||'').slice(0,80),
            note:String(item.note||'').slice(0,180),...(location?{map:location}:{})};
        });
    }
    return output;
  }
  try{
    const saved=JSON.parse(localStorage.getItem(storageKey)||'null');
    if(dayKeys.has(saved?.day))state.day=saved.day;
    state.entries=storedEntries(saved?.entries);
  }catch{storageAvailable=false;}

  const visibleEntries=()=>room?shared?.entries??{}:state.entries;
  const entries=key=>visibleEntries()[key]??[];
  const canEdit=()=>!writing&&(!room||!!shared&&!connectionError);
  const actualPlace=entry=>catalog.get(entry.ref);
  const displayPlace=entry=>{
    const {map}=entry;
    const point=map?.lat!==undefined?map.lat+','+map.lng:'';
    return actualPlace(entry)??{n:entry.custom,q:point||entry.custom+' 沖縄',
      mapUrl:map?.url,placeId:map?.placeId,lat:map?.lat,lng:map?.lng};
  };
  const dayOption=(day,i)=>'<option value="'+escapeText(day.d)+'">'+escapeText(dateLabel(day,i))+'</option>';

  function persist(){
    if(room)return;
    try{localStorage.setItem(storageKey,JSON.stringify(state));storageAvailable=true;}
    catch{storageAvailable=false;}
  }

  async function requestPlan(token,method='GET',body){
    const headers={Authorization:'Bearer '+token,Accept:'application/json'};
    if(body)headers['Content-Type']='application/json';
    const response=await fetch(new URL('./api/family/itinerary',document.baseURI),{
      method,headers,body:body?JSON.stringify(body):undefined,cache:'no-store',signal:AbortSignal.timeout(8000),
    });
    if(response.status===503&&(await response.json().catch(()=>null))?.error==='plan_migrating')throw new Error('migration');
    if(!response.ok)throw new Error(response.status===409?'conflict':response.status===401?'invite':'network');
    return response.json();
  }

  async function refreshFamily(){
    if(!room||polling||writing)return;
    polling=true;
    const token=room;
    const observed=shared?.revision;
    try{
      const next=await requestPlan(token);
      if(token!==room||writing||shared?.revision!==observed)return;
      const changed=!shared||next.revision!==shared.revision||next.exists!==shared.exists||
        JSON.stringify(next.entries)!==JSON.stringify(shared.entries)||connectionError;
      shared=next;
      connectionError='';
      if(changed)applyChange();
    }catch(error){
      if(token!==room)return;
      connectionError=error.message==='invite'?'家庭邀請已失效。請從地圖頁重新加入。':'暫時無法連線，家庭行程會在連線恢復後更新。';
      render();
    }finally{
      polling=false;
      if(token!==room&&room)void refreshFamily();
    }
  }

  async function writeFamily(next,revision){
    if(writing)return false;
    const token=room;
    writing=true;
    render();
    try{
      const response=await requestPlan(token,'PUT',{revision,entries:next});
      if(token!==room)return false;
      shared=response;
      connectionError='';
      return true;
    }catch(error){
      if(token!==room)return false;
      if(error.message==='conflict'){
        try{shared=await requestPlan(token);}catch{}
        const message='家庭行程剛被更新。請確認最新內容，再重新操作。';
        $('plan-error').textContent=message;
        notify(message);
      }else{
        const message=error.message==='migration'?'雲端行程正在搬移，請稍後再更新。':'家庭行程暫時無法同步，請稍後重試。';
        $('plan-error').textContent=message;
        notify(message);
      }
      return false;
    }finally{
      writing=false;
      applyChange();
    }
  }

  async function saveEntries(next,revision=shared?.revision){
    if(room)return writeFamily(next,revision);
    state.entries=next;
    persist();
    applyChange();
    return true;
  }

  function selectDay(key){
    if(!dayKeys.has(key))return;
    state.day=key;
    persist();
    render();
    onChange();
  }

  function notify(message,isLink=false){
    clearTimeout(toastTimer);
    $('plan-message').textContent=message;
    $('plan-toast-link').hidden=!isLink;
    $('plan-toast').hidden=false;
    toastTimer=setTimeout(()=>$('plan-toast').hidden=true,6000);
  }

  function segment(a,b){
    const start=displayPlace(a),end=displayPlace(b);
    return Number.isFinite(start.lat)&&Number.isFinite(end.lat)?roadMinutes(start,end):null;
  }

  function summary(key){
    const stops=entries(key);
    if(!stops.length)return '還沒安排景點';
    const count=stops.length;
    const visit=stops.reduce((total,stop)=>total+stop.duration,0);
    const legs=stops.slice(1).map((stop,i)=>segment(stops[i],stop));
    const known=legs.filter(value=>value!==null);
    const distance=known.reduce((total,time)=>total+time,0);
    const text=count+' 站 · 停留約 '+formatMinutes(visit);
    return known.length?text+' · '+(known.length===legs.length?'車程約 ':'已知路段約 ')+formatMinutes(distance):text;
  }

  function datesFor(ref){
    return days.filter(day=>entries(day.d).some(stop=>stop.ref===ref)).map(day=>day.d);
  }

  function warning(entry,previous,driveTime){
    if(!entry.time)return '';
    const time=toMinutes(entry.time),place=actualPlace(entry);
    if(place?.t&&(time<place.t[0]||time>place.t[1]))return '預計抵達時間可能超出開放或入場時段。';
    if(previous?.time&&toMinutes(previous.time)+previous.duration+(driveTime??0)>time){
      return driveTime===null?'與上一站的停留時間重疊。':'算入上一站停留與估算車程後，時間可能不夠。';
    }
    return '';
  }

  function render(){
    const dayIndex=days.findIndex(day=>day.d===state.day);
    const day=days[dayIndex],stops=entries(state.day);
    $('plan-day-title').textContent=dateLabel(day,dayIndex);
    $('plan-day-summary').textContent=summary(state.day);
    $('plan-join-link').hidden=!!room;
    const draftCount=Object.values(state.entries).reduce((sum,stops)=>sum+stops.length,0);
    $('plan-import').hidden=!(room&&shared&&!shared.exists&&!connectionError&&draftCount);
    $('plan-import').disabled=writing;
    $('plan-import').textContent='帶入此裝置的 '+draftCount+' 站';
    $('plan-share-status').textContent=room
      ?connectionError||(shared?'家庭共編 · 變更直接更新到雲端。':'正在讀取家庭行程…')
      :'加入家庭房間後，就能和家人共編同一份行程。';
    $('plan-local').textContent=room?'時間採日本時間。':storageAvailable?'行程儲存在這台裝置，時間採日本時間。':'這個瀏覽器暫時無法儲存行程。';
    const editable=canEdit();
    $('plan-new').disabled=!editable;
    $('plan-from-map').disabled=!editable;
    $('plan-save').disabled=writing||!!mapRequest;
    $('plan-days').querySelectorAll('button').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.planDay===day.d)));
    $('plan-empty').hidden=!!stops.length||!!room&&!shared;
    $('plan-empty').querySelector('a').hidden=!editable;
    $('plan-empty').querySelector('p').textContent=room&&!editable?'連線恢復後就能繼續共編。':'可以從景點清單挑選，或加上自己想去的餐廳與停靠點。';
    $('plan-stops').innerHTML=stops.map((entry,i)=>{
      const place=displayPlace(entry),previous=stops[i-1];
      const driveTime=previous?segment(previous,entry):null;
      const conflict=warning(entry,previous,driveTime);
      const id=escapeText(entry.id),name=escapeText(place.n);
      const time=entry.time?'<time datetime="'+entry.time+'">'+entry.time+'</time>':'<span>時間未定</span>';
      return '<li class="plan-stop">'+
        (previous?'<p class="plan-segment">'+(driveTime===null?'此路段請以地圖導航為準':'從上一站開車約 '+formatMinutes(driveTime))+'</p>':'')+
        '<article class="card plan-stop-card"><div class="plan-stop-head"><div class="plan-stop-time">'+time+
        '</div><div><h3>'+name+'</h3><p class="sub">'+(place.a?escapeText(place.a)+' · ':'')+'停留 '+formatMinutes(entry.duration)+'</p></div></div>'+
        (entry.note?'<p class="plan-stop-note">'+escapeText(entry.note)+'</p>':'')+
        (conflict?'<p class="plan-warning">'+conflict+'</p>':'')+
        '<div class="plan-stop-links"><a class="plan-link" href="'+escapeText(directions(place))+'" target="_blank" rel="noopener">Google 導航</a>'+
        '<a class="plan-link" href="'+escapeText(place.mapUrl||placeLink(place))+'" target="_blank" rel="noopener">查看位置</a></div>'+
        (editable?'<div class="plan-edit-actions">'+
        '<button type="button" data-plan-edit="'+id+'" aria-label="編輯 '+name+'">編輯</button>'+
        '<button type="button" data-plan-move="-1" data-plan-id="'+id+'" aria-label="往上移動 '+name+'"'+(!i?' disabled':'')+'>上移</button>'+
        '<button type="button" data-plan-move="1" data-plan-id="'+id+'" aria-label="往下移動 '+name+'"'+(i===stops.length-1?' disabled':'')+'>下移</button>'+
        '<button type="button" data-plan-remove="'+id+'" aria-label="移除 '+name+'">移除</button>'+
        '</div>':'')+'</article></li>';
    }).join('');
  }

  function updatePlace(resetDuration){
    const value=$('plan-place').value;
    const google=value==='google';
    const custom=google||value==='custom';
    $('plan-custom-field').hidden=!custom;
    $('plan-custom').required=custom;
    $('plan-map-field').hidden=!google;
    mapInput.required=google;
    if(!google)stopMapLookup();
    if(resetDuration)$('plan-duration').value=catalog.get(value)?.st??(custom?45:20);
  }

  function stopMapLookup(){
    mapRequest?.abort();
    mapRequest=null;
    $('plan-map-read').disabled=false;
    $('plan-save').disabled=writing;
  }

  function showMapPreview(map,message=''){
    selectedMap=map;
    const link=$('plan-map-preview');
    link.hidden=!map;
    if(map)link.href=map.url;
    else link.removeAttribute('href');
    $('plan-map-status').textContent=message;
  }

  async function bringInMap(){
    stopMapLookup();
    let place=mapFromGoogleLink(mapInput.value.trim());
    if(!place){
      showMapPreview(null,'請貼上 Google 地圖中的地點連結。');
      return false;
    }
    const controller=new AbortController();
    mapRequest=controller;
    const nameInput=$('plan-custom'),beforeName=nameInput.value,requestRoom=room;
    let badLink=false;
    $('plan-map-read').disabled=true;
    $('plan-save').disabled=true;
    showMapPreview(null,'正在讀取地點…');
    try{
      if(place.short&&requestRoom){
        const response=await fetch(new URL('./api/family/map-link',document.baseURI),{
          method:'POST',headers:{Authorization:'Bearer '+requestRoom,'Content-Type':'application/json'},
          body:JSON.stringify({url:place.map.url}),
          signal:AbortSignal.any([controller.signal,AbortSignal.timeout(6500)]),
        });
        if(response.status===400)badLink=true;
        else if(response.ok)place=await response.json();
      }
    }catch{}
    finally{
      if(mapRequest===controller){
        $('plan-map-read').disabled=false;
        $('plan-save').disabled=writing;
      }
    }
    if(mapRequest!==controller||room!==requestRoom)return false;
    mapRequest=null;
    if(badLink){
      showMapPreview(null,'短連結未轉到 Google 地圖地點，請換一條連結。');
      return false;
    }
    const map=normalizePlanMap(place.map);
    if(!map)return false;
    mapInput.value=map.url;
    if(nameInput.value===beforeName){
      nameInput.value=place.name||(map.lat!==undefined?map.lat+', '+map.lng:'');
    }
    const message=place.short?'已保留短連結。請填入地點名稱，或貼上打開短連結後的完整網址。'
      :map.lat!==undefined?'已帶入座標，你可以調整地點名稱。'
      :place.name?'已帶入地點名稱和地圖連結。':'已保留地圖連結，請填入地點名稱。';
    showMapPreview(map,message);
    return true;
  }

  function showEditor({ref='',id='',day=state.day}={}){
    if(!canEdit()){
      showPlanner();
      return;
    }
    const entry=entries(state.day).find(item=>item.id===id);
    editing=entry?{id,day:state.day}:null;
    editorRevision=shared?.revision;
    editorRoom=room;
    $('plan-editor-title').textContent=entry?'編輯停靠點':'新增一站';
    $('plan-save').textContent=entry?(room?'更新行程':'儲存變更'):(room?'加入家庭行程':'加入行程');
    $('plan-date').value=dayKeys.has(day)?day:state.day;
    $('plan-place').value=entry?(entry.ref||(entry.map?'google':'custom')):ref;
    $('plan-time').value=entry?.time??'';
    $('plan-note').value=entry?.note??'';
    $('plan-custom').value=entry?.custom??'';
    stopMapLookup();
    mapInput.value=entry?.map?.url??'';
    showMapPreview(entry?.map??null);
    updatePlace(!entry);
    if(entry)$('plan-duration').value=entry.duration;
    $('plan-error').textContent='';
    $('plan-editor').showModal();
    if(ref==='google')mapInput.focus();
  }

  function applyChange(){
    render();
    onChange();
  }

  $('plan-days').innerHTML=days.map((day,i)=>'<button type="button" data-plan-day="'+escapeText(day.d)+'" aria-label="'+escapeText(dateLabel(day,i))+'"><strong>'+escapeText(day.d)+'</strong><span>'+escapeText(day.w)+'</span></button>').join('');
  $('plan-date').innerHTML=days.map(dayOption).join('');
  const option=place=>'<option value="'+escapeText(place.id)+'">'+escapeText(place.n)+'</option>';
  $('plan-place').innerHTML='<option value="">選擇地點</option><option value="google">貼上 Google 地圖連結</option><option value="custom">自行輸入地點</option><optgroup label="景點">'+spots.map(option).join('')+'</optgroup><optgroup label="機場、住宿和租車">'+fixed.map(option).join('')+'</optgroup>';
  $('plan-days').addEventListener('click',event=>{
    const day=event.target.closest('[data-plan-day]')?.dataset.planDay;
    if(day)selectDay(day);
  });
  $('plan-new').addEventListener('click',()=>showEditor());
  $('plan-from-map').addEventListener('click',()=>showEditor({ref:'google'}));
  $('plan-import').addEventListener('click',async()=>{
    if(!room||!shared||shared.exists||connectionError)return;
    if(await writeFamily(state.entries,0))notify('舊行程已同步到家庭房間。');
  });
  $('plan-editor').querySelector('[data-plan-close]').addEventListener('click',()=>$('plan-editor').close());
  $('plan-editor').addEventListener('close',stopMapLookup);
  $('plan-place').addEventListener('change',()=>updatePlace(true));
  $('plan-map-read').addEventListener('click',()=>void bringInMap());
  mapInput.addEventListener('input',()=>{
    stopMapLookup();
    showMapPreview(null);
  });
  mapInput.addEventListener('paste',event=>{
    const text=event.clipboardData?.getData('text');
    if(!text)return;
    event.preventDefault();
    mapInput.value=text.match(/https:\/\/[^\s<>"]+/u)?.[0]??text.trim();
    void bringInMap();
  });
  $('plan-toast-close').addEventListener('click',()=>$('plan-toast').hidden=true);
  $('plan-toast-link').addEventListener('click',event=>{
    event.preventDefault();
    $('plan-toast').hidden=true;
    showPlanner();
  });

  $('plan-form').addEventListener('submit',async event=>{
    event.preventDefault();
    if(!canEdit()||room!==editorRoom)return;
    const day=$('plan-date').value,value=$('plan-place').value,duration=Number($('plan-duration').value);
    const ref=catalog.has(value)?value:'';
    const map=value==='google'?selectedMap:null;
    const custom=value==='custom'||value==='google'?$('plan-custom').value.trim():'';
    if(value==='google'&&(!map||map.url!==mapInput.value)){
      $('plan-error').textContent='請先按「帶入地點」，確認地圖連結後再加入。';
      return;
    }
    if(!dayKeys.has(day)||(!ref&&!custom)||!Number.isInteger(duration)||duration<5||duration>1440){
      $('plan-error').textContent='請確認日期、地點與停留分鐘數。';
      return;
    }
    const existing=entries(day);
    if(existing.length>=40&&editing?.day!==day){
      $('plan-error').textContent='這天已安排 40 站，請先調整原有行程。';
      return;
    }
    const id=editing?.id??crypto.randomUUID();
    const entry={id,ref,custom,time:normalizeTime($('plan-time').value),duration,note:$('plan-note').value.trim(),...(map?{map}:{})};
    const next={...visibleEntries()};
    if(editing?.day===day)next[day]=existing.map(item=>item.id===id?entry:item);
    else{
      if(editing)next[editing.day]=entries(editing.day).filter(item=>item.id!==id);
      next[day]=[...existing,entry];
    }
    if(!await saveEntries(next,editorRevision))return;
    state.day=day;
    persist();
    $('plan-editor').close();
    applyChange();
    notify(room?'已同步家庭行程':editing?'已儲存行程變更':'已加入 '+day+' 的行程',location.hash!=='#planner');
    editing=null;
  });

  $('plan-stops').addEventListener('click',async event=>{
    const button=event.target.closest('button');
    if(!button||!canEdit())return;
    const {planEdit,planId,planMove,planRemove}=button.dataset;
    if(planEdit){showEditor({id:planEdit});return;}
    const stops=entries(state.day),index=stops.findIndex(entry=>entry.id===(planId??planRemove));
    if(index<0)return;
    if(planRemove){
      if(!await saveEntries({...visibleEntries(),[state.day]:stops.filter(entry=>entry.id!==planRemove)}))return;
      $('plan-new').focus({preventScroll:true});
      notify('已移除這一站');
      return;
    }
    const other=index+Number(planMove);
    if(!stops[other])return;
    const moved=[...stops];
    [moved[index],moved[other]]=[moved[other],moved[index]];
    if(!await saveEntries({...visibleEntries(),[state.day]:moved}))return;
    $('plan-stops').querySelector('[data-plan-id="'+CSS.escape(planId)+'"][data-plan-move="'+planMove+'"]:not(:disabled)')?.focus({preventScroll:true});
  });

  window.addEventListener('trip:room-changed',()=>{
    if(tripRoom.token===room)return;
    stopMapLookup();
    room=tripRoom.token;
    shared=null;
    connectionError='';
    applyChange();
    if(room)void refreshFamily();
  });
  window.addEventListener('hashchange',()=>{
    if(location.hash==='#planner')void refreshFamily();
  });
  setInterval(()=>{
    if(room&&!document.hidden)void refreshFamily();
  },8000);
  render();
  if(room)void refreshFamily();
  return {selectDay,summary,datesFor,showEditor,entries,get day(){return state.day;}};
}
