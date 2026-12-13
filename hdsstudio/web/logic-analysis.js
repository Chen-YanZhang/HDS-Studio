/* Independent, bounded sample-domain analysis. No device commands. */
(function(root){
'use strict';
function levels(samples,threshold,band=0){
 if(!Number.isFinite(threshold)||!Number.isFinite(band)||band<0)throw Error('Invalid threshold/hysteresis');
 const out=new Uint8Array(samples.length);let high=false;
 for(let i=0;i<samples.length;i++){const v=Number(samples[i]);if(!Number.isFinite(v))throw Error('Non-finite samples');if(v>threshold+band)high=true;else if(v<threshold-band)high=false;out[i]=high?1:0;}return out;
}
function uart(samples,{dt,baud=9600,threshold=1.65,band=.05,bits=8,parity='none',stop=1,invert=false,independent=false}={}){
 if(!independent)throw Error('Screen-derived samples are not validated for protocol decoding');
 if(!(dt>0)||!(baud>0)||!Number.isFinite(dt)||!Number.isFinite(baud)||dt*baud>1/8)throw Error('At least 8 independent samples per bit required');
 if(![5,6,7,8].includes(bits)||!['none','even','odd'].includes(parity)||![1,2].includes(stop))throw Error('Unsupported UART settings');
 if(samples.length>1000000)throw Error('Record too large');
 let logic=levels(samples,threshold,band);if(invert)logic=logic.map(x=>1-x);
 const spb=1/(dt*baud),packets=[];let i=1;
 while(i<logic.length&&packets.length<2000){
  if(!(logic[i-1]===1&&logic[i]===0)){i++;continue;}
  const start=i,read=offset=>logic[Math.round(start+offset*spb)],count=1+bits+(parity==='none'?0:1)+stop;
  if(start+(count-.5)*spb>=logic.length){packets.push({start,end:logic.length-1,value:null,error:'partial'});break;}
  if(read(.5)!==0){i++;continue;}
  let value=0,ones=0;for(let b=0;b<bits;b++){const bit=read(1.5+b);value|=bit<<b;ones+=bit;}
  let error='';let next=1+bits;
  if(parity!=='none'){const bit=read(next+.5);if((ones+bit)%2!==(parity==='odd'?1:0))error='parity';next++;}
  for(let b=0;b<stop;b++)if(read(next+b+.5)!==1)error=error?error+', framing':'framing';
  const end=Math.min(logic.length-1,Math.round(start+count*spb));packets.push({start,end,value,error});i=Math.max(i+1,end);
 }
 return {logic,packets,samplesPerBit:spb};
}
root.HDSLogic={levels,uart};if(typeof module!=='undefined'&&module.exports)module.exports=root.HDSLogic;
})(typeof window!=='undefined'?window:globalThis);
