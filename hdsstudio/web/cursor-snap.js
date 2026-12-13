/* Pure sample-based cursor geometry; never writes to the instrument. */
(function(root){
'use strict';
function bounds(row,view){
 if(!row||!row.data||!row.data.length||!(row.dt>0)||!(view.span>0)||!(row.vdiv>0))return null;
 const lo=Math.max(0,Math.ceil((view.t0-row.t0)/row.dt-1e-8));
 const hi=Math.min(row.data.length-1,Math.floor((view.t0+view.span-row.t0)/row.dt+1e-8));
 return lo<=hi?{lo,hi}:null;
}
function sample(row,view,index){
 const b=bounds(row,view);if(!b||index<b.lo||index>b.hi)return null;
 const value=Number(row.data[index]);if(!Number.isFinite(value))return null;
 const time=row.t0+index*row.dt,x=(time-view.t0)/view.span;
 return {index,time,x:Math.max(0,Math.min(1,x)),value,y:(row.inv?-value:value)/row.vdiv+row.off};
}
function atX(row,view,x){
 const b=bounds(row,view);if(!b||!Number.isFinite(x))return null;
 const index=Math.max(b.lo,Math.min(b.hi,Math.round((view.t0+x*view.span-row.t0)/row.dt)));
 return sample(row,view,index);
}
function atY(row,view,targetY,anchorX){
 const b=bounds(row,view),anchor=atX(row,view,anchorX);if(!b||!anchor||!Number.isFinite(targetY))return null;
 // Select the nearest-time voltage crossing; choose a real endpoint sample, never interpolate voltage.
 let crossing=null,best=null;
 const better=(a,c)=>!c||a.distance<c.distance-1e-8||(Math.abs(a.distance-c.distance)<1e-8&&a.error<c.error);
 let prev=null;
 for(let i=b.lo;i<=b.hi;i++){
  const p=sample(row,view,i);if(!p){prev=null;continue;}
  const candidate={p,distance:Math.abs(i-anchor.index),error:Math.abs(p.y-targetY)};
  if(!best||candidate.error<best.error-1e-10||(Math.abs(candidate.error-best.error)<1e-10&&candidate.distance<best.distance))best=candidate;
  if(Math.abs(p.y-targetY)<1e-10&&better(candidate,crossing))crossing=candidate;
  if(prev&&(prev.y-targetY)*(p.y-targetY)<0){
   const chosen=Math.abs(prev.y-targetY)<=candidate.error?prev:p;
   const hit={p:chosen,distance:Math.abs(chosen.index-anchor.index),error:Math.abs(chosen.y-targetY)};
   if(better(hit,crossing))crossing=hit;
  }
  prev=p;
 }
 // If that voltage is outside the record, use the closest real sample and show its actual voltage.
 return (crossing||best)?.p||null;
}
const api={bounds,sample,atX,atY};root.HDSCursorSnap=api;
if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
