import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {OFF_SEASON_PROGRAM_V2} from '../js/v3/offseason-program.js';
import {BASE_EXERCISES} from '../js/v3/base-exercise-catalog.js';
import {exerciseProfile} from '../js/v3/exercise-recommendations.js';
import {OFF_SEASON_TARGETS} from '../js/v3/hypertrophy.js';
import {offSeasonBlock,blockExercises,blockPhase} from '../js/v3/offseason-block.js';
import {setWeekMode,setOffSeasonBlockStart,offSeasonBlockStart} from '../js/v3/week-mode.js';
import {V3LocalRepository} from '../js/v3/repository.js';
import {V3RoutineService,offSeasonRoutineId} from '../js/v3/routine-service.js';
import {V3TrainingEngine} from '../js/v3/training-engine.js';
import {installRolloutControl} from '../js/v3/rollout-state.js';

const USER='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const memory=()=>{const data=new Map();return {getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,String(value)),removeItem:key=>data.delete(key)};};
const ALIAS={front_deltoids:'deltoids',brachialis:'biceps',obliques:'core'};
const SKIP=new Set(['activation','power','speed']);

test('off-season program v2 keeps every muscle inside its weekly off-season range',()=>{
  const totals=Object.fromEntries(Object.keys(OFF_SEASON_TARGETS).map(key=>[key,0]));
  for(const [day,source] of Object.entries(OFF_SEASON_PROGRAM_V2)){
    let sets=0;
    for(const item of source.exercises){
      const base=BASE_EXERCISES.find(row=>row.stable_key===item.stable_key);assert.ok(base,item.stable_key);assert.equal(base.measurement_kind,item.measurement_kind,item.stable_key);
      const profile=exerciseProfile(base);if(SKIP.has(profile.role))continue;sets+=item.sets;
      const primary=new Set(profile.primary_muscles.map(muscle=>ALIAS[muscle]??muscle).filter(muscle=>totals[muscle]!=null));
      for(const muscle of primary)totals[muscle]+=item.sets;
      for(const muscle of new Set(profile.secondary_muscles.map(value=>ALIAS[value]??value).filter(value=>totals[value]!=null)))if(!primary.has(muscle))totals[muscle]+=item.sets/2;
    }
    assert.ok(sets<=24,`day ${day}: ${sets} sets`);
  }
  for(const [muscle,[min,max]] of Object.entries(OFF_SEASON_TARGETS))assert.ok(totals[muscle]>=min&&totals[muscle]<=max,`${muscle} ${totals[muscle]} outside ${min}-${max}`);
});

test('the block counts weeks from the off-season start, can be restarted and ends with the off-season',()=>{
  const storage=memory();
  assert.equal(offSeasonBlock(USER,'2026-11-27',{storage}),null);
  setWeekMode(USER,'2026-11-25','off_season',{storage});
  assert.equal(offSeasonBlock(USER,'2026-11-27',{storage}).week,1);
  assert.deepEqual([1,2,3,4,5,6,7,8,9,0].map(blockPhase),['adaptation','accumulation','accumulation','deload','accumulation2','accumulation2','accumulation2','transition','finished','pending']);
  assert.equal(setOffSeasonBlockStart(USER,'2026-12-04',{storage}),'2026-11-30');
  const pending=offSeasonBlock(USER,'2026-11-27',{storage});assert.equal(pending.week,0);assert.equal(pending.phase,'pending');
  assert.equal(offSeasonBlock(USER,'2026-12-21',{storage}).phase,'deload');
  assert.equal(offSeasonBlock(USER,'2027-01-18',{storage}).phase,'transition');
  assert.equal(offSeasonBlock(USER,'2027-01-25',{storage}).phase,'finished');
  setWeekMode(USER,'2026-11-25','match',{storage});
  assert.equal(offSeasonBlockStart(USER,{storage}),null);assert.equal(offSeasonBlock(USER,'2026-12-21',{storage}),null);
  assert.throws(()=>setOffSeasonBlockStart(USER,'2026-12-01',{storage}),/fuera de temporada/);
});

