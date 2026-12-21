import {sessionMetrics} from './training-metrics.js';
import {isV3CoachEnabled} from './feature-flags.js';
import {localDateKey} from '../plan.js';
import {mayStartNewWork} from '../pwa-update-gate.js';
import {buildV3SyncDiagnostic} from './sync-diagnostic.js';
import {buildV3SessionDiagnostic} from './session-diagnostic.js';
import {appBuildId} from '../pwa-version.js';
import {completedRoutineSessions,completedExerciseHint} from './completed-today.js';
import {BOOTSTRAP_PENDING_MESSAGE} from './bootstrap.js';
import {recoveryUserMessage} from './recovery.js';
import {recommendedAlternatives} from './exercise-recommendations.js';
import {V3CoachService} from './coach-service.js';
import {RoutineEditor} from './routine-editor.js';
import {weekModeFor,mondayWithTeam} from './week-mode.js';
import {OFF_SEASON_WEEK,SOLO_MONDAY_DAY,gymDaysFor} from './offseason-program.js';
import {extraDayPlan,daysToMatchFor} from './extra-day.js';
import {offSeasonBlock,blockExercises} from './offseason-block.js';
import {dayNames,shortLabel} from './day-names.js';
import {BASE_EXERCISES} from './base-exercise-catalog.js';
import {plyoHint} from './plyometrics.js';
import {muscleHighlights,muscleMapSvg,CUSTOM_MUSCLES,MUSCLE_NAMES} from './muscle-map.js';
import {BAR_OPTIONS,describePlates,platesPerSide,usesBarbell} from './plates.js';
import {exercisePhotos} from './exercise-photos.js';
import {startingLoad} from './starting-load.js';
import {exerciseProfile} from './exercise-recommendations.js';
import {personalRecords,liveSetRecord} from './hypertrophy.js';

const TUESDAY_PLAN_LABELS={normal:'Rutina completa',reduced:'Trabajo de piernas reducido',leg_recovery:'Recuperación de piernas',general_short:'Sesión breve por disponibilidad general'};

const el=(tag,text='',className='')=>{const node=document.createElement(tag);node.textContent=String(text);if(className)node.className=className;return node;};
const button=(text,action,className='ghost')=>{const node=el('button',text,className);node.type='button';node.addEventListener('click',action);return node;};
const field=(parent,label,{value='',type='number',min,max,step='1'}={})=>{
  const wrapper=el('label',label,'field-label'),input=el(type==='textarea'?'textarea':'input');
  if(type!=='textarea')input.type=type;input.value=value??'';
  if(min!=null)input.min=String(min);if(max!=null)input.max=String(max);
  if(type==='number')input.step=step;
  wrapper.append(input);parent.append(wrapper);return input;
};
const select=(parent,label,options,value)=>{
  const wrapper=el('label',label,'field-label'),node=el('select');
  node.setAttribute('aria-label',label);
  for(const [id,name] of options){const option=el('option',name);option.value=String(id);node.append(option);}if(value!=null)node.value=String(value);
  wrapper.append(node);parent.append(wrapper);return node;
};
const duration=seconds=>`${String(Math.floor(seconds/60)).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')}`;
const formatLocalTime=value=>{if(!value)return '';const date=new Date(value);return Number.isNaN(date.getTime())?'':date.toLocaleTimeString('es-AR',{hour:'2-digit',minute:'2-digit'});};
const confirmDiscard=label=>globalThis.confirm?.(`¿Descartar “${label}”? Se conservará una marca de borrado local para sincronizarla cuando corresponda.`)===true;

export class V3TrainingUI{
  constructor({root,engine,onClose,syncNow=null,pullOnly=null,readinessScore=null}){this.root=root;this.engine=engine;this.onClose=onClose;this.syncNow=syncNow;this.pullOnly=pullOnly;this.readinessScore=readinessScore;this.destroyed=false;this.busy=false;this.lastCompleted=null;this.lastFinishDiagnostic=null;this.viewedCompletedId=null;this.syncing=false;this.onOnline=()=>this.requestSync({automatic:true});}

  async mount(){await this.engine.recover();await this.render();if(this.destroyed)return;const current=this.engine.getState()?.currentExerciseId,card=current&&this.anchorNode({exerciseId:current});if(card)card.scrollIntoView?.({block:'center'});else this.heading?.focus();this.timer=setInterval(()=>this.refreshStatus().catch(()=>{}),1000);globalThis.window?.addEventListener('online',this.onOnline);}
  destroy(){this.destroyed=true;clearInterval(this.timer);globalThis.window?.removeEventListener('online',this.onOnline);this.root.replaceChildren();}

  anchorNode({exerciseId,position,kind}={}){
    if(!exerciseId)return null;
    const card=[...this.root.querySelectorAll('.v3-exercise-card')].find(node=>node.dataset.exerciseId===exerciseId);
    if(!card)return null;
    if(kind==='set')return [...card.querySelectorAll('.v3-inline-set')].find(node=>Number(node.dataset.position)===position)||card;
    if(kind==='add-set')return card.querySelector('.v3-add-set')||card;
    return card;
  }

  async run(task,{anchor=null,focusHeading=true}={}){
    if(this.busy||this.destroyed)return;
    if(!mayStartNewWork()){this.message.textContent='Esta pestaña debe actualizarse antes de iniciar trabajo nuevo.';return;}
    const before=anchor?this.anchorNode(anchor)?.getBoundingClientRect().top:null;
    this.busy=true;this.setDisabled(true);
    try{await task();if(!this.destroyed){await this.render();const after=anchor&&this.anchorNode(anchor);if(before!=null&&after){const focus=anchor.kind==='set'?after.querySelector('.v3-set-complete'):after;focus?.focus?.({preventScroll:true});const delta=after.getBoundingClientRect().top-before;if(delta)this.root.scrollTop+=delta;}else if(focusHeading)this.heading?.focus();}}
    catch(error){if(!this.destroyed){if(error.code==='COACH_PLAN_CHANGED')await this.render();this.message.textContent=error.message;this.message.focus();}}
    finally{this.busy=false;if(!this.destroyed)this.setDisabled(false);}
  }
  setDisabled(value){for(const node of this.root.querySelectorAll('button,input,select,textarea'))node.disabled=value;}

  // Build the next screen off-DOM and swap it in one step, keeping the
  // training screen's own scroll position (it scrolls, not the window).
  async render(){
    const snapshot=await this.engine.snapshot(),state=this.engine.getState();if(this.destroyed)return;
    const keepScroll=this.root.scrollTop,shell=el('div','','v3-training-shell');this.pendingRest=null;
    await this.#build(shell,snapshot,state);if(this.destroyed)return;
    this.root.replaceChildren(shell,...(this.pendingRest?[this.pendingRest]:[]));this.pendingRest=null;
    this.root.scrollTop=keepScroll;
  }

