import {plan,localDateKey,daysUntilSaturday} from './plan.js';
import {loadLocalData,saveLocalData,clearLocalData,nowIso,emptyData,workoutKey} from './store.js';
import {SyncService} from './sync.js';
import {lineChart} from './charts.js';
import {ActiveSessionStore,commitPendingSession,elapsedSeconds,remainingRestSeconds} from './active-session.js';
import {exerciseId,sameExercise} from './exercise-identity.js';
import {sessionVolume} from './metrics.js';
import {V2HistoryReader} from './v2-history-reader.js';
import {progressionSuggestion} from './progression.js';
import {appendTextElement,clearNode} from './safe-dom.js';
import {hasWorkoutInput,validateFootball,validateMatch,validateReadiness,validateSessionSummary,validateWorkout} from './validation.js';
import {mayStartNewWork} from './pwa-update-gate.js';
import {restorePwaFormDrafts,clearPwaFormDrafts} from './pwa-form-drafts.js';
import {rolloutReady} from './v3/rollout-boot.js';
import {rolloutControl} from './v3/rollout-boot.js';
import {reconnectV3Auth} from './v3/auth-reconnect.js';
import {rolloutSnapshot} from './v3/rollout-state.js';
import {V3LocalRepository} from './v3/repository.js';
import {V3SignalsUI} from './v3/signals-ui.js';
import {V3TodayService} from './v3/today-service.js';
import {syncV3Repository} from './v3/sync-runtime.js';
import {UnifiedProgress} from './v3/unified-progress.js';
import {PROGRESS_AREAS,READINESS_METRICS,footballSummary,readinessSummary,recentTimeline,strengthSummary} from './v3/progress-presentation.js';
import {cachedPublicConfig} from './v3/public-config.js';
import {assertAuthorizedV3Url} from './v3/authorized-projects.js';
import {productSyncStatus} from './v3/product-sync-status.js';
import {bootstrapV3Repository,BOOTSTRAP_PENDING_MESSAGE} from './v3/bootstrap.js';
import {recoveryUserMessage} from './v3/recovery.js';
import {cachedV3Identity} from './v3/offline-auth.js';
import {weeklyMuscleVolume,personalRecords,mesocycleStatus,MESOCYCLE} from './v3/hypertrophy.js';
import {buildExport,setsCsv,downloadFile} from './v3/export.js';
import {setWeekMode,setMondayWithTeam,setOffSeasonBlockStart,WEEK_MODES} from './v3/week-mode.js';
import {OFF_SEASON_WEEK,SOLO_MONDAY_DAY} from './v3/offseason-program.js';
import {dayNames,shortLabel} from './v3/day-names.js';

await rolloutReady;

let storageOwner='guest',data=loadLocalData(storageOwner),lastRenderedDate=localDateKey();
let sessionTick=null,restTick=null,restoreExercisePosition=true;
let v3Repository=null,v3Signals=null,v3Today=null,v3Context=null,v3Generation=0;
let v3Activation=null,v3BootstrapPending=false,v3RecoveryNotice='',v3RecoveryRetrying=false;
let progressSnapshot=null,progressGeneration=0,progressArea='strength',readinessMetric='score',v3Operational=null,currentProductSync={kind:'local',text:'Solo local'};
const v2HistoryReader=new V2HistoryReader({getData:()=>data});
const $=id=>document.getElementById(id);
const activeSession=new ActiveSessionStore({owner:storageOwner});
const sync=new SyncService({getData:()=>data,setData:next=>{captureActiveDrafts();data=next;persistAndRender(false);},onState:setSyncBadge});
sync.onAuth=user=>switchStorageOwner(user);

