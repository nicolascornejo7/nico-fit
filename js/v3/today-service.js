import {localDateKey} from '../plan.js';
import {V3SignalsRepository} from './signals-repository.js';
import {V3TrainingEngine} from './training-engine.js';
import {V3CoachService} from './coach-service.js';
import {weekModeFor,mondayWithTeam} from './week-mode.js';
import {weekRecommendations} from './week-recommendations.js';
import {gymDaysFor} from './offseason-program.js';
import {extraDayPlan,daysToMatchFor} from './extra-day.js';
import {offSeasonBlock} from './offseason-block.js';

const readinessScore=row=>row?Math.max(0,Math.min(100,Math.round(((row.sleep+row.energy+row.freshness)/15)*100-Math.max(0,row.pain-2)*3))):null;

export class V3TodayService{
  constructor({repository,now=()=>new Date(),engine}={}){
    if(!repository?.userId)throw new Error('Se requiere un repositorio V3 autenticado.');
    this.repository=repository;this.now=now;this.engine=engine??new V3TrainingEngine({repository,featureEnabled:true,routinesEnabled:true,now});this.signals=new V3SignalsRepository({repository,featureEnabled:true});
  }
  async summary(){
    const now=this.now(),date=localDateKey(now),dayIndex=now.getDay(),[readinessRows,football,matches]=await Promise.all(['daily_readiness','football_sessions','match_reviews'].map(entity=>this.signals.list(entity,{date}))),readiness=readinessRows[0]??null;
    const state=await this.repository.getTrainingState(),active=state?.activeSessionId?await this.engine.snapshot(state.activeSessionId):null;
    const usableActive=active?.session?.status==='draft'&&!active.session.deleted_at?active:null;
    let recommendation=null;
    try{recommendation=await new V3CoachService({engine:this.engine,featureEnabled:true,now:this.now}).today(usableActive);}catch{}
    const weekMode=weekModeFor(this.repository.userId,date),withTeam=mondayWithTeam(this.repository.userId,date),mondaySolo=!withTeam&&weekMode!=='off_season';let week=null;
    try{week=weekRecommendations({mode:weekMode,date,signals:recommendation?.signals,catalog:await this.repository.listRecords('exercise_catalog')});}catch{}
    const hasRoutine=gymDaysFor(weekMode,{mondaySolo}).includes(dayIndex);let extraDay=null;
    if(!hasRoutine)try{extraDay=extraDayPlan({history:recommendation?.signals?.history??(await this.engine.history()).filter(Boolean),date,mode:weekMode,daysToMatch:daysToMatchFor(weekMode,date),catalog:await this.repository.listRecords('exercise_catalog')});}catch{}
    return {date,dayIndex,readiness,football,matches,readinessScore:readinessScore(readiness),recommendation,weekMode,week,hasRoutine,extraDay,block:offSeasonBlock(this.repository.userId,date),mondayWithTeam:withTeam,activeSession:usableActive};
  }
  async recover(){return this.engine.recover();}
  async startToday(){const active=await this.engine.recover();if(active)return active;const now=this.now(),dayIndex=now.getDay();const today=localDateKey(now),mode=weekModeFor(this.repository.userId,today);if(!gymDaysFor(mode,{mondaySolo:mode!=='off_season'&&!mondayWithTeam(this.repository.userId,today)}).includes(dayIndex))return null;return this.engine.createSession({date:localDateKey(now),dayIndex,useRoutine:true});}
  async startFree(){const active=await this.engine.recover();return active??this.engine.createFreeWorkout({date:localDateKey(this.now())});}
}

export {readinessScore as v3ReadinessScore};