test('each block phase adjusts sets and RIR without touching the routine',()=>{
  const catalogRows=BASE_EXERCISES.map(row=>({...row,id:`cat-${row.stable_key}`}));
  const day=index=>OFF_SEASON_PROGRAM_V2[index].exercises.map((item,position)=>({id:`r${position}`,exercise_catalog_id:`cat-${item.stable_key}`,prescription_snapshot:{sets:item.sets,min:item.min,max:item.max,target_rir:item.target_rir,measurement_kind:item.measurement_kind}}));
  const by=(list,key)=>list.find(ex=>ex.exercise_catalog_id===`cat-${key}`).prescription_snapshot;
  const at=(phase,week,index)=>blockExercises(day(index),{week,phase},{dayIndex:index,catalogRows});
  const original=day(1);
  assert.equal(by(at('adaptation',1,1),'press-banca').target_rir,3);
  const deload=at('deload',4,1);assert.equal(by(deload,'press-banca').sets,2);assert.equal(by(deload,'press-banca').target_rir,3);assert.equal(by(deload,'elevacion-lateral').target_rir,3);
  assert.deepEqual(by(deload,'press-banca').block_adjustment,{schema_version:1,week:4,phase:'deload',base_sets:4,base_target_rir:2});
  const block2=at('accumulation2',5,1);assert.equal(by(block2,'curl-biceps-barra').sets,3);assert.equal(by(block2,'extension-triceps-polea').sets,3);assert.equal(by(block2,'press-banca').sets,4);
  const thursday=at('accumulation2',6,4);assert.equal(by(thursday,'cruce-poleas').sets,4);assert.equal(by(thursday,'face-pull').sets,4);
  const transition=at('transition',8,2);assert.equal(by(transition,'salto-cajon').sets,4);assert.equal(by(transition,'sentadilla-prensa').sets,3);assert.equal(by(transition,'plancha-pallof').target_rir??null,null);
  assert.deepEqual(day(1),original,'the input routine is not mutated');
  assert.equal(blockExercises(original,{week:9,phase:'finished'},{dayIndex:1,catalogRows}),original);
});

test('a deload-week Monday starts the v2 routine with the deload prescription; owner edits are respected',async()=>{
  const previous=globalThis.localStorage;globalThis.localStorage=memory();
  const reset=installRolloutControl({snapshot:()=>({updateRequired:false,remoteWritesAllowed:true,flags:{v3_enabled:true,v3_storage_enabled:true,v3_training_enabled:true,v3_routines_enabled:true,v3_signals_enabled:true,v3_coach_enabled:false}}),refreshIfDue:async()=>{}});
  const repository=await V3LocalRepository.open({indexedDB:new IDBFactory(),userId:USER,featureEnabled:true});
  try{
    setWeekMode(USER,'2026-11-30','off_season');
    const engine=new V3TrainingEngine({repository,featureEnabled:true,routinesEnabled:true,now:()=>new Date(2026,11,21,18)});
    const monday=await engine.createSession({dayIndex:1,useRoutine:true});
    assert.equal(monday.session.routine_version,2);assert.equal(monday.session.routine_id,await offSeasonRoutineId(USER,1));
    const bench=monday.exercises.find(ex=>ex.catalog.stable_key==='press-banca').prescription_snapshot;
    assert.equal(bench.sets,2);assert.equal(bench.block_adjustment.phase,'deload');
    assert.equal(monday.session.routine_snapshot.exercises.find(ex=>ex.exercise_name_snapshot===monday.exercises[0].exercise_name_snapshot).prescription_snapshot.sets,4,'the routine version keeps 4 sets');
    // An owner edit stops the app from publishing programs over it.
    const service=new V3RoutineService({repository,featureEnabled:true}),[graph]=await service.seedOffSeason();
    const edited=await service.createVersion(graph.template.id,{exercises:graph.snapshot.exercises.slice(0,3)});
    assert.equal(await service.isCustomized(graph.template.id),true);
    assert.equal((await service.seedOffSeason())[0].version.id,edited.version.id);
  }finally{reset();repository.close();globalThis.localStorage=previous;}
});

test('in off-season Entrenar lists the off-season routines and starts Torso A on any day',async()=>{
  const {V3TrainingUI}=await import('../js/v3/training-ui.js');
  class Element{
    constructor(tag){this.tag=tag;this.children=[];this.dataset={};this.value='';this.hidden=false;this.listeners={};this.textContent='';this.className='';}
    append(...children){this.children.push(...children);}
    insertBefore(child,reference){const index=this.children.indexOf(reference);index<0?this.children.push(child):this.children.splice(index,0,child);}
    replaceChildren(...children){this.children=children;}
    setAttribute(name,value){this[name]=value;}
    addEventListener(name,listener){this.listeners[name]=listener;}
    get options(){return this.children.filter(child=>child.tag==='option');}
    click(){return this.listeners.click?.();}
  }
  const find=(root,predicate)=>predicate(root)?root:root.children.map(child=>find(child,predicate)).find(Boolean);
  const previous={document:globalThis.document,localStorage:globalThis.localStorage};
  globalThis.localStorage=memory();globalThis.document={createElement:tag=>new Element(tag)};
  const reset=installRolloutControl({snapshot:()=>({updateRequired:false,remoteWritesAllowed:true,flags:{v3_enabled:true,v3_storage_enabled:true,v3_training_enabled:true,v3_routines_enabled:true}}),refreshIfDue:async()=>{}});
  const repository=await V3LocalRepository.open({indexedDB:new IDBFactory(),userId:USER,featureEnabled:true});
  try{
    setWeekMode(USER,'2026-12-14','off_season');
    const engine=new V3TrainingEngine({repository,featureEnabled:true,routinesEnabled:true,now:()=>new Date(2026,11,16,18)});
    const ui=new V3TrainingUI({root:new Element('section'),engine,onClose:()=>{}});ui.run=task=>task();ui.message=new Element('p');
    const shell=new Element('section');await ui.renderStart(shell);
    // "Entrenar otra cosa" lists every off-season routine; Torso A starts on a Wednesday.
    const rows=[];const walk=node=>{if(String(node.className).includes('v3-option-row'))rows.push(node);node.children.forEach(walk);};walk(shell);
    assert.deepEqual(rows.map(row=>row.children.map(child=>child.textContent).join(' | ')),['Torso A | Lunes: Empuje y tirón pesado','Piernas A | Martes: Cuádriceps','Torso B | Jueves: Inclinado y brazos','Piernas B | Viernes: Cadera y glúteo','Sesión suave | Sábado o domingo, opcional y tranquila','Musculación libre | Elegís los ejercicios sobre la marcha']);
    await rows[0].click();
    const snapshot=await engine.snapshot();
    assert.equal(snapshot.session.session_date,'2026-12-16');assert.equal(snapshot.session.routine_id,await offSeasonRoutineId(USER,1));assert.equal(snapshot.session.label,'Fuera de temporada · Torso A');
    assert.equal(snapshot.exercises[0].prescription_snapshot.block_adjustment.phase,'adaptation');
  }finally{reset();repository.close();globalThis.document=previous.document;globalThis.localStorage=previous.localStorage;}
});

