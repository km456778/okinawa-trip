const tripRoom=(()=>{
  const roomStorage='okinawa-family-room';
  const preferenceStorage='okinawa-family-room-preference';
  const deviceStorage='okinawa-family-device-v1';
  const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
  function readStorage(type,key){
    try{return window[type].getItem(key)??'';}catch{return '';}
  }
  function writeStorage(type,key,value){
    try{
      if(value)window[type].setItem(key,value);
      else window[type].removeItem(key);
    }catch{}
  }
  const validToken=value=>tokenPattern.test(value??'')?value:'';
  let keepsRoom=readStorage('localStorage',preferenceStorage)!=='off';
  const saved=keepsRoom?validToken(readStorage('localStorage',roomStorage)):'';
  let token=saved||validToken(readStorage('sessionStorage',roomStorage));
  let verifiedToken=saved,fallbackDevice='';

  function persistVerifiedRoom(){
    if(token&&token===verifiedToken&&keepsRoom&&readStorage('localStorage',preferenceStorage)!=='off'){
      writeStorage('localStorage',roomStorage,token);
    }
  }

  function remember(value){
    value=validToken(value);
    if(token===value)return;
    if(!value&&readStorage('localStorage',roomStorage)===token){
      writeStorage('localStorage',roomStorage,'');
    }
    token=value;
    verifiedToken='';
    writeStorage('sessionStorage',roomStorage,value);
    window.dispatchEvent(new Event('trip:room-changed'));
  }

  function confirm(value){
    if(!value||value!==token||value===verifiedToken)return;
    verifiedToken=value;
    persistVerifiedRoom();
  }

  function setKeepsRoom(value){
    keepsRoom=value;
    writeStorage('localStorage',preferenceStorage,value?'':'off');
    if(value)persistVerifiedRoom();
    else writeStorage('localStorage',roomStorage,'');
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

  async function deviceKey(){
    if(navigator.locks){
      try{return await navigator.locks.request(deviceStorage,readDeviceKey);}catch{}
    }
    return readDeviceKey();
  }

  return {get token(){return token;},get keepsRoom(){return keepsRoom;},remember,confirm,setKeepsRoom,newKey,deviceKey};
})();
