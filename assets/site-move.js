(()=>{
  const draftKey='oki-itinerary-v1';
  const deviceKey='okinawa-family-device-v1';
  const nameKey='okinawa-family-display-name';
  const roomKey='okinawa-family-room';
  const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
  const status=document.getElementById('move-status');
  const source=document.querySelector('meta[name=legacy-source]')?.content;
  const target=document.querySelector('meta[name=legacy-target]')?.content;

  function read(key,storage='localStorage'){
    try{return window[storage].getItem(key)||'';}catch{return '';}
  }

  function hasDraft(value){
    try{return Object.values(JSON.parse(value)?.entries??{}).some(day=>Array.isArray(day)&&day.length);}
    catch{return false;}
  }

  function openUrl(origin,room,hash=''){
    const url=new URL('/',origin);
    url.hash=tokenPattern.test(room)?new URLSearchParams({family:room}).toString():hash;
    return url.href;
  }

  if(source){
    const prior=window.opener;
    if(!prior){
      status.textContent='請從原網址的搬移頁開啟，才能接收這台裝置的資料。';
      return;
    }
    let received=false;
    window.addEventListener('message',event=>{
      if(received||event.origin!==source||event.source!==prior||event.data?.type!=='okinawa-move-data')return;
      received=true;
      const {draft,device,name,room,hash}=event.data;
      const draftPresent=typeof draft==='string'&&hasDraft(draft);
      try{
        if(draftPresent&&draft.length>640*1024)throw new Error('draft too large');
        if(draftPresent&&hasDraft(read(draftKey))&&read(draftKey)!==draft){
          throw new Error('existing draft');
        }
        if(draftPresent)localStorage.setItem(draftKey,draft);
        const existingDevice=read(deviceKey);
        if(!tokenPattern.test(existingDevice)&&tokenPattern.test(device))localStorage.setItem(deviceKey,device);
        if((!existingDevice||existingDevice===device)&&!read(nameKey)&&typeof name==='string'&&name.length<=24&&name){
          localStorage.setItem(nameKey,name);
        }
      }catch{
        status.textContent='這次無法帶入草稿。你可以回原網址查看原草稿；若新版已有草稿，可先保留那份資料。';
        prior.postMessage({type:'okinawa-move-failed'},source);
        return;
      }
      prior.postMessage({type:'okinawa-move-done'},source);
      window.opener=null;
      location.replace(openUrl(location.origin,room,typeof hash==='string'&&/^#[a-z-]+$/.test(hash)?hash:''));
    });
    prior.postMessage({type:'okinawa-move-ready'},source);
    return;
  }

  if(!target)return;
  const hash=location.hash;
  const room=new URLSearchParams(hash.slice(1)).get('family')||read(roomKey)||read(roomKey,'sessionStorage');
  const draft=read(draftKey),device=read(deviceKey),name=read(nameKey);
  const destination=openUrl(target,room,/^#[a-z-]+$/.test(hash)?hash:'');
  document.getElementById('move-direct').href=destination;
  document.getElementById('move-legacy').hash=tokenPattern.test(room)?new URLSearchParams({family:room}).toString():hash;
  if(!hasDraft(draft)&&!tokenPattern.test(device)&&!name){
    location.replace(destination);
    return;
  }
  status.textContent='開啟新版時可以一起帶入這台裝置的草稿和暱稱。草稿要在行程頁點「帶入」才會分享給家人。';
  const carry=document.getElementById('move-carry');
  carry.hidden=false;
  let receivingTab;
  carry.addEventListener('click',()=>{
    receivingTab=window.open(new URL('/site-move/receive.html',target),'_blank');
    if(!receivingTab)status.textContent='瀏覽器擋住了新分頁。允許開啟新分頁後，可再試一次。';
  });
  window.addEventListener('message',event=>{
    if(event.origin!==new URL(target).origin||event.source!==receivingTab)return;
    if(event.data?.type==='okinawa-move-ready'){
      receivingTab.postMessage({type:'okinawa-move-data',draft,device,name,room,hash},event.origin);
    }else if(event.data?.type==='okinawa-move-done'){
      status.textContent='已在新版開啟。原本的草稿仍可在原網址查看。';
    }else if(event.data?.type==='okinawa-move-failed'){
      status.textContent='草稿還在原網址。可先回原網址查看，或改用上方連結開啟新版。';
    }
  });
})();