test('the optional weekend session is light, fits the weekly ranges and is offered Saturday or Sunday once',async()=>{
  const {OFF_SEASON_WEEKEND,gymDaysFor}=await import('../js/v3/offseason-program.js');
  const {V3TodayService}=await import('../js/v3/today-service.js');
  const totals=Object.fromEntries(Object.keys(OFF_SEASON_TARGETS).map(key=>[key,0]));
  for(const source of [...Object.values(OFF_SEASON_PROGRAM_V2),OFF_SEASON_WEEKEND[6]])for(const item of source.exercises){
    const base=BASE_EXERCISES.find(row=>row.stable_key===item.stable_key);assert.ok(base,item.stable_key);assert.equal(base.measurement_kind,item.measurement_kind,item.stable_key);
    const profile=exerciseProfile(base);if(SKIP.has(profile.role))continue;
    const primary=new Set(profile.primary_muscles.map(muscle=>ALIAS[muscle]??muscle).filter(muscle=>totals[muscle]!=null));
    for(const muscle of primary)totals[muscle]+=item.sets;
    for(const muscle of new Set(profile.secondary_muscles.map(value=>ALIAS[value]??value).filter(value=>totals[value]!=null)))if(!primary.has(muscle))totals[muscle]+=item.sets/2;
  }
  for(const [muscle,[min,max]] of Object.entries(OFF_SEASON_TARGETS))assert.ok(totals[muscle]>=min&&totals[muscle]<=max,`${muscle} ${totals[muscle]} outside ${min}-${max} with the weekend session`);
  assert.ok(OFF_SEASON_WEEKEND[6].exercises.every(item=>item.target_rir==null||item.target_rir>=3),'weekend stays far from failure');
  assert.deepEqual(gymDaysFor('off_season'),[1,2,4,5]);assert.deepEqual(gymDaysFor('off_season',{includeOptional:true}),[1,2,4,5,6,0]);
  const previous=globalThis.localStorage;globalThis.localStorage=memory();
  const reset=installRolloutControl({snapshot:()=>({updateRequired:false,remoteWritesAllowed:true,flags:{v3_enabled:true,v3_storage_enabled:true,v3_signals_enabled:true,v3_training_enabled:true,v3_routines_enabled:true,v3_coach_enabled:false}}),refreshIfDue:async()=>{}});
  const repository=await V3LocalRepository.open({indexedDB:new IDBFactory(),userId:USER,featureEnabled:true});
  try{
    setWeekMode(USER,'2026-12-21','off_season');
    let today=new Date(2026,11,26,17);
    const service=new V3TodayService({repository,now:()=>today});
    let summary=await service.summary();
    assert.equal(summary.hasRoutine,false);assert.equal(summary.optionalSession,true);assert.equal(summary.completedToday,false);
    const saturday=await service.startToday();
    assert.equal(saturday.session.routine_id,await offSeasonRoutineId(USER,6));assert.equal(saturday.exercises[0].catalog.stable_key,'cardio-suave');
    await service.engine.saveSet(saturday.exercises[1].id,{load_kg:'8',reps:'12',duration_seconds:null,rir:'3',is_completed:true},{position:0});
    await service.engine.finishSession({rpe:4});
    assert.equal((await service.summary()).completedToday,true);
    today=new Date(2026,11,27,10);summary=await service.summary();
    assert.equal(summary.doneSaturday,true);assert.equal(summary.optionalSession,false);
    // Sunday without a Saturday session still offers it.
    today=new Date(2027,0,3,10);summary=await service.summary();
    assert.equal(summary.optionalSession,true);
    const sunday=await service.startToday();assert.equal(sunday.session.routine_id,await offSeasonRoutineId(USER,6));
  }finally{reset();repository.close();globalThis.localStorage=previous;}
});