function planFor(dayIndex){if(v3Context?.weekMode==='off_season')return OFF_SEASON_WEEK[dayIndex];if(dayIndex===1&&v3Context?.mondayWithTeam===false)return SOLO_MONDAY_DAY;return plan[dayIndex];}
function currentContext(now=new Date()){const dayIndex=now.getDay();return {now,dayIndex,dateKey:localDateKey(now),plan:planFor(dayIndex)};}
function workoutContext(){const state=activeSession.state;if(!state)return currentContext();return {now:new Date(),dayIndex:state.dayIndex,dateKey:state.sessionDate,plan:plan[state.dayIndex],active:state};}
function persist(){saveLocalData(data,storageOwner);}
function persistAndRender(capture=true){if(capture)captureActiveDrafts();persist();renderAll(false);}
function activateV3Product(user){
  const owner=user?.id??null;
  if(v3Repository?.userId===owner)return v3BootstrapPending?retryV3Bootstrap():Promise.resolve();
  if(v3Activation?.userId===owner)return v3Activation.promise;
  const token=++v3Generation;v3Repository?.close();v3Repository=null;v3Signals=null;v3Today=null;v3Context=null;v3Operational=null;progressSnapshot=null;v3BootstrapPending=!!owner;v3RecoveryNotice='';
  const promise=(async()=>{
    if(!owner){renderAll(false);return;}
    const repository=await V3LocalRepository.open({userId:owner});if(token!==v3Generation){repository.close();return;}
    let bootstrap;
    try{bootstrap=await bootstrapV3Repository(repository);}catch(error){console.warn('No se pudo completar la primera recuperación V3.',error?.code??error);v3RecoveryNotice=recoveryUserMessage(error);bootstrap={status:'pending'};}
    if(bootstrap.status==='pending'&&!v3RecoveryNotice)v3RecoveryNotice=pendingReasonMessage(bootstrap.reason);
    if(token!==v3Generation){repository.close();return;}
    v3BootstrapPending=bootstrap.status==='pending';v3Repository=repository;v3Signals=new V3SignalsUI({repository,syncNow:syncV3Repository});v3Today=new V3TodayService({repository});await refreshV3Product();
  })();
  v3Activation={userId:owner,promise};
  promise.finally(()=>{if(v3Activation?.promise===promise)v3Activation=null;}).catch(()=>{});
  return promise;
}
function refreshProductSyncStatus(){
  if(v3BootstrapPending){currentProductSync={kind:'local',text:'Recuperación pendiente'};setSyncBadge(currentProductSync.kind,currentProductSync.text);return currentProductSync;}
  let runtimeAuthorized=false;try{runtimeAuthorized=!!assertAuthorizedV3Url(cachedPublicConfig()?.url);}catch{}
  const rollout=rolloutSnapshot(),lastError=v3Operational?.lastError,lastSuccess=v3Operational?.lastSuccess,currentError=lastError&&(!lastSuccess||(lastError.sequence??0)>(lastSuccess.sequence??0))?lastError:null,status=productSyncStatus({authenticated:!!sync.user,online:navigator.onLine!==false,runtimeAuthorized,syncEnabled:!!rollout?.flags.v3_sync_enabled,queue:v3Operational?.queue.operations??0,conflicts:v3Operational?.counts.conflict??0,failed:v3Operational?.counts.failed??0,lastError:currentError});if(rollout?.remoteError==='SCHEMA_NOT_EXPOSED'&&sync.user){currentProductSync={kind:'pending',text:'Supabase: esquema no expuesto'};setSyncBadge('pending',currentProductSync.text);return currentProductSync;}
  currentProductSync=status;setSyncBadge(status.kind,status.text);return status;
}
async function refreshV3Product(){if(!v3Today)return;[v3Context,v3Operational]=await Promise.all([v3Today.summary(),v3Repository.operationalSnapshot()]);refreshProductSyncStatus();renderAll(false);}
function switchStorageOwner(user){
  if(v3Repository?.userId!==user?.id)v3BootstrapPending=!!user;
  if(storageOwner!==(user?.id||'guest'))clearPwaFormDrafts(['sleep','energy','freshness','pain','painArea','footballDuration','footballRpe','footballMinutes','matchEnergy','legs','performance','matchNotes']);
  captureActiveDrafts();storageOwner=user?.id||'guest';data=loadLocalData(storageOwner);activeSession.setOwner(storageOwner);restoreExercisePosition=true;persistAndRender(false);
  currentProductSync=user?{kind:'local',text:'Comprobando sincronización…'}:{kind:'local',text:'Solo local'};setSyncBadge(currentProductSync.kind,currentProductSync.text);
  document.dispatchEvent(new CustomEvent('nico-fit:auth',{detail:{userId:user?.id||null}}));
  activateV3Product(user).catch(error=>{console.warn(error);if(user){currentProductSync={kind:'local',text:'Recuperación pendiente'};setSyncBadge(currentProductSync.kind,currentProductSync.text);}setAuthMessage('No se pudo abrir el almacenamiento de entrenamiento.',true);});
}
document.addEventListener('nico-fit:auth-request',()=>document.dispatchEvent(new CustomEvent('nico-fit:auth',{detail:{userId:sync.user?.id||null}})));
document.addEventListener('nico-fit:pwa-safety-request',event=>{event.detail.critical ||= sync.busy;event.detail.userId=storageOwner;});
const allowNewWork=()=>{if(mayStartNewWork())return true;alert(rolloutSnapshot()?.updateRequired?'Actualización requerida. Tus datos locales quedan conservados; actualizá la app antes de continuar.':'Esta pestaña tiene una actualización pendiente. Terminá la sesión abierta o recargá cuando sea seguro.');return false;};
function setSyncBadge(state,text){$('syncBadge').className=`sync-badge ${state}`;$('syncBadge').textContent=text;}
function readinessScore(r){if(!r)return null;const freshness=r.freshness??(6-(+r.fatigue||3));return Math.round(((+r.sleep + +r.energy + freshness)/15)*100-Math.max(0,(+r.pain||0)-2)*3);}
function readinessLevel(score){if(score==null)return ['neutral','Sin registrar'];if(score>=78)return ['good',`${score}% · Bueno`];if(score>=60)return ['mid',`${score}% · Intermedio`];return ['low',`${score}% · Bajo`];}
function latestReadiness(date=currentContext().dateKey){if(v3Context?.date===date)return v3Context.readiness;return storageOwner==='guest'?data.readiness.find(x=>x.date===date):null;}
function currentReadinessState(){
  if(!$('sleep'))return ['neutral','Sin registrar',''];
  const saved=latestReadiness(),freshness=saved?.freshness??(saved?6-(+saved.fatigue||3):null),matches=!!saved&&+saved.sleep===+$('sleep').value&&+saved.energy===+$('energy').value&&+freshness===+$('freshness').value&&+saved.pain===+$('pain').value&&String(saved.pain_area??saved.painArea??'')===$('painArea').value;
  return !saved?['neutral','Sin registrar','Tocá un número en cada fila y guardá: el Coach ajusta la sesión con esto.']:matches?['good','✓ Guardado','']:['mid','Sin guardar','Guardá los cambios para que el Coach los use.'];
}
function renderReadinessState(){const [kind,label,message]=currentReadinessState();$('readinessMini').className=`score-pill ${kind}`;$('readinessMini').textContent=label;$('readinessAdvice').textContent=kind==='good'?'':message;paintCheckinChips();const date=currentContext().dateKey;if(checkinOpenedFor!==date&&v3Context?.date===date){checkinOpenedFor=date;$('checkinCard').open=!latestReadiness(date);}}
function latestPreviousWorkout(exercise,date){return [...data.workouts].filter(x=>sameExercise(x.exerciseId||x.exercise,exercise)&&x.date<date).sort((a,b)=>b.date.localeCompare(a.date))[0]||null;}
function daysText(n){return n===0?'Partido hoy':n===1?'Partido mañana':`Faltan ${n} días para el partido`;}
function guidance(ctx=currentContext()){
  if(v3Context?.date===ctx.dateKey&&v3Context.recommendation?.recommendation){const value=v3Context.recommendation.recommendation;return `${value.title}. ${value.summary}`;}
  const r=latestReadiness(ctx.dateKey),score=readinessScore(r),toSat=daysUntilSaturday(ctx.now);
  if(r?.pain>=5)return 'Hay dolor relevante: evitá forzar la zona molesta. Si persiste o empeora, conviene evaluarlo con un profesional.';
  if(toSat===1)return 'Prepartido: mantené todo rápido y liviano. Terminá sintiéndote mejor que al empezar.';
  if(score!=null&&score<60)return 'Readiness bajo: reducí 20–30% el volumen, conservá técnica y evitá llegar al fallo.';
  if(score!=null&&score<78)return 'Estado intermedio: mantené 2–3 RIR en piernas y priorizá calidad sobre volumen.';
  return ctx.plan.type==='Gimnasio'?'Buen estado: podés seguir el plan normal dejando 1–3 RIR.':'Priorizá la sesión del día y registrá la carga para ajustar el resto de la semana.';
}

