import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source=await readFile(new URL('../assets/room-access.js',import.meta.url),'utf8');
const storageKey='okinawa-family-room';
const invite='a'.repeat(43),replacement='b'.repeat(43);

function storage(entries=[]){
  const values=new Map(entries);
  return {
    getItem:key=>values.get(key)??null,
    setItem:(key,value)=>values.set(key,value),
    removeItem:key=>values.delete(key),
  };
}

function openBrowser(localStorage,sessionStorage=storage()){
  const window={localStorage,sessionStorage,dispatchEvent:()=>{}};
  return runInNewContext(source+'\ntripRoom;', {window,localStorage,sessionStorage,Event});
}

test('remembers a verified family invite across tabs with a fresh session',()=>{
  const local=storage();
  const first=openBrowser(local,storage([[storageKey,invite]]));
  assert.equal(first.token,invite);
  assert.equal(openBrowser(local).token,'');
  first.confirm(invite);
  assert.equal(openBrowser(local).token,invite);
});

test('allows this tab to stay joined while the device stops remembering the room',()=>{
  const local=storage();
  const first=openBrowser(local);
  first.remember(invite);
  first.confirm(invite);
  first.setKeepsRoom(false);
  assert.equal(first.token,invite);
  assert.equal(openBrowser(local).token,'');
  assert.equal(openBrowser(local).keepsRoom,false);
  first.setKeepsRoom(true);
  assert.equal(openBrowser(local).token,invite);
});

test('leaving after an invalid invite does not erase a newer confirmed link',()=>{
  const local=storage();
  const first=openBrowser(local),second=openBrowser(local);
  first.remember(invite);
  first.confirm(invite);
  second.remember(replacement);
  second.confirm(replacement);
  first.remember('');
  assert.equal(openBrowser(local).token,replacement);
  second.remember('');
  assert.equal(openBrowser(local).token,'');
});

test('keeps the active session usable when browser storage is blocked',()=>{
  const blocked={
    getItem(){throw Error('blocked');},
    setItem(){throw Error('blocked');},
    removeItem(){throw Error('blocked');},
  };
  const first=openBrowser(blocked,blocked);
  first.remember(invite);
  first.confirm(invite);
  assert.equal(first.token,invite);
  assert.equal(openBrowser(blocked,blocked).token,'');
});
