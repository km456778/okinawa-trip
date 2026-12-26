import { test } from 'node:test';
import assert from 'node:assert/strict';
import { migratePlanStore } from '../durable-plan.mjs';

const fixture={revision:7,entries:{'4/12':[{id:'stop',ref:'bise',custom:'',time:'09:30',duration:60,note:'Meet here'}]}};

function sourceStore(plan=fixture){
  let gate='',current=plan;
  return {
    async freeze(lease){
      if(gate==='sealed')return ['sealed',''];
      if(gate)return ['busy',''];
      gate=lease;
      return ['locked',current?JSON.stringify(current):''];
    },
    async seal(lease,snapshot){
      if(gate!==lease||snapshot!==(current?JSON.stringify(current):''))return false;
      gate='sealed';
      return true;
    },
    async release(lease){if(gate===lease)gate='';},
    write(next){
      if(gate)return 'migrating';
      current=next;
      return 'ok';
    },
  };
}

function targetStore(){
  let row=null;
  return {
    stored:async()=>row,
    stage:async plan=>{
      if(row?.ready)return false;
      row={...plan,ready:false};
      return true;
    },
    activate:async()=>{
      if(!row)return false;
      row.ready=true;
      return true;
    },
  };
}

test('migration freezes edits before copying and preserves the original revision',async()=>{
  const source=sourceStore(),target=targetStore();
  const stage=target.stage;
  target.stage=async plan=>{
    assert.equal(source.write({...fixture,revision:8}),'migrating');
    return stage(plan);
  };
  assert.deepEqual(await migratePlanStore(source,target),{migrated:true,revision:7});
  assert.deepEqual(await target.stored(),{...fixture,ready:true});
  assert.equal(source.write({...fixture,revision:8}),'migrating');
  assert.deepEqual(await migratePlanStore(undefined,target),{migrated:false});
});

test('a failed copy releases the source lock for existing editors',async()=>{
  const source=sourceStore(),target=targetStore();
  target.stage=async()=>{throw Error('target unavailable');};
  await assert.rejects(migratePlanStore(source,target),/target unavailable/);
  assert.equal(source.write({...fixture,revision:8}),'ok');
});

test('startup resumes an interrupted activation using the sealed snapshot',async()=>{
  const source=sourceStore(),target=targetStore();
  const activate=target.activate;
  target.activate=async()=>false;
  await assert.rejects(migratePlanStore(source,target),/activate/);
  assert.equal(source.write({...fixture,revision:8}),'migrating');
  target.activate=activate;
  assert.deepEqual(await migratePlanStore(source,target),{migrated:true});
  assert.deepEqual(await target.stored(),{...fixture,ready:true});
});

test('an empty source is initialized without creating a visible itinerary',async()=>{
  const target=targetStore();
  assert.deepEqual(await migratePlanStore(sourceStore(null),target),{migrated:true,revision:0});
  assert.deepEqual(await target.stored(),{revision:0,entries:{},ready:true});
});