const escText=value=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const DATE_FORMAT=new Intl.DateTimeFormat('es-AR',{weekday:'long',day:'numeric',month:'long'});
const capitalize=text=>text?text[0].toUpperCase()+text.slice(1):'';
function weekMode(){return v3Context?.weekMode??'match';}
function todayNames(){const mode=weekMode();return dayNames(mode,{mondaySolo:mode!=='off_season'&&v3Context?.mondayWithTeam===false});}
function seasonLine(sat){
  const mode=weekMode(),block=v3Context?.block;
  if(mode==='off_season'){
    if(block?.week>=1&&block.phase!=='finished')return `Semana ${block.week} de ${block.total}: ${block.label.toLowerCase()}`;
    if(block?.phase==='finished')return 'Bloque de hipertrofia terminado';
    if(block)return `El bloque empieza el lunes ${block.start.slice(8,10)}/${block.start.slice(5,7)}`;
    return 'Fuera de temporada';
  }
  if(mode==='no_match')return 'Semana sin partido';
  return sat===0?'Hoy hay partido':sat===1?'Mañana hay partido':`Faltan ${sat} días para el partido`;
}
function renderTopbar(ctx,sat){$('topDate').textContent=capitalize(DATE_FORMAT.format(ctx.now));$('topHeadline').textContent=weekMode()==='off_season'?'Fuera de temporada':sat===0&&weekMode()==='match'?'Día de partido':'Nico Fit';}
function renderDashboard(){
  const ctx=currentContext(),sat=daysUntilSaturday(ctx.now),active=v3Context?.activeSession,names=todayNames(),today=names[ctx.dayIndex];
  const hasRoutine=v3Context?.date===ctx.dateKey?!!v3Context.hasRoutine:ctx.plan.type==='Gimnasio',extra=!hasRoutine&&v3Context?.date===ctx.dateKey?v3Context.extraDay:null;
  const action=active?['Continuar entrenamiento','today']:hasRoutine?['Empezar entrenamiento','today']:extra?.exercises?.length?['Ver día extra sugerido','open']:['Abrir Entrenar','open'];
  const signedIn=storageOwner!=='guest',coach=v3Context?.date===ctx.dateKey?v3Context.recommendation?.recommendation:null,weekly=signedIn?v3Context?.recommendation?.signals?.weekly:null;
  const fresh=v3Context?.date===ctx.dateKey,optional=fresh&&v3Context.optionalSession,done=fresh&&v3Context.completedToday,restAfterWeekend=fresh&&v3Context.doneSaturday;
  if(!active&&done)action.splice(0,2,'Ver entrenamiento de hoy','open');else if(!active&&optional)action.splice(0,2,'Hacer la sesión suave','today');
  const title=active?shortLabel(active.session.label):restAfterWeekend?'Descanso':today.title,sub=active?'Tenés un entrenamiento sin terminar.':done?'✓ Hecho hoy. Buen trabajo.':restAfterWeekend?'Ya hiciste la sesión suave el sábado. Recuperá para el lunes.':today.subtitle;
  const syncNotice=signedIn&&currentProductSync.kind!=='synced'&&currentProductSync.kind!=='local'?`<button class="sync-alert" id="openSupportBtn"><span>${escText(currentProductSync.text)}</span><strong>Revisar</strong></button>${rolloutSnapshot()?.remoteError==='SCHEMA_NOT_EXPOSED'&&!v3BootstrapPending?`<p class="advice">${SCHEMA_NOT_EXPOSED_MESSAGE}</p>`:''}`:'';
  renderTopbar(ctx,sat);
  if(v3BootstrapPending){
    $('dashboardCard').innerHTML=`<section class="today-hero today-recovery"><h2>Recuperando tus datos</h2><p class="advice">${escText(v3RecoveryNotice||BOOTSTRAP_PENDING_MESSAGE)}</p>${signedIn&&v3Repository?`<button class="primary wide" id="retryRecoveryBtn"${v3RecoveryRetrying||navigator.onLine===false?' disabled':''}>${v3RecoveryRetrying?'Recuperando…':'Reintentar ahora'}</button>`:''}</section>${syncNotice}`;
  }else{
    const light=weekly&&weekMode()!=='off_season'?`<p class="week-light ${escText(weekly.level)}">${escText(weekly.title)}</p>`:'';
    const coachBlock=coach?`<div class="today-coach"><p><strong>Coach:</strong> ${escText(coach.title)}.</p>${(coach.reasons||[]).length?`<details class="coach-why"><summary>Por qué</summary><ul>${coach.reasons.slice(0,6).map(reason=>`<li>${escText(capitalize(reason.replace(/^Regla general: /,'')))}</li>`).join('')}</ul></details>`:''}</div>`:'';
    const buttons=restAfterWeekend&&!active?'':signedIn?`<button class="${active||hasRoutine&&!done?'primary':'ghost'} wide" id="goWorkoutBtn">${action[0]}</button>`:`<button class="primary wide" id="loginPromptBtn">Iniciar sesión</button>`;
    $('dashboardCard').innerHTML=`<section class="today-hero" aria-label="Hoy"><p class="today-kicker">${escText(seasonLine(sat))}</p><h2 class="today-title">${escText(title)}</h2>${sub?`<p class="today-sub">${escText(sub)}</p>`:''}${light}${buttons}${coachBlock}</section>${syncNotice}`;
  }
  $('retryRecoveryBtn')?.addEventListener('click',()=>{retryV3Bootstrap().catch(()=>{});});
  $('goWorkoutBtn')?.addEventListener('click',()=>document.dispatchEvent(new CustomEvent('nico-fit:open-training',{detail:{mode:action[1]}})));
  $('loginPromptBtn')?.addEventListener('click',()=>$('profileBtn').click());
  $('openSupportBtn')?.addEventListener('click',()=>{switchView('settingsView');setTimeout(()=>$('v3SupportSection')?.scrollIntoView({block:'start',behavior:'smooth'}),0);});
}
// Check-in by tapping a number: the range inputs stay as the source of truth.
const CHIP_SCALES=[['sleep',[1,2,3,4,5],'Mal','Muy bien'],['energy',[1,2,3,4,5],'Baja','Alta'],['freshness',[1,2,3,4,5],'Cargadas','Frescas'],['pain',[0,2,4,6,8,10],'Nada','Mucho']];
function buildCheckinChips(){
  for(const [id,values,low,high] of CHIP_SCALES){
    const input=$(id),label=input.closest('label');input.classList.add('chip-source');input.tabIndex=-1;input.setAttribute('aria-hidden','true');
    const group=document.createElement('div');group.className=`chip-scale${values.length>5?' wide-scale':''}`;group.setAttribute('role','radiogroup');group.setAttribute('aria-label',label.firstChild.textContent.trim());group.dataset.source=id;
    for(const value of values){const chip=document.createElement('button');chip.type='button';chip.setAttribute('role','radio');chip.dataset.value=String(value);chip.textContent=String(value);chip.addEventListener('click',event=>{event.preventDefault();input.value=String(value);input.dispatchEvent(new Event('input',{bubbles:true}));paintCheckinChips();});group.append(chip);}
    const hint=document.createElement('span');hint.className='chip-hint';hint.setAttribute('aria-hidden','true');appendTextElement(hint,'span',low);appendTextElement(hint,'span',high);
    label.append(group,hint);
  }
}
function paintCheckinChips(){for(const group of document.querySelectorAll('.chip-scale[data-source]')){const value=Number($(group.dataset.source).value);for(const chip of group.children)chip.setAttribute('aria-checked',String(Number(chip.dataset.value)===value));}}
let checkinOpenedFor=null;
const WEEK_DOW=['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'];
function renderWeekMode(){
  const card=$('weekModeCard'),mode=v3Context?.weekMode,week=v3Context?.week;
  card.classList.toggle('hidden',storageOwner==='guest'||!mode);if(!mode)return;
  for(const button of card.querySelectorAll('[data-week-mode]')){const active=button.dataset.weekMode===mode;button.classList.toggle('active',active);button.setAttribute('aria-checked',String(active));}
  $('mondayTeamRow').classList.toggle('hidden',mode==='off_season');
  const block=v3Context?.block;$('offSeasonBlockRow').classList.toggle('hidden',mode!=='off_season'||!block);
  if(block){$('offSeasonBlockWeek').textContent=block.week<1?`El bloque empieza el lunes ${block.start.slice(8,10)}/${block.start.slice(5,7)}`:block.phase==='finished'?'Bloque de hipertrofia terminado':`Semana ${block.week} de ${block.total}: ${block.label.toLowerCase()}`;$('offSeasonBlockDetail').textContent=block.detail;}
  for(const button of card.querySelectorAll('[data-monday-team]')){const active=(button.dataset.mondayTeam==='yes')===(v3Context?.mondayWithTeam!==false);button.classList.toggle('active',active);button.setAttribute('aria-checked',String(active));}
  const box=clearNode($('weekRecommendations'));if(!week)return;
  const section=(title,lines)=>{if(!lines.length)return;const block=box.ownerDocument.createElement('div');block.className='week-rec-block';appendTextElement(block,'h3',title,'subhead');for(const line of lines)appendTextElement(block,'p',line,'week-rec-line');box.append(block);};
  section('Para tener en cuenta',week.notes);
  section('Músculos por debajo del rango',week.strength.map(row=>`${row.label}: ${row.sets} de ${row.min} series. Sumá ${row.exercises.join(' o ')}.`));
  if(week.cardio)section(week.cardio.sessions>1?`Cardio (${week.cardio.sessions} sesiones en la semana)`:'Cardio',[week.cardio.detail,...week.cardio.options]);
  if(!week.notes.length&&!week.strength.length&&!week.cardio)appendTextElement(box,'p','Semana en orden: tus músculos están dentro del rango y el fútbol cubre la carga aeróbica.','muted');
}
async function changeMondayTeam(withTeam){
  try{setMondayWithTeam(storageOwner,currentContext().dateKey,withTeam);await refreshV3Product();}
  catch(error){alert(error.message);}
}
async function startOffSeasonBlock(when){
  try{const date=new Date(currentContext().now);if(when==='next')date.setDate(date.getDate()+7);setOffSeasonBlockStart(storageOwner,localDateKey(date));await refreshV3Product();}
  catch(error){alert(error.message);}
}
async function changeWeekMode(mode){
  try{setWeekMode(storageOwner,currentContext().dateKey,mode);await refreshV3Product();}
  catch(error){alert(error.message);}
}
function renderWeek(){
  renderWeekMode();
  const ctx=currentContext(),order=[1,2,3,4,5,6,0],monday=new Date(ctx.now),names=todayNames(),mode=weekMode();monday.setDate(monday.getDate()-((ctx.dayIndex+6)%7));
  $('weekGrid').innerHTML=order.map((d,index)=>{const date=new Date(monday);date.setDate(monday.getDate()+index);const day=names[d],isToday=d===ctx.dayIndex,past=index<order.indexOf(ctx.dayIndex),match=day.type==='match'&&mode==='match';
    const badge=isToday?'Hoy':match?'Partido':'';
    return `<div class="day ${isToday?'today':past?'past':'next'}${match?' match':''}"><span class="day-date"><small>${WEEK_DOW[d]}</small><b>${date.getDate()}</b></span><span class="day-body"><strong>${escText(day.title)}</strong>${day.subtitle?`<span>${escText(day.subtitle)}</span>`:''}</span>${badge?`<em class="day-badge">${badge}</em>`:''}</div>`;}).join('');
}
function suggestion(ex,ctx){return progressionSuggestion({exercise:ex,previous:latestPreviousWorkout(ex,ctx.dateKey),readinessScore:readinessScore(latestReadiness(ctx.dateKey)),dayIndex:ctx.dayIndex,now:ctx.now});}
function initialDraft(ex,ctx){const active=ctx.active?.exercises.find(x=>sameExercise(x.exerciseId||x.name,ex));if(active)return active;const saved=data.workouts.find(w=>w.date===ctx.dateKey&&sameExercise(w.exerciseId||w.exercise,ex));return {exerciseId:ex.id,name:ex.name,sets:Array.from({length:ex.sets},(_,index)=>saved?.sets?.[index]||{})};}
function renderWorkout(){
  const ctx=workoutContext(),state=activeSession.state;$('workoutTitle').textContent=state?.label||ctx.plan.label;$('workoutTag').textContent=state?.intensity||ctx.plan.intensity;$('workoutGuidance').textContent=guidance(ctx);
  $('startSessionBtn').classList.toggle('hidden',ctx.plan.type!=='Gimnasio'||!!state);$('finishSessionBtn').classList.toggle('hidden',!state||state.phase!=='active');
  const list=clearNode($('exerciseList'));
  if(ctx.plan.type!=='Gimnasio'){const section=list.ownerDocument.createElement('section');section.className='card';appendTextElement(section,'p',`Hoy no hay rutina de gimnasio. Usá Inicio para registrar la carga de ${ctx.plan.type.toLowerCase()}.`,'muted');list.appendChild(section);return;}
  ctx.plan.exercises.forEach((ex,i)=>{
    const sug=suggestion(ex,ctx),draft=initialDraft(ex,ctx),section=list.ownerDocument.createElement('section');section.className=`card exercise ${state?.currentExercise===i?'current-exercise':''}`;section.dataset.ex=i;
    const title=list.ownerDocument.createElement('div');title.className='exercise-title';const titleText=list.ownerDocument.createElement('div');appendTextElement(titleText,'h3',ex.name);appendTextElement(titleText,'p',`${ex.rx} · descanso ${Math.round(ex.rest/60*10)/10} min`);title.append(titleText);appendTextElement(title,'span',`${i+1}/${ctx.plan.exercises.length}`,'tag');section.append(title);appendTextElement(section,'div',sug.text,'previous-box');
    const head=list.ownerDocument.createElement('div');head.className='set-head';['Serie','kg','reps','RIR',''].forEach(text=>appendTextElement(head,'span',text));section.append(head);
    Array.from({length:ex.sets},(_,setIndex)=>{const saved=draft.sets?.[setIndex]||{},row=list.ownerDocument.createElement('div');row.className='set-row';appendTextElement(row,'span',`S${setIndex+1}`);
      const fields=[{field:'kg',mode:'decimal',step:'0.5',placeholder:sug.kg||'kg',label:`Peso de ${ex.name}, serie ${setIndex+1}`},{field:'reps',mode:'numeric',placeholder:ex.min,label:`Repeticiones o segundos de ${ex.name}, serie ${setIndex+1}`},{field:'rir',mode:'numeric',min:'0',max:'5',placeholder:'2',label:`RIR de ${ex.name}, serie ${setIndex+1}`}];
      fields.forEach(config=>{const input=list.ownerDocument.createElement('input');input.type='number';input.inputMode=config.mode;input.dataset.f=config.field;input.value=saved[config.field]??'';input.placeholder=String(config.placeholder);input.setAttribute('aria-label',config.label);if(config.step)input.step=config.step;if(config.min)input.min=config.min;if(config.max)input.max=config.max;row.append(input);});
      const done=list.ownerDocument.createElement('button');done.type='button';done.className=`set-done ${saved.done?'checked':''}`;done.dataset.set=setIndex;done.setAttribute('aria-label',`${saved.done?'Desmarcar':'Completar'} serie ${setIndex+1} de ${ex.name}`);done.setAttribute('aria-pressed',String(!!saved.done));done.textContent=saved.done?'✓':'○';row.append(done);section.append(row);
    });
    const save=list.ownerDocument.createElement('button');save.type='button';save.className='ghost wide save-ex';save.dataset.i=i;save.textContent='Guardar ejercicio';section.append(save);list.append(section);
  });
  bindWorkoutDrafts();if(state&&restoreExercisePosition){restoreExercisePosition=false;requestAnimationFrame(()=>document.querySelector(`[data-ex="${state.currentExercise}"]`)?.scrollIntoView({block:'center'}));}
}
function readDraftsFromDom(ctx=workoutContext()){
  if(ctx.plan.type!=='Gimnasio'||!document.querySelector('.exercise'))return null;
  return ctx.plan.exercises.map((ex,i)=>{const box=document.querySelector(`[data-ex="${i}"]`);if(!box)return initialDraft(ex,ctx);const sets=[...box.querySelectorAll('.set-row')].map(row=>{const inputs=row.querySelectorAll('input');return {kg:inputs[0].value,reps:inputs[1].value,rir:inputs[2].value,done:row.querySelector('.set-done').classList.contains('checked')};});return {exerciseId:ex.id,name:ex.name,sets};});
}
function captureActiveDrafts(currentExercise=activeSession.state?.currentExercise){if(!activeSession.state||activeSession.state.phase!=='active')return;const drafts=readDraftsFromDom();if(drafts)activeSession.replaceDrafts(drafts,currentExercise);}
function bindWorkoutDrafts(){
  document.querySelectorAll('.exercise').forEach(box=>{const index=+box.dataset.ex;box.addEventListener('focusin',()=>{if(activeSession.state)activeSession.setCurrentExercise(index);});box.querySelectorAll('input').forEach(input=>input.addEventListener('input',()=>captureActiveDrafts(index)));});
  document.querySelectorAll('.set-done').forEach(btn=>btn.onclick=()=>completeSet(btn));document.querySelectorAll('.save-ex').forEach(btn=>btn.onclick=()=>saveExercise(+btn.dataset.i));
}
function workoutRecord(index){const ctx=workoutContext(),drafts=readDraftsFromDom(ctx)||activeSession.state?.exercises||[],ex=ctx.plan.exercises[index],draft=drafts[index];return {date:ctx.dateKey,day:ctx.plan.name,exerciseId:ex.id,exercise:ex.name,sets:draft?.sets||[],updatedAt:nowIso()};}
async function saveExercise(index,{quiet=false}={}){if(!allowNewWork())return false;captureActiveDrafts(index);const record=workoutRecord(index),validation=validateWorkout(record,record.sets);if(!validation.valid){if(!quiet)alert(validation.message);return false;}record.sets=validation.value.sets;data.workouts=data.workouts.filter(x=>workoutKey(x)!==workoutKey(record));data.workouts.push(record);persist();renderProgress();try{await sync.syncRecord();}catch{}return true;}
async function completeSet(btn){if(!allowNewWork())return;btn.classList.toggle('checked');const checked=btn.classList.contains('checked'),index=+btn.closest('.exercise').dataset.ex,exercise=workoutContext().plan.exercises[index];btn.textContent=checked?'✓':'○';btn.setAttribute('aria-pressed',String(checked));btn.setAttribute('aria-label',`${checked?'Desmarcar':'Completar'} serie ${Number(btn.dataset.set)+1} de ${exercise.name}`);captureActiveDrafts(index);const saved=await saveExercise(index);if(saved&&checked&&activeSession.state)startRest(exercise.rest);}

