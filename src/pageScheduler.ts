// src/pageScheduler.ts — TypeScript / WebView2 / Kotatsu Desktop page loading
export function createPageScheduler<T>(initialCap=1){
 let running=0,cap=initialCap,serial=0;
 const pending:{priority:number;serial:number;start:()=>void}[]=[];
 const drain=()=>{
  pending.sort((a,b)=>a.priority-b.priority||a.serial-b.serial);
  while(running<cap&&pending.length)pending.shift()!.start();
 };
 const run=(priority:number,fetch:()=>Promise<T>,isAlive=()=>true):Promise<T|undefined>=>new Promise((resolve,reject)=>{
  pending.push({priority,serial:serial++,start:()=>{
   try{if(!isAlive()){resolve(undefined);return;}}catch(error){reject(error);return;}
   running++;
   void Promise.resolve().then(fetch).then(resolve,reject).finally(()=>{running--;drain();});
  }});
  queueMicrotask(drain);
 });
 return {run,setCap:(n:number)=>{cap=n;drain();}};
}
