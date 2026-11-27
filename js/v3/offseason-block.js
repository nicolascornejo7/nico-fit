// 8-week off-season hypertrophy block (rules, no AI). The routine stays the
// same; each week only adjusts sets and RIR when a session starts:
//  week 1 adaptation (RIR +1) · 2–3 accumulation · 4 deload (~60% sets, RIR 3+)
//  5–7 accumulation 2 (+1 set chest/rear delts/arms) · 8 transition to
//  pre-season (~70% strength sets, +1 jump set). After week 8 nothing changes.
import {weekModeFor,weekStartOf,offSeasonBlockStart} from './week-mode.js';
import {exerciseProfile} from './exercise-recommendations.js';
import {plyoProfile} from './plyometrics.js';

const DAY=86400000;
export const OFF_SEASON_BLOCK_WEEKS=8;
export const BLOCK_PHASES=Object.freeze({
  pending:{label:'Por empezar',detail:'El bloque arranca el lunes indicado; hasta entonces la rutina va sin ajustes.'},
  adaptation:{label:'Adaptación',detail:'Series completas con 1 repetición más en reserva: encontrá tus cargas.'},
  accumulation:{label:'Acumulación',detail:'Series completas al RIR indicado; subí el peso al llegar al tope del rango.'},
  deload:{label:'Descarga',detail:'≈60% de las series y RIR 3–4: recuperás para el segundo bloque.'},
  accumulation2:{label:'Acumulación 2',detail:'+1 serie en pecho, deltoide posterior y brazos.'},
  transition:{label:'Transición a pretemporada',detail:'≈70% de las series de fuerza y +1 serie de saltos; sumá sprints cortos progresivos.'},
  finished:{label:'Bloque terminado',detail:'Reiniciá el bloque o volvé a "Con partido" cuando empiece la pretemporada.'}
});
// Block 2 extra sets, by off-season day (only if the exercise is in the routine).
export const BLOCK_EXTRA_SETS=Object.freeze({1:['curl-biceps-barra','extension-triceps-polea'],4:['cruce-poleas','face-pull']});

export const blockPhase=week=>week<1?'pending':week===1?'adaptation':week<=3?'accumulation':week===4?'deload':week<=7?'accumulation2':week===8?'transition':'finished';

export function offSeasonBlock(userId,date,{storage=globalThis.localStorage}={}){
  if(weekModeFor(userId,date,{storage})!=='off_season')return null;
  const start=offSeasonBlockStart(userId,{storage});if(!start)return null;
  const week=Math.floor((Date.parse(`${weekStartOf(date)}T12:00:00Z`)-Date.parse(`${start}T12:00:00Z`))/(7*DAY))+1;
  const phase=blockPhase(week);
  return {week:Math.max(0,week),total:OFF_SEASON_BLOCK_WEEKS,start,phase,...BLOCK_PHASES[phase]};
}

const isPower=row=>{if(!row)return false;if(plyoProfile(row))return true;const role=exerciseProfile(row)?.role;return role==='power'||role==='speed';};
const scaled=(sets,factor)=>Math.max(1,Math.round(sets*factor));

// Returns routine exercises with the week's prescription; metadata keeps the
// routine's original sets/RIR so history shows what was adjusted.
export function blockExercises(exercises,block,{dayIndex,catalogRows=[]}={}){
  if(!block||block.week<1||block.phase==='finished')return exercises;
  const rows=new Map(catalogRows.map(row=>[row.id,row])),extra=new Set(BLOCK_EXTRA_SETS[dayIndex]??[]);
  return exercises.map(ex=>{
    const rx=structuredClone(ex.prescription_snapshot),row=rows.get(ex.exercise_catalog_id),power=isPower(row),base={sets:rx.sets,target_rir:rx.target_rir??null};
    const rir=value=>rx.target_rir==null?null:value;
    if(block.phase==='adaptation')rx.target_rir=rir(Math.min(4,rx.target_rir+1));
    if(block.phase==='deload'){rx.sets=scaled(rx.sets,0.6);rx.target_rir=rir(Math.max(rx.target_rir,3));}
    if(block.phase==='accumulation2'&&extra.has(row?.stable_key))rx.sets+=1;
    if(block.phase==='transition'){rx.sets=power?rx.sets+1:scaled(rx.sets,0.7);rx.target_rir=rir(Math.max(rx.target_rir,2));}
    rx.block_adjustment={schema_version:1,week:block.week,phase:block.phase,base_sets:base.sets,base_target_rir:base.target_rir};
    return {...ex,prescription_snapshot:rx};
  });
}
