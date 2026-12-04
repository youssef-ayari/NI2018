import { Prisma } from '../generated/prisma/client';

export const tripInclude={items:{include:{equipment:true},orderBy:[{name:'asc'},{id:'asc'}]}} satisfies Prisma.ChecklistInclude;
type Trip = Prisma.ChecklistGetPayload<{include:typeof tripInclude}>;
type Stock = {type:string;unit:string;currentQuantity:Prisma.Decimal;source:string};
const DAY=86400000;

export function readiness(trip:Trip,stock:Stock[],now:Date){
 const blockers:string[]=[];
 const departure=trip.departureAt;
 const demanding=trip.difficulty==='DEMANDING';
 const hours=trip.durationHours;
 if(!departure||departure<now)blockers.push('Choose a future departure time.');
 if(!hours||!trip.difficulty)blockers.push('Enter the trip duration and difficulty.');
 const required: typeof trip.items=[];let checked=0;
 for(const item of trip.items){if(item.checked)checked+=1;if(item.required)required.push(item);}
 const categories=demanding?['COMMUNICATION','SAFETY','POWER']:['COMMUNICATION','SAFETY'];
 for(const category of categories){
  if(!required.some(item=>item.category===category))blockers.push('Add required '+category.toLowerCase()+' equipment.');
 }
 for(const item of required){
  const gear=item.equipment;
  if(!item.checked||!item.verifiedAt||now.getTime()-item.verifiedAt.getTime()>DAY)blockers.push(item.name+': checklist verification is missing or stale.');
  if(item.quantity===null||item.quantity<1)blockers.push(item.name+': at least one unit is required.');
  if(!gear||gear.category!==item.category||gear.status!=='OPERATIONAL'||gear.operational!==true||gear.source==='SIMULATED'){
   blockers.push(item.name+': suitable operational equipment has not been verified.');
  }
  if(!gear?.lastCheckedAt||Math.max(now.getTime(),departure?.getTime()??0)-gear.lastCheckedAt.getTime()>DAY)blockers.push(item.name+': equipment check expires within 24 hours.');
  if(item.category==='COMMUNICATION'||item.category==='POWER'){
   const charge=demanding?75:50;
   if(gear?.batteryLevel==null||gear.batteryLevel<charge)blockers.push(item.name+': at least '+charge+'% battery is required.');
   if(item.connectorVerified!==true)blockers.push(item.name+': connector compatibility has not been verified.');
  }
 }
 const time=hours??0;
 const needs=[{type:'WATER',unit:'L',required:Math.ceil(time*(demanding?.75:.5)*10)/10},
  {type:'FOOD',unit:'portion',required:Math.ceil(time/(demanding?4:6))},
  ...(demanding?[{type:'ENERGY',unit:'Wh',required:Math.ceil(time*5)}]:[])];
 // Stock rows are looked up by type and unit: index the manual rows once
 // instead of scanning the list for every provision.
 const manualStock=new Map<string,Stock>();
 for(const row of stock){if(row.source!=='MANUAL')continue;const key=row.type+'\u0000'+row.unit;if(!manualStock.has(key))manualStock.set(key,row);}
 const provisions=needs.map(expected=>{
  const value=manualStock.get(expected.type+'\u0000'+expected.unit);
  const available=value?Number(value.currentQuantity):null;
  if(available===null)blockers.push(expected.type+' stock is unknown.');
  else if(available<expected.required)blockers.push(expected.type+' requires '+expected.required+' '+expected.unit+'.');
  return {...expected,available};
 });
 return {ready:blockers.length===0,version:'departure-v1',blockers,completionPercent:trip.items.length?Math.round(checked*100/trip.items.length):0,provisions,evaluatedAt:now};
}
