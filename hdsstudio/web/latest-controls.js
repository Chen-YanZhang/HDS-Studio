/* Bounded latest-value queue. No retries, no replay after cancel/disconnect. */
(function(root){
'use strict';
class LatestControls {
 constructor(send,{delay=40,onChange=()=>{},onError=()=>{}}={}){this.send=send;this.delay=delay;this.onChange=onChange;this.onError=onError;this.waiting=new Map();this.active=null;this.timer=null;this.epoch=0;}
 put(key,cmd,args){this.waiting.set(key,{key,cmd,args:{...args},epoch:this.epoch});this.onChange();if(!this.active){clearTimeout(this.timer);this.timer=setTimeout(()=>this.drain(),this.delay);}}
 target(key){return this.waiting.get(key)||((this.active?.epoch===this.epoch&&this.active.key===key)?this.active:null);}
 has(key){return !!this.target(key);}
 cancel(){clearTimeout(this.timer);this.timer=null;this.waiting.clear();this.epoch++;this.onChange();}
 async drain(){if(this.active||!this.waiting.size)return;const [key,item]=this.waiting.entries().next().value;this.waiting.delete(key);this.active=item;this.onChange();
  try{await this.send(item.cmd,item.args);}
  catch(error){if(item.epoch===this.epoch){this.waiting.clear();this.epoch++;this.onError(error);}}
  finally{if(this.active===item)this.active=null;this.onChange();if(this.waiting.size)this.drain();}
 }
}
root.HDSLatestControls=LatestControls;
if(typeof module!=='undefined'&&module.exports)module.exports=LatestControls;
})(typeof window!=='undefined'?window:globalThis);
