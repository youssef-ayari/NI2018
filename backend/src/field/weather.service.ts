import {RiskService} from './risk.service';
import {Injectable} from '@nestjs/common';
import {z} from 'zod';
import {PrismaService} from '../prisma.service';
import {lockExplorer,freshness} from './scope.service';
const numeric=(min:number,max:number)=>z.number().min(min).max(max).nullable();
const schema=z.object({
 current:z.object({time:z.number(),temperature_2m:numeric(-100,70),relative_humidity_2m:numeric(0,100),wind_speed_10m:numeric(0,500),precipitation:numeric(0,1000)}),
 current_units:z.object({temperature_2m:z.literal('°C'),relative_humidity_2m:z.literal('%'),wind_speed_10m:z.literal('km/h'),precipitation:z.literal('mm')}),
 hourly:z.object({time:z.array(z.number()),temperature_2m:z.array(numeric(-100,70)),relative_humidity_2m:z.array(numeric(0,100)),wind_speed_10m:z.array(numeric(0,500)),precipitation:z.array(numeric(0,1000))}),
 hourly_units:z.object({temperature_2m:z.literal('°C'),relative_humidity_2m:z.literal('%'),wind_speed_10m:z.literal('km/h'),precipitation:z.literal('mm')})
});
export const WEATHER_UNITS={temperature:'C',humidity:'%',windSpeed:'km/h',precipitation:'mm'};
/** Indexes of the first `take` hourly points at or after `notBefore` (ms). */
export function forecastIndexes(times: number[], notBefore: number, take = 24): number[] {
 const indexes: number[] = [];
 for (let index = 0; index < times.length && indexes.length < take; index += 1) {
  if (times[index]! * 1000 >= notBefore) indexes.push(index);
 }
 return indexes;
}
export const WEATHER_ALERTS={version:'environment-v1',heatC:40,windKmh:60,humidityPercent:15};
export class WeatherFailure extends Error {constructor(public status:'TIMEOUT'|'RATE_LIMITED'|'FAILED'){super(status);}}
@Injectable()
export class WeatherProvider {
 async fetch(latitude:number,longitude:number){
  const url=new URL('https://api.open-meteo.com/v1/forecast');
  url.search=new URLSearchParams({latitude:String(latitude),longitude:String(longitude),current:'temperature_2m,relative_humidity_2m,wind_speed_10m,precipitation',hourly:'temperature_2m,relative_humidity_2m,wind_speed_10m,precipitation',wind_speed_unit:'kmh',temperature_unit:'celsius',precipitation_unit:'mm',timezone:'UTC',timeformat:'unixtime',forecast_days:'2'}).toString();
  try{
   const response=await fetch(url,{signal:AbortSignal.timeout(8000)});
   if(response.status===429)throw new WeatherFailure('RATE_LIMITED');
   if(!response.ok)throw new WeatherFailure('FAILED');
   const data=schema.parse(await response.json());
   if(data.current.time*1000>Date.now()||data.current.time*1000<Date.now()-86400000)throw new WeatherFailure('FAILED');
   const h=data.hourly;
   if(!h.time.length||[h.temperature_2m,h.relative_humidity_2m,h.wind_speed_10m,h.precipitation].some(v=>v.length!==h.time.length))throw new WeatherFailure('FAILED');
   return data;
  }catch(e){if(e instanceof WeatherFailure)throw e;throw new WeatherFailure(e instanceof Error&&e.name==='TimeoutError'?'TIMEOUT':'FAILED');}
 }
}
@Injectable()
export class WeatherService {
 constructor(private db:PrismaService,private provider:WeatherProvider,private risk:RiskService){}
 async snapshot(explorerId:string){
  const [current,state,position,latestForecast]=await Promise.all([
   this.db.weatherObservation.findFirst({where:{explorerId},orderBy:[{observedAt:'desc'},{receivedAt:'desc'},{id:'desc'}]}),
   this.db.weatherFetchState.findUnique({where:{explorerId}}),
   this.db.location.findFirst({where:{explorerId},orderBy:[{recordedAt:'desc'},{id:'desc'}]}),
   this.db.weatherForecast.findFirst({where:{explorerId},orderBy:{issuedAt:'desc'},select:{issuedAt:true}}),
  ]);
  const forecast=latestForecast?await this.db.weatherForecast.findMany({where:{explorerId,issuedAt:latestForecast.issuedAt},orderBy:{validAt:'asc'},take:24}):[];
  const moved=current&&current.provider!=='MQTT device'&&position&&(current.latitude===null||current.longitude===null||Math.abs(current.latitude-position.latitude)>.01||Math.abs(current.longitude-position.longitude)>.01);
  return {current,forecast,freshness:moved?'LOCATION_CHANGED':freshness(current?.observedAt,3600000),status:state?.status??'NEVER',attemptedAt:state?.attemptedAt??null,nextAttemptAt:state?.nextAttemptAt??null};
 }
 async refresh(explorerId:string){
  const attemptedAt=new Date();
  const claim=await this.db.$transaction(async tx=>{
   await lockExplorer(tx,explorerId);
   const state=await tx.weatherFetchState.findUnique({where:{explorerId}});
   if(state&&state.nextAttemptAt>attemptedAt)return null;
   const position=await tx.location.findFirst({where:{explorerId},orderBy:[{recordedAt:'desc'},{id:'desc'}]});
   const data={attemptedAt,status:position?'FETCHING':'NO_LOCATION',nextAttemptAt:new Date(attemptedAt.getTime()+(position?300000:0))};
   await tx.weatherFetchState.upsert({where:{explorerId},create:{explorerId,...data},update:data});
   return position;
  });
  if(!claim)return this.snapshot(explorerId);
  try{
   const data=await this.provider.fetch(claim.latitude,claim.longitude),receivedAt=new Date(),observedAt=new Date(data.current.time*1000);
   await this.risk.mutate(explorerId,'weather.updated',async tx=>{
    const w=await tx.weatherObservation.create({data:{explorerId,latitude:claim.latitude,longitude:claim.longitude,temperature:data.current.temperature_2m,humidity:data.current.relative_humidity_2m,windSpeed:data.current.wind_speed_10m,precipitation:data.current.precipitation,units:WEATHER_UNITS,provider:'Open-Meteo model',source:'EXTERNAL',observedAt,receivedAt}});
    const hourly=data.hourly;
    const indices=forecastIndexes(hourly.time,receivedAt.getTime());
    await tx.weatherForecast.createMany({data:indices.map(i=>({explorerId,provider:'Open-Meteo model',issuedAt:receivedAt,validAt:new Date(hourly.time[i]!*1000),source:'EXTERNAL' as const,units:WEATHER_UNITS,values:{temperature:hourly.temperature_2m[i]??null,humidity:hourly.relative_humidity_2m[i]??null,windSpeed:hourly.wind_speed_10m[i]??null,precipitation:hourly.precipitation[i]??null}}))});
    await tx.weatherFetchState.update({where:{explorerId},data:{status:'SUCCESS'}});
    await tx.environmentalEvent.updateMany({where:{explorerId,source:'DERIVED',status:'ACTIVE',type:{in:['EXTREME_HEAT','HIGH_WIND','LOW_HUMIDITY']}},data:{status:'RESOLVED'}});
    const alerts:('EXTREME_HEAT'|'HIGH_WIND'|'LOW_HUMIDITY')[]=[];
    if(w.temperature!==null&&w.temperature>=WEATHER_ALERTS.heatC)alerts.push('EXTREME_HEAT');
    if(w.windSpeed!==null&&w.windSpeed>=WEATHER_ALERTS.windKmh)alerts.push('HIGH_WIND');
    if(w.humidity!==null&&w.humidity<=WEATHER_ALERTS.humidityPercent)alerts.push('LOW_HUMIDITY');
    const owner=await tx.explorerProfile.findUniqueOrThrow({where:{id:explorerId}});
    const staff=await tx.explorerAssignment.findMany({where:{explorerId,revokedAt:null,operator:{isActive:true}},select:{operatorId:true}});
    for(const type of alerts){
     const event=await tx.environmentalEvent.create({data:{explorerId,type,severity:'WARNING',description:'Open-Meteo model exceeded '+WEATHER_ALERTS.version+' '+type+' demo threshold.',source:'DERIVED',observedAt}});
     for(const userId of new Set([owner.userId,...staff.map(a=>a.operatorId)]))await tx.notification.create({data:{userId,title:'Weather rule alert',message:'A scoped model-based weather alert is available.',type:'environmental.alert.created',severity:'WARNING',entityId:event.id,deliveries:{create:{}}}});
    }
   });
  }catch(e){
   const status=e instanceof WeatherFailure?e.status:'FAILED';
   await this.db.weatherFetchState.update({where:{explorerId},data:{status,nextAttemptAt:new Date(Date.now()+(status==='RATE_LIMITED'?900000:300000))}});
  }
  return this.snapshot(explorerId);
 }
}