function startSession(){if(!allowNewWork()||activeSession.state)return;const ctx=currentContext();if(ctx.plan.type!=='Gimnasio')return;const drafts=readDraftsFromDom(ctx)||ctx.plan.exercises.map(ex=>initialDraft(ex,ctx));activeSession.start({sessionDate:ctx.dateKey,dayIndex:ctx.dayIndex,day:ctx.plan.name,label:ctx.plan.label,intensity:ctx.plan.intensity,exercises:drafts});restoreExercisePosition=false;renderAll(false);}
function drawSessionTimer(){const state=activeSession.state;if(!state){$('sessionTimer').textContent='00:00';return;}const seconds=state.phase==='summary'&&state.summary?(state.summary.durationSeconds??Math.round(state.summary.duration*60)):elapsedSeconds(state.startedAt);$('sessionTimer').textContent=`${String(Math.floor(seconds/60)).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')}`;}
function startRest(seconds){activeSession.startRest(seconds);drawRest();startTimerIntervals();}
function drawRest(){
  const state=activeSession.state,rest=state?.rest,remaining=remainingRestSeconds(rest);
  if(!rest||remaining<=0){if(rest)activeSession.reconcileTime();clearInterval(restTick);restTick=null;$('restStatus').textContent=activeSession.state?.restFinishedAt?'El descanso terminó.':'';$('restOverlay').classList.add('hidden');return;}
  $('restOverlay').classList.remove('hidden');$('restStatus').textContent='';$('restTime').textContent=`${String(Math.floor(remaining/60)).padStart(2,'0')}:${String(remaining%60).padStart(2,'0')}`;
}
function stopRest(){activeSession.stopRest();$('restOverlay').classList.add('hidden');}
function startTimerIntervals(){clearInterval(sessionTick);clearInterval(restTick);drawSessionTimer();drawRest();if(activeSession.state?.phase==='active')sessionTick=setInterval(drawSessionTimer,1000);if(activeSession.state?.rest)restTick=setInterval(drawRest,500);}
function finishSession(){
  const state=activeSession.state;if(!state||state.phase!=='active'||!allowNewWork())return;captureActiveDrafts();clearInterval(sessionTick);clearInterval(restTick);const endedAt=nowIso(),durationSeconds=elapsedSeconds(state.startedAt),duration=Math.max(1,Math.round(durationSeconds/60)),exercises=activeSession.state.exercises;
  activeSession.prepareSummary({date:state.sessionDate,day:state.day,label:state.label,startedAt:state.startedAt,endedAt,duration,durationSeconds,volume:sessionVolume(exercises),rpe:7,notes:''});renderAll(false);$('sessionRpe').focus();
}
function renderSessionSummary(){
  const state=activeSession.state,summary=state?.summary,visible=state?.phase==='summary'&&!!summary;$('sessionSummary').classList.toggle('hidden',!visible);if(!visible)return;
  const metrics=clearNode($('summaryMetrics'));[[summary.duration,'min'],[state.exercises.filter(ex=>ex.sets.some(hasWorkoutInput)).length,'ejercicios'],[Math.round(summary.volume).toLocaleString('es-AR'),'kg volumen']].forEach(([value,label])=>{const item=metrics.ownerDocument.createElement('div');appendTextElement(item,'strong',value);appendTextElement(item,'span',label);metrics.append(item);});$('sessionRpe').value=summary.rpe??7;$('sessionNotes').value=summary.notes||'';$('summarySaveStatus').textContent=state.saveMessage||'';$('saveSessionSummary').disabled=state.saveStatus==='saving';
}
async function saveSessionSummary(){
  const state=activeSession.state;if(!state?.summary||!allowNewWork())return;const summaryValidation=validateSessionSummary({...state.summary,rpe:+$('sessionRpe').value,notes:$('sessionNotes').value});if(!summaryValidation.valid){$('summarySaveStatus').textContent=summaryValidation.message;$('sessionRpe').focus();return;}for(const exercise of state.exercises.filter(ex=>ex.sets.some(hasWorkoutInput))){const validation=validateWorkout(exercise,exercise.sets);if(!validation.valid){$('summarySaveStatus').textContent=`${exercise.name}: ${validation.message}`;return;}}activeSession.updateSummary({rpe:+$('sessionRpe').value,notes:$('sessionNotes').value});
  const result=await commitPendingSession({store:activeSession,requireRemote:!!sync.user,syncRemote:()=>sync.syncRecord(),persistLocal:snapshot=>{
    const records=snapshot.exercises.filter(ex=>ex.sets.some(hasWorkoutInput)).map(ex=>({date:snapshot.sessionDate,day:snapshot.day,exerciseId:ex.exerciseId||exerciseId(ex.name),exercise:ex.name,sets:ex.sets,updatedAt:nowIso()})).map(record=>{const validation=validateWorkout(record,record.sets);return {...record,sets:validation.value.sets};});for(const record of records){data.workouts=data.workouts.filter(x=>workoutKey(x)!==workoutKey(record));data.workouts.push(record);}const record={...snapshot.summary,updatedAt:nowIso()};data.sessions=data.sessions.filter(x=>!(x.date===record.date&&x.label===record.label));data.sessions.push(record);persist();
  }});
  if(result.saved){renderAll(false);switchView('progressView');}else renderSessionSummary();
}

