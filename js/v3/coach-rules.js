import {v3Progression} from './training-progression.js';
import {exerciseFamily} from './exercise-family.js';
import {plyoProfile,PLYO_LIMITS} from './plyometrics.js';
import {MESOCYCLE} from './hypertrophy.js';

const TITLES={normal:'Entrenar normal',maintain:'Mantener carga',progress:'Progresar carga de forma controlada',reduce:'Reducir volumen y mantener margen',activation:'Convertir la sesión en activación',recovery:'Priorizar descanso y recuperación',deload:'Semana de descarga'};

export function applyCoachRules(signals,snapshot){
  const reasons=[],warnings=[...signals.warnings],add=text=>reasons.push(`Regla general: ${text}`);
  const {readinessScore:score,pain,freshness,sleep,energy,daysToMatch,dayIndex}=signals;
  const low=score!=null&&score<60,highLoad=(signals.footballTrend.changePercent??0)>=15||(signals.gymTrend.changePercent??0)>=20;
  const preMatch=signals.hasMatch!==false&&(dayIndex===5||daysToMatch<=1),legsBlocked=daysToMatch<=2||signals.intenseFootball||highLoad;
  let level=score==null?'maintain':'normal';
  if(score!=null)add(`readiness ${score}/100 (sueño ${sleep}/5, energía ${energy}/5, frescura ${freshness}/5, dolor ${pain}/10).`);
  else add('datos incompletos: mantener carga y evitar buscar PRs.');
  if(highLoad){level='reduce';if(signals.footballTrend.changePercent>=15)add(`carga de fútbol +${signals.footballTrend.changePercent}% vs promedio registrado de las 4 semanas previas.`);if(signals.gymTrend.changePercent>=20)add(`carga gym +${signals.gymTrend.changePercent}% vs promedio registrado de las 4 semanas previas.`);}
  if(signals.intenseFootball){level='reduce';add('fútbol intenso registrado en los últimos 2 días (RPE ≥8 y carga ≥480 AU).');}
  if(low||freshness<=2&&freshness!=null){level='reduce';add('readiness bajo o frescura ≤2/5: reducir series antes de aumentar carga.');}
  if(signals.hasMatch===false)add(signals.weekMode==='off_season'?'fuera de temporada: sin restricciones por partido; prioridad hipertrofia y base aeróbica.':'semana sin partido: sin restricciones de prepartido; el sábado es día de entrenamiento.');
  if(daysToMatch<=2)add(`partido en ${daysToMatch} ${daysToMatch===1?'día':'días'}: evitar progresión de piernas.`);
  if(preMatch){level='activation';add('viernes/prepartido tiene prioridad: activación liviana, sin progresión.');}
  if(pain>=4){level='reduce';add(`dolor/molestia ${pain}/10: bloquear progresión y reducir carga/volumen.`);}
  if(preMatch&&pain>=4)level='recovery';
  if(pain>=7||score!=null&&score<40||sleep===1&&energy===1){level='recovery';add('dolor alto o disponibilidad muy baja: preferir descanso/recuperación.');}
  if(dayIndex===0){level='recovery';add('domingo: preservar el día de recuperación.');}
  const meso=signals.block?.week>=1&&signals.block.phase!=='finished'?null:signals.mesocycle,block=signals.block;
  // The off-season block plans its own deload (week 4) and replaces the generic mesocycle.
  if(block?.week>=1&&block.phase!=='finished'){if(block.phase==='deload'&&(level==='normal'||level==='maintain'))level='deload';add(`bloque fuera de temporada: semana ${block.week} de ${block.total} · ${block.label.toLowerCase()}. ${block.detail}`);}
  if(meso?.deloadDue&&(level==='normal'||level==='maintain')){level='deload';add(`${meso.loadingWeeks} semanas seguidas de carga: semana de descarga planificada (≈${Math.round(MESOCYCLE.deloadSetsFactor*100)}% de las series, RIR 4).`);}
  else if(meso?.enoughData&&!meso.deloadDue)add(`mesociclo: semana ${meso.week} de ${MESOCYCLE.loadingWeeks} de carga antes de la descarga.`);
  const recentFreeLegs=(signals.freeWorkoutLoads||[]).filter(row=>row.family==='legs'&&row.daysAgo<=3&&row.completedSets>=3&&(row.volume>=1000||row.rpe>=7));
  if(recentFreeLegs.length)add(`sesión libre de piernas registrada hace ${Math.min(...recentFreeLegs.map(row=>row.daysAgo))} día(s): se restringe progresión de piernas según las series, volumen y RPE realmente registrados.`);
  const plyo=signals.plyo;
  if(plyo?.sets)add(`pliometría 7d: ${plyo.contacts} contactos (alta ${plyo.byIntensity.high}) y ${plyo.sprintMeters} m de sprint.`);
  if(plyo?.overWeekly||plyo?.overHigh)add('pliometría por encima del tope semanal orientativo: reducir saltos antes del partido.');
  if(signals.weekly?.acwr!=null)add(`carga 7d ${signals.weekly.acute} AU = ${signals.weekly.acwr}× tu promedio de 4 semanas.`);
  if(pain>=4)warnings.push('Si la molestia persiste o aumenta, buscá orientación profesional. No es un diagnóstico.');
  const exercises=(snapshot?.exercises??[]).filter(ex=>!ex.deleted_at),adjustments=[];
  const sameType=signals.history.filter(item=>(snapshot?.session.routine_id?item.session.routine_id===snapshot.session.routine_id&&item.session.routine_version===snapshot.session.routine_version:new Date(`${item.session.session_date}T12:00:00Z`).getUTCDay()===dayIndex)&&!item.session.reconstructed&&item.session.id!==snapshot?.session.id&&(!snapshot||item.session.started_at<snapshot.session.started_at))
    .sort((a,b)=>String(b.session.started_at).localeCompare(String(a.session.started_at)));
  const previous=sameType[0];
  if(previous)add(`sesión anterior del mismo tipo: ${previous.session.session_date}, RPE ${previous.session.rpe??'desconocido'}.`);
  if(!previous)warnings.push('Sin sesión anterior del mismo tipo: no se sugiere progresión de carga.');
  for(const exercise of exercises){
    const rx=exercise.prescription_snapshot,family=exerciseFamily(exercise.catalog),legs=family==='legs',unknown=family==='unknown';
    if(unknown)warnings.push(`Sin región corporal declarada: ${exercise.exercise_name_snapshot}; ajuste conservador cuando se bloquean piernas.`);
    const ordinal=exercises.filter(ex=>ex.exercise_catalog_id===exercise.exercise_catalog_id).findIndex(ex=>ex.id===exercise.id);
    const prior=previous?.exercises.filter(ex=>!ex.deleted_at&&ex.exercise_catalog_id===exercise.exercise_catalog_id)[ordinal];
    const done=(prior?.sets??[]).filter(set=>!set.deleted_at&&set.is_completed),loads=done.map(set=>set.load_kg).filter(value=>value!=null),base=loads.length?Math.max(...loads):null;
    let action='maintain_load',suggestedLoad=base,suggestedSets=rx.sets,targetRir=2;
    const explanations=[];
    const conflict=snapshot?.conflicts?.length||previous?.conflicts?.length||[snapshot?.session,exercise,exercise.catalog,...(exercise.sets??[]),previous?.session,prior,prior?.catalog,...(prior?.sets??[])].some(row=>row?.sync_status==='conflict');
    if(level==='recovery'){action='rest';suggestedLoad=null;suggestedSets=0;targetRir=4;explanations.push('La recomendación principal prioriza recuperación.');}
    else if(level==='deload'){action='deload';suggestedSets=rx.block_adjustment?.phase==='deload'?rx.sets:Math.max(1,Math.round(rx.sets*MESOCYCLE.deloadSetsFactor));targetRir=4;explanations.push('Descarga: mismas cargas, menos series y más margen para recuperar.');}
    else if(level==='activation'){action='activation';suggestedLoad=base==null?null:Math.round(base*.8*100)/100;suggestedSets=Math.min(rx.sets,2);targetRir=4;explanations.push('Prepartido: sin aumentos, reducir intensidad y series.');}
    else if(level==='reduce'){action=pain>=4?'reduce_load':'reduce_sets';suggestedLoad=pain>=4&&base!=null?Math.round(base*.9*100)/100:base;suggestedSets=Math.max(1,rx.sets-(low&&rx.sets>=3?2:1));targetRir=3;explanations.push('Reducir volumen antes de buscar nuevos máximos.');}
    else if(legs&&recentFreeLegs.length){action='avoid_leg_progression';targetRir=3;explanations.push('Sesión libre reciente de piernas con carga registrada: evitar progresión hasta recuperar margen.');}
    else if(legsBlocked&&(legs||unknown)){action='avoid_leg_progression';targetRir=3;explanations.push('Cercanía al partido o carga reciente: evitar progresión de piernas.');}
    else if(score!=null&&prior&&previous.session.rpe!=null&&previous.session.rpe<=8&&done.length>=rx.sets&&done.every(set=>set.rir!=null)&&!conflict){
      const result=v3Progression({exercise,history:[previous],session:snapshot.session,readinessScore:score,now:new Date(`${signals.date}T12:00:00`),occurrenceIndex:ordinal});
      if(base!=null&&Number(result.kg)>base){action='progress_load';suggestedLoad=Number(result.kg);}explanations.push(result.text);
    }else explanations.push(conflict?'Conflicto de sincronización pendiente: no se habilita progresión hasta revisar los datos.':'Sin objetivos completos, RIR/RPE conocidos y readiness suficiente no se habilita progresión.');
    const plyoRx=plyoProfile(exercise.catalog);
    if(plyoRx&&!['rest'].includes(action)){
      if(plyoRx.intensity==='high'&&daysToMatch>0&&daysToMatch<=PLYO_LIMITS.highFreeDaysBeforeMatch){action='avoid_high_plyo';suggestedSets=0;targetRir=4;explanations.push(`Partido en ${daysToMatch} ${daysToMatch===1?'día':'días'}: sin pliometría ni sprints intensos.`);}
      else if(daysToMatch===1){action='activation';suggestedSets=Math.min(rx.sets,2);explanations.push(`Activación: hasta ${PLYO_LIMITS.activationContactsDayBefore} contactos, máxima calidad.`);}
      else if(plyo?.overWeekly||plyo?.overHigh&&plyoRx.intensity==='high'){action='reduce_sets';suggestedSets=Math.max(1,rx.sets-1);explanations.push('Tope semanal de contactos alcanzado: una serie menos.');}
    }
    if(conflict){action=level==='normal'?'maintain_load':action;if(action==='progress_load'){action='maintain_load';suggestedLoad=base;}warnings.push('Conflicto local: revisión pendiente; no se habilitan aumentos con esos datos.');}
    adjustments.push({exerciseId:exercise.id,action,suggestedLoad,suggestedSets,targetRir,explanation:explanations.join(' ')});
  }
  if(level==='normal')level=adjustments.some(item=>item.action==='progress_load')?'progress':previous?'maintain':'normal';
  reasons.push(...signals.patterns);
  return {readinessScore:score,recommendationLevel:level,title:TITLES[level],summary:level==='recovery'?'Priorizá recuperación; los ajustes son sugerencias y no modifican tus registros.':'Usá estos ajustes como guía conservadora; los datos originales permanecen disponibles.',reasons,exerciseAdjustments:adjustments,warnings:[...new Set(warnings)]};
}