  async #build(shell,snapshot,state){
    const active=!!snapshot&&snapshot.session.status==='draft'&&!this.editor;
    const head=el('header','','v3-training-header');this.heading=el('h2',active?shortLabel(snapshot.session.label):'Entrenar');this.heading.tabIndex=-1;
    const back=button('‹ Volver',()=>this.onClose(),'ghost v3-back-button');back.setAttribute('aria-label','Volver al inicio');head.append(back,this.heading);
    this.clock=null;
    if(active){
      this.clock=el('span',duration(sessionMetrics(snapshot).durationSeconds),'v3-clock');this.clock.setAttribute('aria-label','Tiempo de la sesión');
      const summary=state.view==='summary';
      head.append(this.clock,button(summary?'Seguir':'Terminar',()=>this.run(()=>this.engine.saveUIState({view:summary?'exercises':'summary'})),'ghost v3-finish-button'));
    }
    shell.append(head);
    this.message=el('p','','advice v3-message');this.message.setAttribute('role','status');this.message.setAttribute('aria-live','polite');this.message.tabIndex=-1;shell.append(this.message);
    await this.renderSync(shell);
    this.conflict=el('p','','advice v3-conflict');this.conflict.setAttribute('role','status');this.conflict.setAttribute('aria-live','polite');shell.append(this.conflict);
    if((await this.engine.repository.getBootstrapState()).state==='pending'){
      shell.append(el('p',BOOTSTRAP_PENDING_MESSAGE,'advice'));
      return;
    }
    if(this.editor){await this.editor.render(shell);return;}
    // Coach adjustments still shape the first set's load; the Coach card lives in Hoy.
    this.coachEnabled=isV3CoachEnabled();if(this.coachEnabled){await this.refreshCoach(snapshot);if(this.destroyed)return;}
    if(!active){
      if(this.viewedCompletedId)await this.renderCompleted(shell,this.viewedCompletedId);
      else await this.renderStart(shell);
      return;
    }
    this.renderAdaptation(shell,snapshot);
    const drafts=(await this.engine.repository.listSessions({status:'draft'})).filter(item=>item.started_at&&!item.reconstructed);
    if(drafts.length>1){const picker=select(shell,'Cambiar sesión activa',drafts.map(item=>[item.id,`${item.session_date} · ${item.label}`]),snapshot.session.id);picker.closest?.('label')?.classList.add('v3-session-picker');picker.addEventListener('change',()=>this.run(()=>this.engine.selectSession(picker.value)));}
    if(state.view==='summary')await this.renderSummary(shell,snapshot,state);
    else await this.renderExercises(shell,snapshot,state);
    this.renderRest();
    this.setConflict(snapshot);
  }

  renderRest(){
    this.restTime=null;
    const remaining=this.engine.restRemaining();if(!remaining)return;
    const bar=el('aside','','v3-rest-bar');bar.setAttribute('role','timer');bar.setAttribute('aria-label','Descanso entre series');
    this.restTime=el('strong',`Descanso ${duration(remaining)}`);bar.append(this.restTime,button('Omitir',()=>this.run(()=>this.engine.skipRest(),{anchor:{exerciseId:this.engine.getState()?.currentExerciseId},focusHeading:false}),'ghost'));
    this.pendingRest=bar;
  }
  async renderStart(shell){
    if(this.lastCompleted){const metrics=sessionMetrics(this.lastCompleted);shell.append(el('p',`Entrenamiento guardado: ${metrics.completedSets} series · RPE ${metrics.rpe}.`,'advice v3-saved-note'));this.setConflict(this.lastCompleted);}
    const now=this.engine.now(),dayIndex=now.getDay(),date=localDateKey(now),mode=weekModeFor(this.engine.repository.userId,date),offSeason=mode==='off_season',mondaySolo=!offSeason&&!mondayWithTeam(this.engine.repository.userId,date);
    // Off-season weekend: the light session is offered Saturday or Sunday, once.
    const weekendDay=offSeason&&(dayIndex===6||dayIndex===0),doneSaturday=weekendDay&&dayIndex===0&&(await completedRoutineSessions(this.engine.repository,{date:localDateKey(new Date(now.getTime()-86400000)),dayIndex:6,mode})).length>0;
    const hasRoutine=gymDaysFor(mode,{mondaySolo,includeOptional:!doneSaturday}).includes(dayIndex);
    const names=dayNames(mode,{mondaySolo}),today=doneSaturday?{title:'Descanso',subtitle:'Ya hiciste la sesión suave el sábado. Recuperá para el lunes.'}:names[dayIndex]??{title:'Hoy',subtitle:''};
    const completed=hasRoutine?await completedRoutineSessions(this.engine.repository,{date,dayIndex,mode,mondaySolo}):[];
    const primary=el('section','','card v3-training-primary');shell.append(primary);
    const block=offSeason?offSeasonBlock(this.engine.repository.userId,date):null;
    if(block&&block.week>=1&&block.phase!=='finished')primary.append(el('p',`Semana ${block.week} de ${block.total}: ${block.label.toLowerCase()}`,'v3-kicker'));
    if(completed.length){
      const latest=await this.engine.snapshot(completed[0].id),metrics=sessionMetrics(latest);
      primary.append(el('h3',today.title,'v3-day-title'),el('p','✓ Completado','v3-completed-label'),el('p',`${latest.exercises.length} ejercicios y ${metrics.completedSets} series registradas.`,'muted'));
      primary.append(button('Ver entrenamiento realizado',()=>{this.viewedCompletedId=latest.session.id;return this.render();},'ghost wide'));
      if(completed.length>1){const others=document.createElement('details');others.className='v3-completed-more';others.append(el('summary',`Otras sesiones de hoy (${completed.length-1})`));for(const session of completed.slice(1))others.append(button(`Ver sesión de ${formatLocalTime(session.started_at)}`,()=>{this.viewedCompletedId=session.id;return this.render();}));primary.append(others);}
    }else if(hasRoutine){
      primary.append(el('h3',today.title,'v3-day-title'));if(today.subtitle)primary.append(el('p',today.subtitle,'v3-day-subtitle'));
      if(block&&block.week>=1&&block.phase!=='finished')primary.append(el('p',block.detail,'muted v3-block-note'));
      const preview=await this.routinePreview(dayIndex,{offSeason,mondaySolo,block}).catch(()=>null);
      if(preview?.length){
        const list=el('ol','','v3-routine-preview');for(const item of preview){const row=el('li');row.append(el('span',item.name),el('span',`${item.sets}×`,'v3-preview-sets'));list.append(row);}
        primary.append(el('p',`${preview.length} ejercicios, ${preview.reduce((sum,item)=>sum+item.sets,0)} series`,'v3-preview-total'),list);
      }
      if(dayIndex===2&&!offSeason&&!mondaySolo&&this.engine.routines){
        try{
          const tuesday=(await this.engine.routines.seedDefaults()).find(graph=>graph.version.day_index===2);
          const decision=await new V3CoachService({engine:this.engine,featureEnabled:true,now:this.engine.now}).tuesdayPlan({base:tuesday.snapshot});
          const plan=el('section','','v3-tuesday-plan');primary.append(plan);
          plan.append(el('h4',decision.selectedVariant==='normal'?'Hoy corresponde la rutina completa':decision.selectedVariant==='general_short'?'Hoy conviene una sesión breve':decision.legLoadVariant==='normal'?'Hoy ajusté la rutina por tu disponibilidad general':'Hoy reduje el trabajo de piernas'));
          plan.append(el('p',`${TUESDAY_PLAN_LABELS[decision.selectedVariant]}: ${decision.totalSets} series`,'muted'));
          const why=document.createElement('details');why.className='v3-why';why.append(el('summary','Por qué'));for(const reason of decision.reasons)why.append(el('p',reason,'muted'));
          const catalogRows=await this.engine.repository.listRecords('exercise_catalog',{includeDeleted:true});
          for(const exercise of tuesday.snapshot.exercises){
            const key=catalogRows.find(row=>row.id===exercise.exercise_catalog_id)?.stable_key,target=decision.affected.find(row=>row.stableKey===key),sets=exercise.prescription_snapshot.sets;
            if(target?.sets!==sets)why.append(el('p',`${exercise.exercise_name_snapshot}: ${sets} → ${target?.sets??0} series`,'muted'));
          }
          plan.append(why);
          if(decision.restRecommended)plan.append(el('p','El Coach recomienda descansar. Si entrenás, se usa la sesión breve.','advice'));
          primary.append(button(decision.restRecommended?'Entrenar breve igualmente':'Comenzar entrenamiento',()=>this.run(()=>this.engine.createSession({dayIndex,useRoutine:true,adaptTuesday:true,expectedCoachEvidenceKey:decision.evidenceKey})),'primary wide'));
          if(decision.selectedVariant!=='normal')primary.append(button('Usar rutina completa igualmente',()=>this.run(()=>this.engine.createSession({dayIndex,useRoutine:true,adaptTuesday:true,overrideCoach:true,expectedCoachEvidenceKey:decision.evidenceKey})),'ghost wide'));
        }catch(error){primary.append(el('p',`No se pudo evaluar el martes: ${error.message}`,'advice'));}
      }else primary.append(button('Comenzar entrenamiento',()=>this.run(()=>this.engine.createSession({dayIndex,useRoutine:true})),'primary wide'));
    }else{
      primary.append(el('h3',today.title,'v3-day-title'));if(today.subtitle)primary.append(el('p',today.subtitle,'v3-day-subtitle'));
      if(!weekendDay)try{
        const history=(await this.engine.history()).filter(Boolean),trainedToday=history.some(item=>item.session.session_date===date&&item.session.status==='completed'&&!item.session.deleted_at);
        const plan=extraDayPlan({history,catalog:await this.engine.catalog(),date,mode,daysToMatch:daysToMatchFor(mode,date)});
        const extra=el('section','','v3-extra-day');primary.append(extra);
        if(trainedToday)extra.append(el('p','✓ Ya entrenaste hoy. Lo que falta queda para tu próximo día libre.','muted'));
        else if(!plan.available||!plan.exercises.length)extra.append(el('p',plan.reason??plan.message,'muted'));
        else{
          extra.append(el('h4','Si querés ir al gimnasio igual'),el('p',`Te armé un día extra con lo que te falta esta semana: ${plan.totalSets} series.`,'muted'));
          const list=el('ol','','v3-routine-preview');for(const item of plan.exercises){const rx=item.prescription,row=el('li');row.append(el('span',`${item.canonical_name}`),el('span',`${rx.sets}×`,'v3-preview-sets'));list.append(row);}extra.append(list);
          const changes=plan.changes.filter(row=>row.before<row.min);
          if(changes.length||plan.notes.length){const why=document.createElement('details');why.className='v3-why';why.append(el('summary','Por qué estos ejercicios'));for(const row of changes)why.append(el('p',`${row.label}: ${row.before} → ${row.after} series (rango ${row.min}–${row.max})`,'muted'));for(const note of plan.notes)why.append(el('p',note,'muted'));extra.append(why);}
          extra.append(button('Comenzar día extra',()=>this.run(()=>this.engine.createExtraDay({plan,date})),'primary wide'));
        }
      }catch(error){primary.append(el('p',`No se pudo armar el día extra: ${error.message}`,'advice'));}
    }
    // Every other way to train, one tap each.
    const others=el('section','','v3-other-options');shell.append(others);others.append(el('h3','Entrenar otra cosa','v3-section-title'));
    const rows=el('div','','v3-option-list');others.append(rows);
    const option=(title,subtitle,action)=>{const row=button('',action,'v3-option-row');row.append(el('strong',title),el('span',subtitle));rows.append(row);return row;};
    for(const day of gymDaysFor(mode,{mondaySolo,includeOptional:true}).filter(day=>day!==0&&(day!==dayIndex||completed.length)&&!(dayIndex===0&&day===6&&hasRoutine)))option(names[day].title,names[day].type==='optional'?'Sábado o domingo, opcional y tranquila':`${names[day].weekday}${names[day].subtitle?`: ${names[day].subtitle}`:''}`,()=>this.run(()=>this.engine.createSession({dayIndex:day,useRoutine:true})));
    const free=option('Musculación libre','Elegís los ejercicios sobre la marcha',()=>this.run(()=>this.engine.createFreeWorkout({date:localDateKey(this.engine.now())})));free.className+=' v3-free-workout';
    const past=document.createElement('details');past.className='v3-start-options v3-custom-session';past.append(el('summary','Cargar un entrenamiento de otro día'));
    const todayKey=localDateKey(this.engine.now()),freeDate=field(past,'Fecha',{type:'date',value:todayKey,max:todayKey}),freeName=field(past,'Nombre (opcional)',{type:'text'});
    past.append(button('Comenzar musculación libre',()=>this.run(()=>this.engine.createFreeWorkout({label:freeName.value.trim()||undefined,date:freeDate.value})),'ghost wide'));others.append(past);
    const drafts=(await this.engine.repository.listSessions({status:'draft'})).filter(item=>item.started_at&&!item.reconstructed);
    if(drafts.length){const recovery=el('section','','card v3-draft-recovery');recovery.append(el('h3','Sesiones sin terminar'));for(const session of drafts){const actions=el('div','','v3-actions');actions.append(button(`Seguir ${shortLabel(session.label)} (${session.session_date.slice(8)}/${session.session_date.slice(5,7)})`,()=>this.run(()=>this.engine.selectSession(session.id)),'ghost'),button('Descartar',()=>{if(confirmDiscard(session.label))return this.run(()=>this.engine.discardSession(session.id));},'danger-btn'));recovery.append(actions);}shell.insertBefore(recovery,primary);}
    if(this.engine.routines){
      const edit=button('Editar mis rutinas',()=>this.run(async()=>{await this.engine.routines.seedDefaults();this.editor=new RoutineEditor({service:this.engine.routines,catalog:await this.engine.catalog(),run:task=>this.run(task),onClose:()=>{this.editor=null;return this.render();},rerender:()=>this.render()});}),'ghost wide v3-routines-entry');
      shell.append(edit);
    }
  }

  // Exercises and sets of a routine day as this week will train them.
  async routinePreview(dayIndex,{offSeason,mondaySolo,block}){
    if(!this.engine.routines)return null;
    const graphs=offSeason&&(dayIndex===6||dayIndex===0)?await this.engine.routines.seedOffSeasonWeekend():offSeason?await this.engine.routines.seedOffSeason():mondaySolo&&dayIndex===1?await this.engine.routines.seedSoloMonday():await this.engine.routines.seedDefaults();
    const graph=graphs.find(item=>item.version.day_index===(offSeason&&dayIndex===0?6:dayIndex));if(!graph)return null;
    let exercises=graph.snapshot.exercises;
    if(offSeason&&block?.week>=1)exercises=blockExercises(exercises,block,{dayIndex,catalogRows:await this.engine.repository.listRecords('exercise_catalog')});
    return exercises.map(item=>({name:item.exercise_name_snapshot,sets:item.prescription_snapshot.sets||1}));
  }
  async renderCompleted(shell,id){
    const snapshot=await this.engine.snapshot(id);
    if(!snapshot||snapshot.session.status!=='completed'||snapshot.session.deleted_at){this.viewedCompletedId=null;await this.renderStart(shell);return;}
    const {session}=snapshot,exercises=snapshot.exercises.filter(item=>!item.deleted_at),metrics=sessionMetrics(snapshot),card=el('section','','card v3-completed-session');
    shell.append(button('‹ Volver a Entrenar',()=>{this.viewedCompletedId=null;return this.render();}));
    card.append(el('h3',session.label||'Entrenamiento realizado'),el('p','✓ Completado','v3-completed-label'));
    this.renderAdaptation(card,snapshot);
    card.append(el('p',`Fecha: ${session.session_date} · ${exercises.length} ejercicios · ${metrics.completedSets} series completadas`,'muted'));
    const start=formatLocalTime(session.started_at),end=formatLocalTime(session.ended_at);
    if(start||end)card.append(el('p',`Horario: ${start||'—'}–${end||'—'} · Duración ${duration(session.duration_seconds??metrics.durationSeconds)}`,'muted'));
    card.append(el('p',`Volumen: ${metrics.volume.toFixed(1)} kg`,'muted'));
    for(const exercise of exercises){
      const section=el('section','','v3-completed-exercise');card.append(section);
      if(exercise.prescription_snapshot?.replaced_exercise_name)section.append(el('p',`En lugar de: ${exercise.prescription_snapshot.replaced_exercise_name}`,'muted'));
      section.append(el('h4',exercise.exercise_name_snapshot));
      const hint=completedExerciseHint(exercise,snapshot);if(hint)section.append(el('p',hint,'muted'));
      if(!exercise.sets.length){section.append(el('p','Sin series registradas.','muted'));continue;}
      for(const set of exercise.sets.filter(item=>!item.deleted_at).sort((a,b)=>a.position-b.position)){
        const amount=set.duration_seconds!=null?`${set.duration_seconds} s`:set.reps!=null?`${set.reps} reps`:'Sin reps/duración';
        section.append(el('p',`S${set.position+1} · ${set.load_kg??'—'} kg · ${amount} · RIR ${set.rir??'—'} · ${set.is_completed?'Completada':'Sin completar'}`,'v3-completed-set'));
      }
    }
    shell.append(card);
  }

  renderAdaptation(container,snapshot){
    const adaptation=snapshot.exercises.find(item=>!item.deleted_at&&item.prescription_snapshot?.coach_adaptation)?.prescription_snapshot.coach_adaptation;
    if(!adaptation)return;
    const details=document.createElement('details');details.className='v3-coach-adaptation';
    details.append(el('summary',`Plan aplicado: ${TUESDAY_PLAN_LABELS[adaptation.selected_variant]||adaptation.selected_variant}${adaptation.override?' · elección manual':''}`));
    for(const reason of adaptation.reasons||[])details.append(el('p',reason,'muted'));
    if(adaptation.omitted?.length)details.append(el('p',`Ejercicios omitidos: ${adaptation.omitted.map(key=>BASE_EXERCISES.find(row=>row.stable_key===key)?.canonical_name??key).join(', ')}.`,'muted'));
    container.append(details);
  }

  async renderSync(shell){
    if((await this.engine.repository.getBootstrapState()).state==='pending'){
      const row=el('section','','card v3-sync-status');row.append(el('p','Recuperación inicial pendiente. Aún no se enviaron datos.','advice'));
      if(this.pullOnly){const recovery=button('Recuperar del servidor (sin enviar)',()=>this.requestPullOnly());recovery.disabled=globalThis.navigator?.onLine===false||this.syncing;row.append(recovery);}
      shell.append(row);return;
    }
    const operational=await this.engine.repository.operationalSnapshot(),counts=operational.counts;
    const state=counts.conflict?'conflicto':counts.failed?'error':this.syncing?'sincronizando':counts.pending||counts.syncing?'pendiente':'sincronizado',clean=state==='sincronizado';
    const breakdown=`${counts.pending} pendientes · ${counts.failed} fallidas · ${counts.conflict} en conflicto · ${counts.synced} sincronizadas`;
    // A healthy sync stays out of the way; only problems take space.
    if(clean)return;
    const row=el('section','','card v3-sync-status');row.append(el('p',clean?'✓ Sincronizado':`Sincronización: ${state}. ${breakdown}.`,clean?'v3-sync-indicator':'advice'));
    if(!clean){const action=button('Sincronizar ahora',()=>this.requestSync());action.disabled=!this.syncNow||globalThis.navigator?.onLine===false||this.syncing;row.append(action);
      if(this.pullOnly){const recovery=button('Recuperar del servidor (sin enviar)',()=>this.requestPullOnly());recovery.disabled=globalThis.navigator?.onLine===false||this.syncing;row.append(recovery);}}
    shell.append(row);
  }

  async exportDiagnostic(){
    if(this.destroyed)return;
    const operations=await this.engine.repository.listOperations(),conflicts=await this.engine.repository.listConflicts({status:null});
    const text=JSON.stringify(buildV3SyncDiagnostic({operations,conflicts,buildId:appBuildId()}),null,2);
    const modal=el('section','','card v3-sync-diagnostic');modal.setAttribute('role','dialog');modal.setAttribute('aria-label','Diagnóstico local de sincronización');
    modal.append(el('h3','Diagnóstico local de sincronización'),el('p','Sólo incluye estados resumidos. No ejecuta sync ni modifica datos locales.','muted'));
    const area=document.createElement('textarea');area.readOnly=true;area.value=text;area.setAttribute('aria-label','JSON de diagnóstico');area.rows=12;modal.append(area);
    const actions=el('div','','v3-actions'),copy=button('Copiar JSON',async()=>{try{await navigator.clipboard.writeText(text);this.message.textContent='Diagnóstico copiado.';}catch{area.focus();area.select();this.message.textContent='Seleccioná el texto y copialo manualmente.';}}),download=button('Descargar JSON',()=>{const url=URL.createObjectURL(new Blob([text],{type:'application/json'})),anchor=document.createElement('a');anchor.href=url;anchor.download='nico-fit-v3-sync-diagnostic.json';anchor.click();setTimeout(()=>URL.revokeObjectURL(url),0);}),close=button('Cerrar',()=>{modal.remove();this.heading?.focus();});actions.append(copy,download,close);modal.append(actions);this.root.querySelector('.v3-training-shell')?.append(modal);area.focus();area.select();
  }

  async exportSessionDiagnostic(){
    if(this.destroyed)return;
    const [sessions,trainingState]=await Promise.all([this.engine.repository.listSessions({includeDeleted:true}),this.engine.repository.getTrainingState()]);
    const text=JSON.stringify(buildV3SessionDiagnostic({sessions,trainingState,uiState:this.engine.getState(),buildId:appBuildId()}),null,2);
    const modal=el('section','','card v3-sync-diagnostic');modal.setAttribute('role','dialog');modal.setAttribute('aria-label','Diagnóstico local de sesiones');
    modal.append(el('h3','Diagnóstico local de sesiones'),el('p','Lectura local: no sincroniza, finaliza ni modifica sesiones o checkpoints.','muted'));
    const area=document.createElement('textarea');area.readOnly=true;area.value=text;area.setAttribute('aria-label','JSON de diagnóstico de sesiones');area.rows=16;modal.append(area);
    const actions=el('div','','v3-actions'),copy=button('Copiar JSON',async()=>{try{await navigator.clipboard.writeText(text);this.message.textContent='Diagnóstico de sesiones copiado.';}catch{area.focus();area.select();this.message.textContent='Seleccioná el texto y copialo manualmente.';}}),close=button('Cerrar',()=>{modal.remove();this.heading?.focus();});actions.append(copy,close);modal.append(actions);this.root.querySelector('.v3-training-shell')?.append(modal);area.focus();area.select();
  }

  showFinishDiagnostic(){
    if(this.destroyed||!this.lastFinishDiagnostic)return;
    const text=JSON.stringify(this.lastFinishDiagnostic,null,2),modal=el('section','','card v3-sync-diagnostic');modal.setAttribute('role','dialog');modal.setAttribute('aria-label','Diagnóstico del último intento de finalización');
    modal.append(el('h3','Diagnóstico de finalización'),el('p','Resultado sanitizado del último intento. No modifica ni reintenta la sesión.','muted'));
    const area=document.createElement('textarea');area.readOnly=true;area.value=text;area.setAttribute('aria-label','JSON de diagnóstico de finalización');area.rows=18;modal.append(area);
    const actions=el('div','','v3-actions'),copy=button('Copiar JSON',async()=>{try{await navigator.clipboard.writeText(text);this.message.textContent='Diagnóstico de finalización copiado.';}catch{area.focus();area.select();this.message.textContent='Seleccioná el texto y copialo manualmente.';}}),close=button('Cerrar',()=>{modal.remove();this.heading?.focus();});actions.append(copy,close);modal.append(actions);this.root.querySelector('.v3-training-shell')?.append(modal);area.focus();area.select();
  }

  async requestSync({automatic=false}={}){
    if(this.destroyed||this.syncing||!this.syncNow||globalThis.navigator?.onLine===false)return {skipped:'offline'};
    this.syncing=true;await this.render();this.message.textContent='Sincronizando…';
    try{
      const result=await this.syncNow();
      if(!this.destroyed)this.message.textContent=result.skipped==='offline'?'Offline: la cola local se conserva.':result.skipped==='rollout_blocked'?'Sync pausado por configuración remota.':result.skipped==='disabled'?'Sync V3 desactivado.':result.skipped==='initial_pull'?'Datos recuperados del servidor. No se envió la cola local.':result.conflicts?'Hay conflictos que requieren revisión.':result.unresolvedFailed?'Quedan operaciones fallidas que requieren revisión.':'Sincronización confirmada.';
      return result;
    }catch(error){if(!this.destroyed)this.message.textContent=`Error de sync: ${error.message}`;if(!automatic)throw error;return {failed:true};}
    finally{this.syncing=false;if(!this.destroyed)await this.render();}
  }

  async requestPullOnly(){
    if(this.destroyed||this.syncing||!this.pullOnly||globalThis.navigator?.onLine===false)return {skipped:'offline'};
    if(globalThis.confirm?.('Se descargarán datos de tu cuenta sin enviar la cola local. Las semillas equivalentes se confirmarán; las diferentes quedarán para revisión. ¿Continuar?')!==true)return {skipped:'cancelled'};
    this.syncing=true;await this.render();this.message.textContent='Recuperando datos del servidor sin enviar la cola…';
    let result,message;
    try{
      result=await this.pullOnly();
      message=result.skipped?'Recuperación pausada: no se cambió el servidor.':result.conflicts?'Datos descargados; algunas semillas requieren revisión. No se envió la cola.':'Datos recuperados del servidor. No se envió la cola.';
      return result;
    }catch(error){message=recoveryUserMessage(error);return {failed:true};}
    finally{this.syncing=false;if(!this.destroyed){await this.render();this.message.textContent=message;}}
  }

  async renderExercises(shell,snapshot,state){
    const exercises=snapshot.exercises,target=exercise=>Math.max(exercise.prescription_snapshot.sets||1,exercise.sets.length),done=exercise=>exercise.sets.filter(set=>!set.deleted_at&&set.is_completed).length;
    const finished=exercises.filter(exercise=>done(exercise)>=target(exercise)).length,currentId=exercises.some(ex=>ex.id===state.currentExerciseId)?state.currentExerciseId:(exercises.find(ex=>done(ex)<target(ex))??exercises[0])?.id;
    const progress=el('div','','v3-session-progress');progress.append(el('span',`${finished} de ${exercises.length} ejercicios`));
    const bar=el('span','','v3-progress-track');const fill=el('span','','v3-progress-fill');fill.setAttribute('style',`width:${exercises.length?Math.round(finished/exercises.length*100):0}%`);bar.append(fill);progress.append(bar);shell.append(progress);
    const list=el('div','','v3-exercises');shell.append(list);const catalog=await this.engine.catalog();
    for(const [index,exercise] of exercises.entries()){
      const open=exercise.id===currentId,complete=done(exercise)>=target(exercise),rx=exercise.prescription_snapshot;
      const card=el('section','',`card v3-exercise-card${open?' is-open':''}${complete?' is-done':''}`);card.dataset.exerciseId=exercise.id;card.tabIndex=-1;list.append(card);
      const heading=el('div','','v3-exercise-heading'),toggle=button('',()=>open?null:this.run(()=>this.engine.saveUIState({currentExerciseId:exercise.id}),{anchor:{exerciseId:exercise.id}}),'v3-exercise-toggle');
      toggle.setAttribute('aria-expanded',String(open));toggle.append(el('span',complete?'✓':String(index+1),'v3-exercise-index'),el('h3',exercise.exercise_name_snapshot),el('span',`${done(exercise)}/${target(exercise)}`,'v3-exercise-progress'));
      heading.append(toggle);card.append(heading);
      if(!open)continue;
      if(rx.replaced_exercise_name)card.append(el('p',`En lugar de: ${rx.replaced_exercise_name}`,'v3-replaced-from'));
      const facts=el('div','','v3-exercise-facts');
      facts.append(el('span',`${rx.sets||1} × ${rx.min??'—'}${rx.max!=null&&rx.max!==rx.min?`–${rx.max}`:''} ${rx.measurement_kind==='seconds'?'s':'reps'}`));
      if(rx.target_rir!=null)facts.append(el('span',`RIR ${rx.target_rir}`));
      const rest=rx.rest??rx.rest_seconds;if(rest)facts.append(el('span',`Descanso ${duration(rest)}`));
      card.append(facts);
      if(rx.notes&&!/^Día extra/.test(rx.notes))card.append(el('p',rx.notes,'v3-exercise-note'));
      const plyoText=plyoHint(exercise.catalog);if(plyoText)card.append(el('p',plyoText,'v3-plyo-hint'));
      const suggestion=await this.renderSets(card,exercise,state,{next:exercises.slice(index+1).find(ex=>done(ex)<target(ex))??exercises.slice(0,index).find(ex=>done(ex)<target(ex))});
      const more=document.createElement('details');more.className='v3-exercise-more';more.append(el('summary','Detalles y opciones'));card.append(more);
      more.append(suggestion);
      const muscles=muscleHighlights(exercise.catalog);
      if(muscles){const row=el('div','','v3-muscles'),map=muscleMapSvg(exercise.catalog),text=el('div','','v3-muscle-text');if(map)row.append(map);
        text.append(el('p',`Trabaja: ${muscles.primary.join(', ')}`,'v3-muscle-primary'));if(muscles.secondary.length)text.append(el('p',`También: ${muscles.secondary.join(', ')}`,'v3-muscle-secondary'));row.append(text);more.append(row);}
      const photos=exercisePhotos(exercise.catalog);
      if(photos){
        // Photos load only when opened, to save mobile data; a failed load hides itself.
        const how=document.createElement('details');how.className='v3-photos';how.append(el('summary','Ver cómo se hace'));
        const strip=el('div','','v3-photo-strip');how.append(strip);let loaded=false;
        how.addEventListener('toggle',()=>{if(!how.open||loaded)return;loaded=true;
          for(const [src,label] of [[photos.start,'Inicio'],[photos.end,'Final']]){const figure=document.createElement('figure'),img=document.createElement('img');img.src=src;img.alt=`${exercise.exercise_name_snapshot}: posición ${label.toLowerCase()}`;img.loading='lazy';img.decoding='async';img.width=480;img.height=320;img.addEventListener('error',()=>figure.remove());figure.append(img,el('figcaption',label));strip.append(figure);}
        });
        more.append(how);
      }
      if(usesBarbell(exerciseProfile(exercise.catalog))){
        const plates=document.createElement('details');plates.className='v3-plates';plates.append(el('summary','Discos por lado'));
        const lastLoad=[...exercise.sets].filter(item=>!item.deleted_at&&item.load_kg!=null).sort((a,b)=>a.position-b.position).at(-1)?.load_kg;
        const kg=el('input');kg.type='number';kg.inputMode='decimal';kg.min='0';kg.step='0.5';kg.value=lastLoad!=null?String(lastLoad):'';kg.setAttribute('aria-label',`Peso total para calcular discos de ${exercise.exercise_name_snapshot}`);
        const barSelect=document.createElement('select');barSelect.setAttribute('aria-label','Barra');for(const [value,label] of BAR_OPTIONS){const option=document.createElement('option');option.value=String(value);option.textContent=label;barSelect.append(option);}
        const out=el('p','','v3-plates-result');out.setAttribute('aria-live','polite');
        const update=()=>{out.textContent=describePlates(platesPerSide(kg.value,{bar:Number(barSelect.value||20)}));};
        kg.addEventListener('input',update);barSelect.addEventListener('change',update);update();
        const controls=el('div','','v3-plates-controls');controls.append(kg,barSelect);plates.append(controls,out);more.append(plates);
      }
      const actions=el('div','','v3-actions v3-exercise-actions');
      for(const [delta,title] of [[-1,'Subir'],[1,'Bajar']])if(index+delta>=0&&index+delta<exercises.length){
        const move=button(`${title} en la lista`,()=>this.run(()=>{const ids=exercises.map(ex=>ex.id);[ids[index],ids[index+delta]]=[ids[index+delta],ids[index]];return this.engine.reorderExercises(ids);}));move.setAttribute('aria-label',`${title} ${exercise.exercise_name_snapshot}`);actions.append(move);
      }
      actions.append(button('Repetir ejercicio',()=>this.run(()=>this.engine.repeatExercise(exercise.id))));
      const swap=button('Cambiar ejercicio',()=>{replacement.hidden=!replacement.hidden;});
      actions.append(swap,button('Quitar ejercicio',()=>this.run(()=>this.engine.deleteExercise(exercise.id)),'danger-btn'));more.append(actions);
      const replacement=el('div','','v3-replace-exercise');replacement.hidden=true;
      replacement.append(el('p',exercise.sets.length?'Las series registradas conservan el ejercicio original; el reemplazo aparece a continuación.':'Se cambia sólo en esta sesión; la rutina queda igual.','muted'));
      const recommended=el('div','','v3-recommended-exercises');replacement.append(recommended);
      const alternatives=recommendedAlternatives(exercise.catalog,catalog);
      if(alternatives.length)for(const item of alternatives){
        const option=button(item.exercise.canonical_name,()=>this.run(()=>this.engine.replaceExercise(exercise.id,item.exercise.id),{anchor:{exerciseId:exercise.id}}),'ghost v3-recommended-option');
        option.append(el('small',item.reason));recommended.append(option);
      }else recommended.append(el('p','No hay equivalencias verificadas en el catálogo.','muted'));
      const browse=el('div','','v3-browse-exercises');browse.hidden=true;
      const search=field(browse,'Buscar en el catálogo',{type:'search'}),choice=select(browse,'Ejercicio alternativo',[['','Elegí un ejercicio']]);
      const ordered=[...catalog].filter(item=>item.id!==exercise.exercise_catalog_id).sort((a,b)=>a.canonical_name.localeCompare(b.canonical_name,'es'));
      const refill=()=>{const prior=choice.value,query=search.value.trim().toLocaleLowerCase('es');choice.replaceChildren();
        for(const [id,name] of [['','Elegí un ejercicio'],...ordered.filter(item=>item.canonical_name.toLocaleLowerCase('es').includes(query)).map(item=>[item.id,item.canonical_name])]){const option=el('option',name);option.value=id;choice.append(option);}if([...choice.options].some(option=>option.value===prior))choice.value=prior;
      };search.addEventListener('input',refill);refill();
      browse.append(button('Confirmar cambio',()=>{if(!choice.value){this.message.textContent='Elegí un ejercicio alternativo.';return;}this.run(()=>this.engine.replaceExercise(exercise.id,choice.value),{anchor:{exerciseId:exercise.id}});},'ghost'));
      replacement.append(button('Buscar otro ejercicio',()=>{browse.hidden=false;search.focus();},'ghost'),browse);
      more.append(replacement);
    }
    const card=document.createElement('details');card.className='card v3-add-exercise';card.append(el('summary','+ Agregar ejercicio'));shell.append(card);
    if(catalog.length){
      const choice=select(card,'Ejercicio del catálogo',catalog.map(ex=>[ex.id,`${ex.canonical_name}${ex.metadata?.category?` (${ex.metadata.category})`:''}`]));
      const advanced=document.createElement('details');advanced.className='v3-exercise-advanced';advanced.append(el('summary','Series, rango y descanso (opcional)'));
      const sets=field(advanced,'Series objetivo',{value:3,min:1,max:100}),minimum=field(advanced,'Mínimo (reps o segundos)',{min:1}),maximum=field(advanced,'Máximo (reps o segundos)',{min:1}),rest=field(advanced,'Descanso (s)',{min:0,max:3600}),step=field(advanced,'Incremento de carga (kg)',{value:0,min:0,max:100,step:'.5'});
      card.append(advanced,button('Agregar',()=>this.run(()=>this.engine.addExercise(choice.value,{sets:sets.value,min:minimum.value,max:maximum.value,rest:rest.value,step:step.value})),'primary wide'));
    }
    const custom=document.createElement('details');custom.className='v3-custom-exercise';custom.append(el('summary','Crear un ejercicio nuevo'));
    const name=field(custom,'Nombre de ejercicio personalizado',{type:'text'}),mode=select(custom,'Unidad', [['reps','Repeticiones'],['seconds','Segundos'],['mixed','Elegir reps o segundos por serie']]);
    const muscleOptions=CUSTOM_MUSCLES.map(key=>[key,MUSCLE_NAMES[key]]),primary=select(custom,'Músculo principal',[['','Sin indicar'],...muscleOptions]),secondary=select(custom,'Músculo secundario (opcional)',[['','Ninguno'],...muscleOptions]);
    custom.append(button('Crear y agregar',()=>this.run(async()=>{const created=await this.engine.createCustomExercise({name:name.value,measurementKind:mode.value,primaryMuscle:primary.value||null,secondaryMuscle:secondary.value||null});await this.engine.addExercise(created.id);}),'ghost wide'));card.append(custom);
    shell.append(button('Terminar entrenamiento',()=>this.run(()=>this.engine.saveUIState({view:'summary'})),'ghost wide v3-finish-bottom'));
  }
  async #pastContext(sessionId){
    if(this.pastContext?.sessionId===sessionId)return this.pastContext;
    const history=(await this.engine.history()).filter(item=>item.session.id!==sessionId),{best}=personalRecords(history),last=new Map();
    const ordered=history.filter(item=>item.session.status==='completed'&&!item.session.deleted_at).sort((a,b)=>String(a.session.started_at).localeCompare(String(b.session.started_at)));
    for(const item of ordered)for(const exercise of item.exercises.filter(ex=>!ex.deleted_at)){const sets=exercise.sets.filter(set=>!set.deleted_at&&set.is_completed&&set.load_kg!=null);if(sets.length)last.set(exercise.exercise_catalog_id,sets);}
    this.pastContext={sessionId,best,last};return this.pastContext;
  }

  async renderSets(card,exercise,state,{next=null}={}){
    const past=await this.#pastContext(exercise.session_id).catch(()=>null),previousSets=past?.last.get(exercise.exercise_catalog_id)??[],best=past?.best.get(exercise.exercise_catalog_id)??null;
    const rx=exercise.prescription_snapshot,extra=state.extraSets?.[exercise.id]||0,count=Math.max((rx.sets||1)+extra,0,...exercise.sets.map(set=>set.position+1));
    const suggestion=document.createElement('details');suggestion.className='v3-progression-note';suggestion.append(el('summary','Sugerencia de carga'));
    const progression=await this.engine.progression(exercise.id,{readinessScore:this.readinessScore});
    suggestion.append(el('p',progression.text,'muted'));
    const target=startingLoad({progression,coach:this.coachAdjustments?.get(exercise.id),lastLoad:previousSets.find(item=>item.position===0)?.load_kg??previousSets.at(-1)?.load_kg});
    if(target.kind==='progress')card.append(el('p',`Hoy toca subir a ${String(target.load).replace('.',',')} kg`,'v3-progress-cue'));
    else if(target.kind==='coach')card.append(el('p',`Coach: empezá con ${String(target.load).replace('.',',')} kg`,'v3-progress-cue coach'));
    const seconds=rx.measurement_kind==='seconds';
    const head=el('div','','v3-set-head');head.setAttribute('aria-hidden','true');for(const label of ['Serie','kg',seconds?'seg':'reps','RIR',''])head.append(el('span',label));card.append(head);
    const rows=el('div','','v3-inline-sets');card.append(rows);
    const completedCount=exercise.sets.filter(item=>!item.deleted_at&&item.is_completed).length;
    for(let position=0;position<count;position++){
      const set=exercise.sets.find(item=>item.position===position),key=`${exercise.id}:${set?.id||`slot:${position}`}`;
      const draft=state.drafts?.[key]||(!set&&position===0?state.drafts?.[`${exercise.id}:new`]:null)||set||{};
      const row=el('div','',`v3-inline-set${set?.is_completed?' is-complete':''}`);row.dataset.position=String(position);rows.append(row);row.append(el('strong',String(position+1),'v3-set-number'));
      const input=(label,value,{max=1000,step='1',placeholder=''}={})=>{
        const wrapper=el('label','','v3-inline-field'),caption=el('span',label,'v3-visually-hidden');const node=el('input');node.type='number';node.inputMode='decimal';node.min='0';node.max=String(max);node.step=step;node.value=value??'';node.placeholder=placeholder;
        node.setAttribute('aria-label',`Serie ${position+1}: ${label}`);wrapper.append(caption,node);row.append(wrapper);return node;
      };
      const lastSet=previousSets.find(item=>item.position===position)??previousSets.at(-1);
      // Quick logging: suggested values come from the previous set of today,
      // else the same set last session; ✓ on an empty field uses them.
      const prior=exercise.sets.filter(item=>!item.deleted_at&&item.is_completed&&item.position<position).sort((a,b)=>b.position-a.position)[0]??null;
      const fixed=rx.min!=null&&rx.min===rx.max?rx.min:null,hint=(field,fallback=null)=>prior?.[field]??lastSet?.[field]??fallback;
      // The first set of today starts from the progression/Coach target; later
      // sets follow what you actually did in the previous set.
      const firstLoad=prior?null:target.load,progressing=!prior&&target.kind==='progress';
      const hints={load_kg:prior?.load_kg??firstLoad??lastSet?.load_kg??null,reps:progressing?(rx.min??fixed):hint('reps',fixed),duration_seconds:hint('duration_seconds',fixed),rir:rx.target_rir??null};
      const range=rx.min&&rx.max?`${rx.min}–${rx.max}`:'',shown=value=>value==null?'':String(value);
      const load=input('kg',draft.load_kg,{step:'.001',placeholder:shown(hints.load_kg)}),reps=!seconds?input('reps',draft.reps,{max:500,placeholder:shown(hints.reps)||shown(rx.min)||range}):null;
      const secondsInput=seconds?input('seg',draft.duration_seconds,{max:86400,placeholder:shown(hints.duration_seconds)||shown(rx.min)||range}):null;
      const rir=input('RIR',draft.rir,{max:5,step:'.1',placeholder:shown(hints.rir)});
      const valueOr=(node,field,useHints)=>node?(node.value!==''||!useHints?node.value:shown(hints[field])):null;
      const read=(isCompleted,useHints=false)=>({load_kg:valueOr(load,'load_kg',useHints),reps:valueOr(reps,'reps',useHints),duration_seconds:valueOr(secondsInput,'duration_seconds',useHints),rir:valueOr(rir,'rir',useHints),is_completed:isCompleted});
      for(const node of [load,reps,secondsInput,rir].filter(Boolean))node.addEventListener('input',()=>this.engine.saveDraft(key,read(!!set?.is_completed)).catch(error=>{if(!this.destroyed)this.message.textContent=error.message;}));
      const anchor={exerciseId:exercise.id,position,kind:'set'};
      // Completing the last set opens the next exercise that still has work.
      const finishesExercise=!set?.is_completed&&completedCount+1>=count;
      const complete=button(set?.is_completed?'✓':'○',async()=>{
        await this.run(async()=>{await this.engine.saveSet(exercise.id,read(!set?.is_completed,!set?.is_completed),{setId:set?.id,position,startRest:!set?.is_completed,draftKey:key});if(finishesExercise&&next)await this.engine.saveUIState({currentExerciseId:next.id});},{anchor:finishesExercise&&next?{exerciseId:next.id}:anchor,focusHeading:false});
        if(finishesExercise&&next&&!this.destroyed)this.anchorNode({exerciseId:next.id})?.scrollIntoView?.({block:'start',behavior:'smooth'});
      },'v3-set-complete');
      complete.setAttribute('aria-pressed',String(!!set?.is_completed));complete.setAttribute('aria-label',`${set?.is_completed?'Desmarcar':'Completar'} serie ${position+1} de ${exercise.exercise_name_snapshot}`);row.append(complete);
      const record=set?.is_completed?liveSetRecord(set,best):null;
      if(record){row.classList.add('v3-set-record');const badge=el('span','Récord','v3-pr-badge');badge.title=record.label;badge.setAttribute('aria-label',record.label);row.append(badge);}
      const menu=document.createElement('details');menu.className='v3-set-menu';const summary=el('summary','⋯');summary.setAttribute('aria-label',`Más acciones para serie ${position+1}`);menu.append(summary);
      const actions=el('div','','v3-actions');actions.append(button(set?'Guardar cambios':'Guardar sin completar',()=>this.run(()=>this.engine.saveSet(exercise.id,read(!!set?.is_completed),{setId:set?.id,position,draftKey:key}),{anchor})));
      if(set)actions.append(button('Borrar serie',()=>this.run(()=>this.engine.deleteSet(exercise.id,set.id),{anchor}),'danger-btn'));
      else actions.append(button('Descartar cambios',()=>this.run(()=>this.engine.discardDraft(key),{anchor})));
      menu.append(actions);row.append(menu);
    }
    card.append(button('+ Agregar serie',()=>this.run(()=>{
      if(count>=100)throw new Error('Máximo de 100 series por ejercicio.');
      return this.engine.saveUIState({extraSets:{...state.extraSets,[exercise.id]:(state.extraSets?.[exercise.id]||0)+1}});
    },{anchor:{exerciseId:exercise.id,kind:'add-set'}}),'ghost v3-add-set'));
    return suggestion;
  }

  async renderSummary(shell,snapshot,state){
    const metrics=sessionMetrics(snapshot),card=el('section','','card v3-finish-card');shell.append(card);card.append(el('h3','Terminar entrenamiento'));
    if(this.engine.hasPendingDrafts())card.append(el('p','Hay series con datos sin guardar. Volvé a la lista para completarlas o descartarlas.','advice'));
    const stats=el('div','','v3-finish-stats');
    for(const [value,label] of [[duration(metrics.durationSeconds),'Duración'],[String(metrics.completedSets),'Series'],[Math.round(metrics.volume).toLocaleString('es-AR'),'Kilos movidos']]){const item=el('div');item.append(el('strong',value),el('span',label));stats.append(item);}
    card.append(stats);
    const prs=await this.engine.prs(),lines=Object.entries(metrics.perExercise).filter(([,metric])=>metric.maxLoad);
    if(lines.length){const detail=document.createElement('details');detail.className='v3-why';detail.append(el('summary','Ver detalle por ejercicio'));for(const [id,metric] of lines)detail.append(el('p',`${metric.name}: máximo ${metric.maxLoad} kg, 1RM estimado ${metric.estimated1RM?.toFixed(1)??'—'} kg (mejor histórico ${prs[id]?.toFixed(1)??'—'} kg)`,'muted'));card.append(detail);}
    card.append(el('p','¿Qué tan duro fue? (RPE 1–10)','v3-rpe-question'));
    const rpe=field(card,'RPE global (1–10)',{value:state.summaryDraft?.rpe,min:1,max:10,step:'.1'});rpe.closest?.('label')?.classList.add('v3-visually-hidden-label');
    const scale=el('div','','v3-rpe-scale');scale.setAttribute('role','group');scale.setAttribute('aria-label','Elegí el RPE');
    const paint=()=>{for(const chip of scale.children)chip.setAttribute('aria-pressed',String(chip.dataset.value===String(rpe.value)));};
    for(let value=1;value<=10;value++){const chip=button(String(value),()=>{rpe.value=String(value);paint();this.engine.saveSummaryDraft({rpe:rpe.value,notes:notes.value}).catch(()=>{});},'v3-rpe-chip');chip.dataset.value=String(value);scale.append(chip);}
    card.append(scale);
    const notesBox=document.createElement('details');notesBox.className='v3-why';notesBox.append(el('summary','Agregar una nota'));const notes=field(notesBox,'Notas',{value:state.summaryDraft?.notes,type:'textarea'});card.append(notesBox);paint();
    card.addEventListener('input',()=>{paint();this.engine.saveSummaryDraft({rpe:rpe.value,notes:notes.value}).catch(error=>{if(!this.destroyed)this.message.textContent=error.message;});});
    card.append(button('Guardar entrenamiento',()=>this.run(async()=>{
      this.lastCompleted=await this.engine.finishSession({rpe:rpe.value,notes:notes.value},{onDiagnostic:value=>{this.lastFinishDiagnostic=value;if(this.finishDiagnosticButton)this.finishDiagnosticButton.disabled=false;}});
      document.dispatchEvent(new CustomEvent('nico-fit:pwa-safety-changed'));
    }),'primary wide'),button('Seguir entrenando',()=>this.run(()=>this.engine.saveUIState({view:'exercises'})),'ghost wide'),button('Descartar entrenamiento',()=>{if(confirmDiscard(snapshot.session.label))return this.run(async()=>{await this.engine.discardSession(snapshot.session.id);document.dispatchEvent(new CustomEvent('nico-fit:pwa-safety-changed'));});},'danger-btn wide'));
  }
  setConflict(snapshot){
    const records=[snapshot.session,...snapshot.exercises.flatMap(ex=>[ex,ex.catalog,...ex.sets])].filter(Boolean);
    const blocked=records.some(record=>record.sync_status==='conflict')||snapshot.conflicts.length;
    this.conflict.textContent=blocked?'Hay conflictos de sincronización. Podés continuar localmente; los cambios afectados quedan bloqueados para revisión.':'';
  }

  async refreshStatus(){
    if(this.destroyed||this.busy)return;const snapshot=await this.engine.snapshot();if(this.destroyed)return;
    if(this.coachEnabled&&this.coachDate!==localDateKey())await this.refreshCoach(snapshot);
    if(!snapshot||this.destroyed)return;
    if(this.clock)this.clock.textContent=duration(sessionMetrics(snapshot).durationSeconds);
    const remaining=this.engine.restRemaining();if(this.restTime){if(remaining)this.restTime.textContent=`Descanso ${duration(remaining)}`;else{this.restTime.parentElement?.remove();this.restTime=null;}}
    this.setConflict(snapshot);
  }

  async refreshCoach(snapshot){
    try{const {V3CoachService}=await import('./coach-service.js');
      const result=await new V3CoachService({engine:this.engine}).today(snapshot);if(this.destroyed)return;
      this.coachAdjustments=new Map((result.recommendation?.exerciseAdjustments??[]).map(item=>[item.exerciseId,item]));this.coachDate=result.signals.date;
    }catch{if(this.destroyed)return;this.coachAdjustments=null;this.coachDate=localDateKey();}
  }
}