function footballContext(date=$('footballDate').value||currentContext().dateKey){const dayIndex=new Date(`${date}T12:00:00`).getDay(),type=dayIndex===6?'Partido':dayIndex===3?'Amistoso':'Entrenamiento equipo',sessionType=dayIndex===6?'match':dayIndex===3?'friendly':'training';return {date,dayIndex,type,sessionType};}
function renderFootball(){$('footballQuickCard').classList.toggle('hidden',storageOwner==='guest');const today=currentContext().dateKey,date=$('footballDate');date.max=today;if(!date.value)date.value=today;const ctx=footballContext(),rec=v3Context?.date===ctx.date?v3Context.football?.find(x=>x.session_type===ctx.sessionType):data.football.find(x=>x.date===ctx.date&&x.type===ctx.type);$('footballTitle').textContent=ctx.type;if(rec){$('footballDuration').value=rec.duration_minutes??rec.duration;$('footballRpe').value=rec.rpe;$('footballMinutes').value=rec.minutes_played??rec.minutes??'';}updateFootballLoad();}
function updateFootballLoad(){const d=+$('footballDuration').value||0,r=+$('footballRpe').value||0;$('footballLoadPreview').textContent=`Carga estimada: ${d&&r?d*r:'—'} AU`;}
async function saveFootball(){
  if(!allowNewWork()||!v3Signals)return alert('Iniciá sesión para guardar la carga de fútbol.');
  if(v3BootstrapPending)return alert(BOOTSTRAP_PENDING_MESSAGE);
  const ctx=footballContext(),sessionType=ctx.sessionType,legacy={duration:+$('footballDuration').value,rpe:+$('footballRpe').value,minutes:$('footballMinutes').value===''?0:+$('footballMinutes').value};
  const validation=validateFootball(legacy);if(!validation.valid)return alert(validation.message);
  const existing=(await v3Signals.list('football_sessions',{date:ctx.date})).find(row=>row.session_type===sessionType);
  await v3Signals.saveFootball({local_date:ctx.date,session_type:sessionType,duration_minutes:legacy.duration,rpe:legacy.rpe,minutes_played:legacy.minutes,notes:existing?.notes??''},existing?{id:existing.id,expectedLocalRevision:existing.local_revision}:undefined);
  clearPwaFormDrafts(['footballDuration','footballRpe','footballMinutes']);await refreshV3Product();
}
async function saveReadiness(){
  if(!allowNewWork()||!v3Signals)return alert('Iniciá sesión para guardar el check-in.');
  if(v3BootstrapPending)return alert(BOOTSTRAP_PENDING_MESSAGE);
  const date=currentContext().dateKey,input={local_date:date,sleep:+$('sleep').value,energy:+$('energy').value,freshness:+$('freshness').value,pain:+$('pain').value,pain_area:$('painArea').value,notes:''};
  const existing=await v3Signals.readiness(date);await v3Signals.saveReadiness(input,existing?{id:existing.id,expectedLocalRevision:existing.local_revision}:undefined);
  clearPwaFormDrafts(['sleep','energy','freshness','pain','painArea']);await refreshV3Product();renderReadinessState();
}
async function saveMatch(){
  if(!allowNewWork()||!v3Signals)return alert('Iniciá sesión para guardar el partido.');
  if(v3BootstrapPending)return alert(BOOTSTRAP_PENDING_MESSAGE);
  const date=footballContext().date,legacy={energy:+$('matchEnergy').value,legs:+$('legs').value,performance:+$('performance').value,notes:$('matchNotes').value},validation=validateMatch(legacy);if(!validation.valid)return alert(validation.message);
  const matches=await v3Signals.list('football_sessions',{date}),parent=matches.find(row=>row.session_type==='match')??null,existing=(await v3Signals.list('match_reviews',{date}))[0]??null;
  await v3Signals.saveMatchReview({local_date:date,football_session_id:parent?.id??null,...legacy,rpe:parent?.rpe??null,minutes_played:parent?.minutes_played??null},existing?{id:existing.id,expectedLocalRevision:existing.local_revision}:undefined);
  clearPwaFormDrafts(['matchEnergy','legs','performance','matchNotes']);await refreshV3Product();alert('Partido guardado');
}
function hydrateToday(){const date=currentContext().dateKey,r=latestReadiness(date);if(r){$('sleep').value=r.sleep;$('energy').value=r.energy;$('freshness').value=r.freshness??6-r.fatigue;$('pain').value=r.pain;$('painArea').value=r.pain_area??r.painArea??'';}['sleep','energy','freshness','pain'].forEach(id=>$(id+'Val').textContent=$(id).value);const m=v3Context?.date===date?v3Context.matches?.[0]:data.matches.find(x=>x.date===date);if(m){$('matchEnergy').value=m.energy;$('legs').value=m.legs;$('performance').value=m.performance;$('matchNotes').value=m.notes||'';}['matchEnergy','legs','performance'].forEach(id=>$(id+'Val').textContent=$(id).value);}

