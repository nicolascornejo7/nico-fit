// Plain names for each day of the week ("Torso A", "Cardio"), shared by Hoy,
// Entrenar and Semana so the same day reads the same everywhere.
import {plan} from '../plan.js';
import {OFF_SEASON_WEEK} from './offseason-program.js';

const cap=text=>text?text[0].toUpperCase()+text.slice(1):'';
const split=label=>{const index=label.indexOf(':');return index<0?{title:label,subtitle:''}:{title:label.slice(0,index).trim(),subtitle:cap(label.slice(index+1).trim())};};
const IN_SEASON_SUBTITLES=Object.freeze({2:'Piernas, empuje y tirón',4:'Torso y prevención',5:'Liviano para llegar fresco al sábado'});
const REST='Recuperá para la semana que viene';

export function dayNames(mode='match',{mondaySolo=false}={}){
  const days={};
  for(let day=0;day<7;day++){
    if(mode==='off_season'){
      const source=OFF_SEASON_WEEK[day];
      if(source.type==='Opcional'){days[day]={title:'Sesión suave',subtitle:'Opcional y tranquila: cardio suave, brazos, hombros y core',weekday:source.name,type:'optional'};continue;}
      days[day]=source.type==='Gimnasio'?{...split(source.label),weekday:source.name,type:'gym'}:{title:source.type,subtitle:source.type==='Descanso'?REST:cap(source.label),weekday:source.name,type:source.type==='Cardio'?'cardio':'rest'};
      continue;
    }
    const source=plan[day];
    if(day===1&&mondaySolo)days[day]={title:'Lunes sin equipo',subtitle:'Condición física y tren superior',weekday:'Lunes',type:'gym'};
    else if(source.type==='Gimnasio')days[day]={title:source.label,subtitle:IN_SEASON_SUBTITLES[day]??'',weekday:source.name,type:'gym'};
    else if(source.type==='Partido')days[day]=mode==='match'?{title:'Partido',subtitle:'Fútbol 11',weekday:source.name,type:'match'}:{title:'Sin partido',subtitle:'Día libre para entrenar o hacer cardio',weekday:source.name,type:'free'};
    else if(source.type==='Fútbol')days[day]={title:source.label,subtitle:'Fútbol',weekday:source.name,type:'football'};
    else days[day]={title:'Descanso',subtitle:REST,weekday:source.name,type:'rest'};
  }
  return days;
}

// "Fuera de temporada · Torso A" → "Torso A".
export const shortLabel=label=>String(label??'').replace(/^Fuera de temporada · /,'')||'Entrenamiento';
