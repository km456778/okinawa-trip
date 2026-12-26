function createTripPlanner({days,places,spots,escapeText,formatMinutes,roadMinutes,directions,placeLink,onChange,showPlanner}){
  const $=id=>document.getElementById(id);
  const storageKey='oki-itinerary-v1';
  const timePattern=/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
  const fixed=Object.entries(places).map(([id,place])=>({id,...place}));
  const catalog=new Map([...spots,...fixed].map(place=>[place.id,place]));
  const dayKeys=new Set(days.map(day=>day.d));
  const dateLabel=(day,index)=>'第 '+(index+1)+' 天 · '+day.d+'（'+day.w+'）';
  const normalizeTime=time=>typeof time==='string'&&timePattern.test(time)?time:'';
  const toMinutes=time=>{const [hours,minutes]=time.split(':').map(Number);return hours*60+minutes;};
  let state={day:days[0].d,entries:{}},storageAvailable=true,editing=null,toastTimer;

  try{
    const saved=JSON.parse(localStorage.getItem(storageKey)||'null');
    if(dayKeys.has(saved?.day))state.day=saved.day;
    for(const key of dayKeys){
      if(!Array.isArray(saved?.entries?.[key]))continue;
      state.entries[key]=saved.entries[key].filter(item=>item&&typeof item.id==='string'&&
        (catalog.has(item.ref)||typeof item.custom==='string'&&item.custom.trim())&&
        Number.isInteger(item.duration)&&item.duration>=5&&item.duration<=1440).slice(0,40)
        .map(item=>({...item,time:normalizeTime(item.time),custom:String(item.custom||'').slice(0,80),note:String(item.note||'').slice(0,180)}));
    }
  }catch{storageAvailable=false;}

  const entries=key=>state.entries[key]??[];
  const actualPlace=entry=>catalog.get(entry.ref);
  const displayPlace=entry=>actualPlace(entry)??{n:entry.custom,q:entry.custom+' 沖縄'};
  const dayOption=(day,i)=>'<option value="'+escapeText(day.d)+'">'+escapeText(dateLabel(day,i))+'</option>';

  function persist(){
    try{localStorage.setItem(storageKey,JSON.stringify(state));storageAvailable=true;}
    catch{storageAvailable=false;}
    $('plan-local').textContent=storageAvailable?'行程儲存在這台裝置，時間採日本時間。':'這個瀏覽器暫時無法儲存行程，關閉分頁前請保留需要的內容。';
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
    const start=actualPlace(a),end=actualPlace(b);
    return start&&end?roadMinutes(start,end):null;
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
    $('plan-days').querySelectorAll('button').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.planDay===day.d)));
    $('plan-empty').hidden=!!stops.length;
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
        '<a class="plan-link" href="'+escapeText(placeLink(place))+'" target="_blank" rel="noopener">查看位置</a></div>'+
        '<div class="plan-edit-actions">'+
        '<button type="button" data-plan-edit="'+id+'" aria-label="編輯 '+name+'">編輯</button>'+
        '<button type="button" data-plan-move="-1" data-plan-id="'+id+'" aria-label="往上移動 '+name+'"'+(!i?' disabled':'')+'>上移</button>'+
        '<button type="button" data-plan-move="1" data-plan-id="'+id+'" aria-label="往下移動 '+name+'"'+(i===stops.length-1?' disabled':'')+'>下移</button>'+
        '<button type="button" data-plan-remove="'+id+'" aria-label="移除 '+name+'">移除</button>'+
        '</div></article></li>';
    }).join('');
  }

  function updatePlace(resetDuration){
    const value=$('plan-place').value;
    const custom=value==='custom';
    $('plan-custom-field').hidden=!custom;
    $('plan-custom').required=custom;
    if(resetDuration)$('plan-duration').value=catalog.get(value)?.st??(custom?45:20);
  }

  function showEditor({ref='',id='',day=state.day}={}){
    const entry=entries(state.day).find(item=>item.id===id);
    editing=entry?{id,day:state.day}:null;
    $('plan-editor-title').textContent=entry?'編輯停靠點':'新增一站';
    $('plan-save').textContent=entry?'儲存變更':'加入行程';
    $('plan-date').value=dayKeys.has(day)?day:state.day;
    $('plan-place').value=entry?(entry.ref||'custom'):ref;
    $('plan-time').value=entry?.time??'';
    $('plan-note').value=entry?.note??'';
    $('plan-custom').value=entry?.custom??'';
    updatePlace(!entry);
    if(entry)$('plan-duration').value=entry.duration;
    $('plan-error').textContent='';
    $('plan-editor').showModal();
  }

  function applyChange(){
    persist();
    render();
    onChange();
  }

  $('plan-days').innerHTML=days.map((day,i)=>'<button type="button" data-plan-day="'+escapeText(day.d)+'" aria-label="'+escapeText(dateLabel(day,i))+'"><strong>'+escapeText(day.d)+'</strong><span>'+escapeText(day.w)+'</span></button>').join('');
  $('plan-date').innerHTML=days.map(dayOption).join('');
  const option=place=>'<option value="'+escapeText(place.id)+'">'+escapeText(place.n)+'</option>';
  $('plan-place').innerHTML='<option value="">選擇地點</option><option value="custom">自行輸入地點</option><optgroup label="景點">'+spots.map(option).join('')+'</optgroup><optgroup label="機場、住宿和租車">'+fixed.map(option).join('')+'</optgroup>';
  $('plan-days').addEventListener('click',event=>{
    const day=event.target.closest('[data-plan-day]')?.dataset.planDay;
    if(day)selectDay(day);
  });
  $('plan-new').addEventListener('click',()=>showEditor());
  $('plan-editor').querySelector('[data-plan-close]').addEventListener('click',()=>$('plan-editor').close());
  $('plan-place').addEventListener('change',()=>updatePlace(true));
  $('plan-toast-close').addEventListener('click',()=>$('plan-toast').hidden=true);
  $('plan-toast-link').addEventListener('click',event=>{
    event.preventDefault();
    $('plan-toast').hidden=true;
    showPlanner();
  });

  $('plan-form').addEventListener('submit',event=>{
    event.preventDefault();
    const day=$('plan-date').value,value=$('plan-place').value,duration=Number($('plan-duration').value);
    const ref=catalog.has(value)?value:'',custom=value==='custom'?$('plan-custom').value.trim():'';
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
    const entry={id,ref,custom,time:normalizeTime($('plan-time').value),duration,note:$('plan-note').value.trim()};
    if(editing?.day===day)state.entries[day]=existing.map(item=>item.id===id?entry:item);
    else{
      if(editing)state.entries[editing.day]=entries(editing.day).filter(item=>item.id!==id);
      state.entries[day]=[...existing,entry];
    }
    state.day=day;
    $('plan-editor').close();
    applyChange();
    notify(editing?'已儲存行程變更':'已加入 '+day+' 的行程',location.hash!=='#planner');
    editing=null;
  });

  $('plan-stops').addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(!button)return;
    const {planEdit,planId,planMove,planRemove}=button.dataset;
    if(planEdit){showEditor({id:planEdit});return;}
    const stops=entries(state.day),index=stops.findIndex(entry=>entry.id===(planId??planRemove));
    if(index<0)return;
    if(planRemove){
      state.entries[state.day]=stops.filter(entry=>entry.id!==planRemove);
      applyChange();
      $('plan-new').focus({preventScroll:true});
      notify('已移除這一站');
      return;
    }
    const other=index+Number(planMove);
    if(!stops[other])return;
    const moved=[...stops];
    [moved[index],moved[other]]=[moved[other],moved[index]];
    state.entries[state.day]=moved;
    applyChange();
    $('plan-stops').querySelector('[data-plan-id="'+CSS.escape(planId)+'"][data-plan-move="'+planMove+'"]:not(:disabled)')?.focus({preventScroll:true});
  });

  render();
  return {selectDay,summary,datesFor,showEditor,entries,get day(){return state.day;}};
}