async function renderProgress(){
  const token=++progressGeneration,pending=v3BootstrapPending,waitingForIdentity=!v3Repository&&(v3Activation?.userId===storageOwner||!!cachedV3Identity())&&!!rolloutSnapshot()?.flags.v3_enabled;
  if(pending||waitingForIdentity){
    progressSnapshot=null;const message=pending?BOOTSTRAP_PENDING_MESSAGE:'Cargando los datos de tu cuenta…';
    clearNode($('exerciseSelect'));appendTextElement($('exerciseSelect'),'option',message);
    $('progressStatus').textContent=message;$('progressHeadline').textContent=message;
    clearNode($('history'));clearNode($('historyOlderList'));$('historyOlder').classList.add('hidden');
    for(const [id] of PROGRESS_AREAS)$(`progress${id[0].toUpperCase()}${id.slice(1)}Panel`).classList.add('hidden');
    return;
  }
  const model=await new UnifiedProgress({v2Reader:v2HistoryReader,repository:v3Repository,userId:storageOwner}).load();if(token!==progressGeneration)return;progressSnapshot=model;
  const identities=new Map();for(const item of model.exercises)if(item.identity&&!identities.has(item.identity))identities.set(item.identity,item.name);const select=$('exerciseSelect'),current=select.value;clearNode(select);if(identities.size){[...identities].sort((a,b)=>a[1].localeCompare(b[1])).forEach(([id,name])=>{const option=select.ownerDocument.createElement('option');option.value=id;option.textContent=name;select.append(option);});if(identities.has(current))select.value=current;}else appendTextElement(select,'option','Sin datos');renderStrength();
  try{model.hypertrophy=await loadHypertrophy();}catch(error){console.warn('No se pudo calcular hipertrofia.',error);model.hypertrophy=null;}if(token!==progressGeneration)return;
  $('progressStatus').textContent=model.warnings.join(' ');renderProgressArea();renderProgressHistory(model);
}
async function loadHypertrophy(){
  if(!v3Today?.engine)return null;
  const history=await v3Today.engine.history(),date=localDateKey(),since=localDateKey(new Date(Date.now()-28*86400000));
  return {volume:weeklyMuscleVolume(history,{date,mode:v3Context?.weekMode??'match'}),meso:mesocycleStatus(history,{date}),records:personalRecords(history).records.filter(row=>row.date>=since).reverse().slice(0,8)};
}
const RECORD_LABEL={load:'peso',e1rm:'1RM estimado',reps:'repeticiones'};
function renderHypertrophy(){
  const data=progressSnapshot?.hypertrophy,list=clearNode($('muscleVolume')),records=clearNode($('recentRecords'));
  if(!data){$('hypertrophyWeek').textContent='—';$('mesocycleStatus').textContent='Iniciá sesión para ver tu volumen por músculo.';return {trend:{label:'Sin datos'}};}
  const {volume,meso}=data;$('hypertrophyWeek').textContent=`Semana ${volume.from.slice(5)} → ${volume.to.slice(5)} · ${volume.hardSets} series efectivas`;
  $('mesocycleStatus').textContent=!meso.enoughData?'Mesociclo: se necesitan al menos 4 semanas con registros para planificar la descarga.':meso.deloadDue?`Descarga recomendada esta semana: llevás ${meso.loadingWeeks} semanas seguidas de carga.`:`Mesociclo: semana ${meso.week} de ${MESOCYCLE.loadingWeeks} de carga; la descarga llega después.`;
  for(const row of volume.muscles){
    const item=list.ownerDocument.createElement('div');item.className=`muscle-row ${row.status}`;
    const scale=Math.max(row.max*1.25,row.sets,1),bar=list.ownerDocument.createElement('div');bar.className='muscle-bar';
    const range=list.ownerDocument.createElement('span');range.className='muscle-range';range.style.left=`${row.min/scale*100}%`;range.style.width=`${(row.max-row.min)/scale*100}%`;
    const fill=list.ownerDocument.createElement('span');fill.className='muscle-fill';fill.style.width=`${Math.min(100,row.sets/scale*100)}%`;bar.append(range,fill);
    appendTextElement(item,'span',row.label,'muscle-name');item.append(bar);appendTextElement(item,'strong',`${row.sets}`,'muscle-sets');
    item.setAttribute('aria-label',`${row.label}: ${row.sets} series, objetivo ${row.min} a ${row.max}`);list.append(item);
  }
  if(!data.records.length)appendTextElement(records,'p','Sin récords en las últimas 4 semanas. Se detectan comparando con tus sesiones anteriores.','muted');
  for(const row of data.records)appendTextElement(records,'p',`${row.date.slice(5)} · ${row.name} · ${RECORD_LABEL[row.type]}: ${row.type==='reps'?`${row.value} reps con ${row.load} kg`:`${row.value} kg`} (antes ${row.previous})`,'history-item');
  const low=volume.muscles.filter(row=>row.status==='low').length;
  return {trend:{label:low?`${low} músculo${low===1?'':'s'} por debajo del rango`:'Volumen dentro del rango'}};
}
function renderStrength(){const summary=strengthSummary(progressSnapshot?.exercises,$('exerciseSelect').value),points=summary.rows.slice(-10).map(row=>({label:row.date.slice(5),value:row.maxLoad})),max=Math.max(20,Math.ceil(summary.best/10)*10);$('exerciseMaxLoad').textContent=summary.best?`${summary.best} kg`:'—';$('exerciseVolume').textContent=summary.volume?`${Math.round(summary.volume)} kg`:'—';$('strengthTrend').textContent=summary.trend.label;lineChart($('strengthChart'),points,{min:0,max,suffix:'kg'});return summary;}
function renderReadiness(){const summary=readinessSummary(progressSnapshot?.readiness,readinessMetric),definition=summary.definition,points=summary.rows.slice(-8).map(row=>({label:row.date.slice(5),value:row.value})),latest=clearNode($('readinessLatest'));for(const [key,label] of [['sleep','Sueño'],['energy','Energía'],['freshness','Frescura'],['pain','Dolor'],['value','Score']]){const value=summary.rows.at(-1)?.[key]??'—',item=latest.ownerDocument.createElement('div');appendTextElement(item,'span',label,'stat-label');appendTextElement(item,'strong',value);latest.append(item);}$('readinessTrend').textContent=summary.trend.label;lineChart($('readinessChart'),points,{min:definition.min,max:definition.max});return summary;}
function renderFootballProgress(){const summary=footballSummary(progressSnapshot?.football,progressSnapshot?.matches),points=summary.sessions.slice(-8).map(row=>({label:row.date.slice(5),value:row.load})),max=Math.max(100,...points.map(row=>row.value)),recent=clearNode($('footballRecent'));$('footballLoad7').textContent=Math.round(progressSnapshot?.metrics.footballLoad7||0);$('latestMatchReview').textContent=summary.latestReview?`${summary.latestReview.performance??'—'}/5`:'—';$('footballTrend').textContent=summary.trend.label;lineChart($('footballChart'),points,{min:0,max:Math.ceil(max/10)*10});if(!summary.sessions.length&&!summary.reviews.length)appendTextElement(recent,'p','Todavía no hay carga de fútbol registrada.','muted');else for(const item of [...summary.sessions.slice(-3).reverse(),...summary.reviews.slice(-2).reverse()]){const row=recent.ownerDocument.createElement('p');row.className='history-item';row.textContent=item.title?`${item.date} · ${item.title} · carga ${Math.round(item.load)}`:`${item.date} · Review: piernas ${item.legs??'—'}/5 · rendimiento ${item.performance??'—'}/5`;recent.append(row);}return summary;}
function renderProgressArea(){if(!progressSnapshot)return;for(const [id] of PROGRESS_AREAS){const active=id===progressArea;$(`progress${id[0].toUpperCase()}${id.slice(1)}Panel`).classList.toggle('hidden',!active);document.querySelector(`[data-progress-area="${id}"]`)?.setAttribute('aria-selected',String(active));document.querySelector(`[data-progress-area="${id}"]`)?.classList.toggle('active',active);}const summary=progressArea==='strength'?renderStrength():progressArea==='readiness'?renderReadiness():progressArea==='hypertrophy'?renderHypertrophy():renderFootballProgress();$('progressHeadline').textContent=progressArea==='strength'?`${summary.trend.label}: elegí un ejercicio para ver carga y volumen.`:progressArea==='readiness'?`${summary.trend.label}: mirá tu estado reciente antes de entrenar.`:progressArea==='hypertrophy'?`${summary.trend.label} esta semana.`:`${summary.trend.label}: revisá la carga antes del próximo partido.`;}
function progressItem(row){if(row.kind==='session')return {title:row.title,detail:`${row.durationMinutes} min · RPE ${row.rpe??'—'}${row.volume!=null?` · volumen ${Math.round(row.volume)} kg`:''}`};if(row.kind==='football')return {title:row.title,detail:`${row.durationMinutes} min · RPE ${row.rpe??'—'} · carga ${Math.round(row.load)}`};return {title:'Review de partido',detail:`Piernas ${row.legs??'—'}/5 · Rendimiento ${row.performance??'—'}/5`};}
function appendHistory(target,item){const row=target.ownerDocument.createElement('div'),view=progressItem(item);row.className='history-item';appendTextElement(row,'strong',view.title);appendTextElement(row,'span',`${item.date} · ${view.detail}`);target.append(row);}
function renderProgressHistory(model){const timeline=recentTimeline(model),history=clearNode($('history')),older=clearNode($('historyOlderList'));if(!timeline.recent.length){appendTextElement(history,'p','Todavía no hay registros. Registrá un entrenamiento, fútbol o un review para ver tu evolución.','muted');$('historyOlder').classList.add('hidden');return;}$('historyOlder').classList.toggle('hidden',!timeline.older.length);timeline.recent.forEach(item=>appendHistory(history,item));timeline.older.forEach(item=>appendHistory(older,item));}
function renderMatch(){$('matchSection').classList.toggle('hidden',footballContext().sessionType!=='match'||weekMode()!=='match');}
function renderAuth(){const signed=!!sync.user;$('signedOutBox').classList.toggle('hidden',signed);$('signedInBox').classList.toggle('hidden',!signed);if(signed){$('userEmail').textContent=sync.user.email||'usuario';const status=refreshProductSyncStatus();$('authStatus').textContent=status.text;}else{currentProductSync={kind:'local',text:'Solo local'};setSyncBadge('local','Solo local');}}
function setAuthMessage(msg,error=false){$('authMessage').textContent=msg;$('authMessage').className=error?'advice error-text':'advice';}
function switchView(id){document.querySelectorAll('.view').forEach(v=>v.classList.remove('active-view'));$(id).classList.add('active-view');document.querySelectorAll('.nav-btn').forEach(b=>b.classList.toggle('active',b.dataset.view===id));if(id==='progressView')setTimeout(()=>renderProgress().catch(()=>{}),0);window.scrollTo({top:0,behavior:'smooth'});}
function renderAll(capture=true){if(capture)captureActiveDrafts();lastRenderedDate=currentContext().dateKey;hydrateToday();renderDashboard();renderReadinessState();renderWeek();renderWorkout();renderFootball();renderMatch();renderProgress().catch(()=>{});renderAuth();renderSessionSummary();restorePwaFormDrafts();['sleep','energy','freshness','pain','matchEnergy','legs','performance'].forEach(id=>$(id+'Val').textContent=$(id).value);updateFootballLoad();startTimerIntervals();}
const SCHEMA_NOT_EXPOSED_MESSAGE='Supabase dejó de exponer el esquema nico_fit_v3. En el panel de Supabase: Project Settings → Data API → Exposed schemas, agregá nico_fit_v3 y guardá. Tus datos locales están a salvo.';
function pendingReasonMessage(reason){
  if(reason==='offline')return recoveryUserMessage({code:'RECOVERY_NETWORK'});
  if(reason==='locked')return recoveryUserMessage({code:'RECOVERY_LOCK'});
  if(reason==='rollout_blocked'&&rolloutSnapshot()?.remoteError==='SCHEMA_NOT_EXPOSED')return SCHEMA_NOT_EXPOSED_MESSAGE;
  if(reason==='rollout_blocked')return 'El servidor no está disponible para sincronizar ahora. Tus datos locales están a salvo; podés reintentar más tarde.';
  return '';
}
async function retryV3Bootstrap(){
  const repository=v3Repository;if(!repository||!v3BootstrapPending||v3RecoveryRetrying)return;
  if(navigator.onLine===false){v3RecoveryNotice=pendingReasonMessage('offline');renderDashboard();return;}
  v3RecoveryRetrying=true;renderDashboard();
  try{const result=await bootstrapV3Repository(repository);if(repository!==v3Repository)return;v3BootstrapPending=result.status==='pending';v3RecoveryNotice=v3BootstrapPending?pendingReasonMessage(result.reason):'';}
  catch(error){console.warn('La primera recuperación V3 sigue pendiente.',error?.code??error);if(repository===v3Repository)v3RecoveryNotice=recoveryUserMessage(error);}
  finally{v3RecoveryRetrying=false;if(repository===v3Repository)await refreshV3Product();}
}
async function resetAll(){if(!allowNewWork())return;const scope=sync.user?'este dispositivo Y tu cuenta sincronizada':'este dispositivo';if(!confirm(`¿Borrar todos los registros de ${scope}?`))return;activeSession.clear();if(sync.user){try{await sync.deleteAll();}catch(error){alert('El borrado quedó pendiente de sincronizar: '+error.message);}location.reload();return;}data=emptyData();clearLocalData(storageOwner);location.reload();}

