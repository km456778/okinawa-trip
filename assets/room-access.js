const tripRoom=(()=>{
  const roomStorage='okinawa-family-room';
  const deviceStorage='okinawa-family-device-v1';
  const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
  let token='',fallbackDevice='';
  try{token=sessionStorage.getItem(roomStorage)||'';}catch{}

  function remember(value){
    if(token===value)return;
    token=value;
    try{
      if(value)sessionStorage.setItem(roomStorage,value);
      else sessionStorage.removeItem(roomStorage);
    }catch{}
    window.dispatchEvent(new Event('trip:room-changed'));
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

  return {get token(){return token;},remember,newKey,deviceKey};
})();
