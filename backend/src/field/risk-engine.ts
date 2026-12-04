export const RISK_CONFIG={
 version:'demo-v1',weatherMaxAgeMs:3600000,healthMaxAgeMs:7200000,activityMaxAgeMs:86400000,hazardMaxAgeMs:86400000,
 weights:{weather:.35,health:.35,inactivity:.2,hazards:.1},
 heatStartC:30,heatSpanC:15,windStartKmh:20,windSpanKmh:60,humidityStart:30,humiditySpan:30,inactivityStartMinutes:30,inactivitySpanMinutes:150
};
export type RiskConfig=typeof RISK_CONFIG;
type Timed={id:string;source:string};
export type RiskInputs={
 weather:(Timed&{observedAt:Date;temperature:number|null;humidity:number|null;windSpeed:number|null})|null;
 health:(Timed&{recordedAt:Date;fatigueLevel:number|null;hydrationLevel:number|null})|null;
 activity:(Timed&{recordedAt:Date})|null;
 hazards:(Timed&{observedAt:Date;severity:string;status:string})[];
 weatherLocationMatches?:boolean;
};
export const clamp=(v:number)=>Math.min(100,Math.max(0,v));
// Fixed severity scale, shared by every snapshot instead of rebuilt per call.
const severityScores:Record<string,number>={INFO:0,WARNING:25,DANGER:65,CRITICAL:100};
export function category(score:number):'LOW'|'MODERATE'|'HIGH'|'CRITICAL'{return score<25?'LOW':score<50?'MODERATE':score<75?'HIGH':'CRITICAL';}
const round=(v:number)=>Math.round(clamp(v));
export function evaluateRisk(input:RiskInputs,now:Date,config:RiskConfig=RISK_CONFIG){
 if(Math.abs(Object.values(config.weights).reduce((a,b)=>a+b,0)-1)>1e-9)throw new Error('Risk weights must sum to 1.');
 const state=(at:Date|undefined,max:number,complete:boolean)=>!at?'MISSING':at>now?'INVALID':now.getTime()-at.getTime()>max?'STALE':!complete?'MISSING':'CURRENT';
 const finite=(v:number|null|undefined,min:number,max:number)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
 const w=input.weather,h=input.health,a=input.activity;
 const quality={
  weather:state(w?.observedAt,config.weatherMaxAgeMs,!!w&&finite(w.temperature,-100,70)&&finite(w.humidity,0,100)&&finite(w.windSpeed,0,500)&&input.weatherLocationMatches!==false),
  health:state(h?.recordedAt,config.healthMaxAgeMs,!!h&&finite(h.fatigueLevel,0,10)&&finite(h.hydrationLevel,0,10)),
  activity:state(a?.recordedAt,config.activityMaxAgeMs,!!a)
 };
 const missing=Object.entries(quality).filter(([,s])=>s!=='CURRENT').map(([key,s])=>key+': '+s);
 const hazards=input.hazards.filter(x=>x.status==='ACTIVE'&&state(x.observedAt,config.hazardMaxAgeMs,true)==='CURRENT');
 const weather=quality.weather==='CURRENT'&&w?clamp(Math.max((w.temperature!-config.heatStartC)/config.heatSpanC,(w.windSpeed!-config.windStartKmh)/config.windSpanKmh,(config.humidityStart-w.humidity!)/config.humiditySpan)*100):null;
 const health=quality.health==='CURRENT'&&h?clamp(Math.max(h.fatigueLevel!/10,1-h.hydrationLevel!/10)*100):null;
 const inactivity=quality.activity==='CURRENT'&&a?clamp(((now.getTime()-a.recordedAt.getTime())/60000-config.inactivityStartMinutes)/config.inactivitySpanMinutes*100):null;
 let hazard=0;
 for(const x of hazards){const score=severityScores[x.severity]??0;if(score>hazard)hazard=score;}
 const factors=[
  {name:'weather',score:weather,weight:config.weights.weather,explanation:'Maximum of heat, wind and low-humidity demo factors; model-based.'},
  {name:'health',score:health,weight:config.weights.health,explanation:'Maximum of reported fatigue and inverse reported hydration; not a diagnosis.'},
  {name:'inactivity',score:inactivity,weight:config.weights.inactivity,explanation:'Time since an activity report; absence of reports is not proof of inactivity or unconsciousness.'},
  {name:'hazards',score:hazard,weight:config.weights.hazards,explanation:hazards.length?'Highest severity among active, fresh reports.':'No active fresh hazard reports; this does not establish that the environment is safe.'}
 ];
 const overallScore=missing.length?null:round(factors.reduce((sum,f)=>sum+f.score!*f.weight,0));
 return {overallScore,riskLevel:overallScore===null?null:category(overallScore),factors,recommendations:missing.length?['Add or refresh the missing observations before interpreting a combined score.']:['Review the contributing factors with your team. This unvalidated score does not determine safety.'],dataQuality:{...quality,missing,simulated:[w,h,a,...hazards].some(x=>x?.source==='SIMULATED'),ignoredHazardCount:input.hazards.length-hazards.length},inputReferences:{weatherId:w?.id??null,healthId:h?.id??null,activityId:a?.id??null,hazardIds:hazards.map(x=>x.id),sources:{weather:w?.source??null,health:h?.source??null,activity:a?.source??null}},configVersion:config.version,calculatedAt:now};
}