['sleep','energy','freshness','pain','matchEnergy','legs','performance'].forEach(id=>$(id).addEventListener('input',()=>{$(id+'Val').textContent=$(id).value;if(['sleep','energy','freshness','pain'].includes(id)){renderDashboard();renderReadinessState();}}));$('painArea').addEventListener('change',renderReadinessState);$('footballDate').addEventListener('change',()=>{['footballDuration','footballRpe','footballMinutes'].forEach(id=>$(id).value='');renderFootball();renderMatch();});['footballDuration','footballRpe'].forEach(id=>$(id).addEventListener('input',updateFootballLoad));
$('sessionRpe').addEventListener('input',()=>activeSession.updateSummary({rpe:+$('sessionRpe').value}));$('sessionNotes').addEventListener('input',()=>activeSession.updateSummary({notes:$('sessionNotes').value}));
$('saveReadiness').onclick=saveReadiness;$('saveMatch').onclick=saveMatch;$('saveFootball').onclick=saveFootball;$('startSessionBtn').onclick=()=>document.dispatchEvent(new CustomEvent('nico-fit:open-training',{detail:{mode:'today'}}));$('finishSessionBtn').onclick=null;$('saveSessionSummary').onclick=null;$('addRestBtn').onclick=null;$('skipRestBtn').onclick=null;$('resetBtn').onclick=()=>alert('El histórico V2 es de solo lectura. Los datos V3 se administran desde Entrenar y Diagnóstico.');$('exerciseSelect').onchange=()=>{if(progressArea==='strength')renderProgressArea();};$('readinessMetricSelect').onchange=()=>{readinessMetric=$('readinessMetricSelect').value;if(progressArea==='readiness')renderProgressArea();};document.querySelectorAll('[data-progress-area]').forEach(button=>button.onclick=()=>{progressArea=button.dataset.progressArea;renderProgressArea();});
async function exportData(kind){
  if(!v3Repository){$('exportStatus').textContent='Iniciá sesión para exportar tus datos de entrenamiento.';return;}
  try{$('exportStatus').textContent='Preparando archivo…';const data=await buildExport(v3Repository),stamp=localDateKey();
    if(kind==='json')downloadFile(`nico-fit-${stamp}.json`,JSON.stringify(data,null,2),'application/json');
    else downloadFile(`nico-fit-series-${stamp}.csv`,setsCsv(data),'text/csv;charset=utf-8');
    $('exportStatus').textContent=`Listo: ${data.workouts.length} sesiones exportadas.`;}
  catch(error){console.warn(error);$('exportStatus').textContent='No se pudo exportar. Probá de nuevo.';}
}
document.querySelectorAll('[data-week-mode]').forEach(button=>button.onclick=()=>changeWeekMode(button.dataset.weekMode));document.querySelectorAll('[data-block-start]').forEach(button=>button.onclick=()=>startOffSeasonBlock(button.dataset.blockStart));document.querySelectorAll('[data-monday-team]').forEach(button=>button.onclick=()=>changeMondayTeam(button.dataset.mondayTeam==='yes'));
$('exportJsonBtn').onclick=()=>exportData('json');$('exportCsvBtn').onclick=()=>exportData('csv');
$('profileBtn').onclick=()=>{switchView('settingsView');if(!sync.user)$('authSection').classList.remove('hidden');};$('openAuthSettings').onclick=()=>{$('authSection').classList.remove('hidden');window.scrollTo({top:0,behavior:'smooth'});};$('closeAuthBtn').onclick=()=>$('authSection').classList.add('hidden');document.querySelectorAll('.nav-btn').forEach(button=>button.onclick=()=>button.dataset.view==='workoutView'?document.dispatchEvent(new CustomEvent('nico-fit:open-training',{detail:{mode:'open'}})):switchView(button.dataset.view));
$('loginBtn').onclick=async()=>{try{setAuthMessage('Iniciando sesión…');await sync.signIn($('email').value.trim(),$('password').value);setAuthMessage('Sesión iniciada.');}catch(error){setAuthMessage(error.message,true);}};$('signupBtn').onclick=async()=>{try{const email=$('email').value.trim(),password=$('password').value;if(!email||password.length<6)return setAuthMessage('Email válido y contraseña de al menos 6 caracteres.',true);const result=await sync.signUp(email,password);setAuthMessage(result.session?'Cuenta creada.':'Cuenta creada. Revisá tu email para confirmarla.');}catch(error){setAuthMessage(error.message,true);}};
$('logoutBtn').onclick=async()=>{await sync.signOut();renderAuth();};$('syncNowBtn').onclick=async()=>{try{if(!v3Repository)throw new Error('Iniciá sesión para sincronizar.');await syncV3Repository(v3Repository);await refreshV3Product();}catch(error){setAuthMessage(error.message,true);}};

