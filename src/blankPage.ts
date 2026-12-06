// src/blankPage.ts -- 2-pass uniform solid-color blank manga page detector
let pass1Ctx:CanvasRenderingContext2D|null=null;
let pass2Ctx:CanvasRenderingContext2D|null=null;

function getPassContext(size:number,slot:1|2):CanvasRenderingContext2D|null{
 if(typeof document==='undefined')return null;
 const cached=slot===1?pass1Ctx:pass2Ctx;
 if(cached)return cached;
 const canvas=document.createElement('canvas');
 canvas.width=size;
 canvas.height=size;
 const ctx=canvas.getContext('2d',{willReadFrequently:true});
 if(!ctx)return null;
 if(slot===1)pass1Ctx=ctx;else pass2Ctx=ctx;
 return ctx;
}

export function isUniformSolidRgba(rgba:Uint8ClampedArray,maxSpread=6):boolean{
 if(rgba.length<4)return false;
 let minR=rgba[0],maxR=rgba[0];
 let minG=rgba[1],maxG=rgba[1];
 let minB=rgba[2],maxB=rgba[2];
 let minA=rgba[3],maxA=rgba[3];
 for(let i=4;i+3<rgba.length;i+=4){
  const r=rgba[i],g=rgba[i+1],b=rgba[i+2],a=rgba[i+3];
  if(r<minR)minR=r;else if(r>maxR)maxR=r;
  if(maxR-minR>maxSpread)return false;
  if(g<minG)minG=g;else if(g>maxG)maxG=g;
  if(maxG-minG>maxSpread)return false;
  if(b<minB)minB=b;else if(b>maxB)maxB=b;
  if(maxB-minB>maxSpread)return false;
  if(a<minA)minA=a;else if(a>maxA)maxA=a;
  if(maxA-minA>maxSpread)return false;
 }
 return true;
}

export function isBlankSolidImage(img:HTMLImageElement,maxSpread=6):boolean{
 if(img.naturalWidth<1||img.naturalHeight<1)return false;
 try{
  const c1=getPassContext(32,1);
  if(!c1)return false;
  c1.clearRect(0,0,32,32);
  c1.drawImage(img,0,0,32,32);
  const d1=c1.getImageData(0,0,32,32).data;
  if(!isUniformSolidRgba(d1,maxSpread))return false;
  const c2=getPassContext(128,2);
  if(!c2)return false;
  c2.clearRect(0,0,128,128);
  c2.drawImage(img,0,0,128,128);
  const d2=c2.getImageData(0,0,128,128).data;
  return isUniformSolidRgba(d2,maxSpread);
 }catch{
  return false;
 }
}