buildCheckinChips();
renderAll(false);
let reconnectingAuth=null;
async function recoverOnlineAuth(){
  if(navigator.onLine===false)return;
  if(reconnectingAuth)return reconnectingAuth;
  reconnectingAuth=(async()=>{
    try{
      const result=await reconnectV3Auth({sync,rollout:rolloutControl});
      if(result.status==='offline'){setAuthMessage('Esperando conexión para validar Auth y configuración. La sesión V3 local se conserva.');return;}
      if(result.status==='login_required'){setAuthMessage('La sesión expiró. Iniciá sesión nuevamente.');renderAll(false);return;}
      setAuthMessage('Sesión recuperada.');renderAll(false);
      await sync.refreshReadOnly();renderAll(false);
    }catch(error){console.warn(error);setAuthMessage('No se pudo validar Auth. La sesión V3 local se conserva.',true);renderAuth();}
  })();
  try{return await reconnectingAuth;}finally{reconnectingAuth=null;}
}
try{const user=rolloutSnapshot()?.flags.v3_enabled?(await reconnectV3Auth({sync,rollout:rolloutControl})).user:await sync.init();renderAuth();if(user){await sync.refreshReadOnly();await activateV3Product(user);renderAll();}}catch(error){console.warn(error);setAuthMessage('Supabase no está disponible. La app sigue funcionando en modo local.',true);renderAuth();if(navigator.onLine&&rolloutSnapshot()?.flags.v3_enabled)await recoverOnlineAuth();}
window.addEventListener('online',()=>{if(rolloutSnapshot()?.flags.v3_enabled)recoverOnlineAuth().then(()=>retryV3Bootstrap()).then(()=>v3Today&&refreshV3Product()).catch(()=>{});else{renderAuth();sync.refreshReadOnly().then(()=>renderAll()).catch(()=>{});}});window.addEventListener('offline',renderAuth);document.addEventListener('nico-fit:pwa-safety-changed',()=>{if(v3Today)refreshV3Product().catch(()=>{});});document.addEventListener('visibilitychange',()=>{if(!document.hidden){activeSession.reconcileTime();renderAll();if(v3Today)refreshV3Product().catch(()=>{});retryV3Bootstrap().catch(()=>{});if(navigator.onLine&&!sync.user&&rolloutSnapshot()?.flags.v3_enabled)recoverOnlineAuth().catch(()=>{});}});setInterval(()=>{if(localDateKey()!==lastRenderedDate){renderAll();if(v3Today)refreshV3Product().catch(()=>{});}},60000);
