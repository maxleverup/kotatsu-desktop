// src/eraseGesture.ts — TypeScript / WebView2 / Windows
import type {EraseBand,Region} from './types.ts';
export type Phase='IDLE'|'ARMED'|'RECOGNIZED'|'REJECTED';
export class EraseGestureDetector {
  phase:Phase='IDLE';
  trail:{x:number;y:number}[]=[];
  bounds:Region={left:0,right:0,top:0,bottom:0};
  private x=0;private y=0;private extreme=0;private direction=0;private reversals=0;private start=0;private dx=0;private dy=0;
  private min:number;private required:number;private maxTime:number;
  constructor(min=36,required=2,maxTime=700){this.min=min;this.required=required;this.maxTime=maxTime;}
  onDown(x:number,y:number,time:number){
    this.phase='IDLE';this.x=this.extreme=x;this.y=y;this.direction=this.reversals=this.dx=this.dy=0;this.start=time;
    this.bounds={left:x,right:x,top:y,bottom:y};this.trail=[{x,y}];
  }
  onMove(x:number,y:number,time:number):Phase {
    if(this.phase==='REJECTED')return this.phase;
    const b=this.bounds;this.bounds={left:Math.min(b.left,x),right:Math.max(b.right,x),top:Math.min(b.top,y),bottom:Math.max(b.bottom,y)};
    this.trail.push({x,y});if(this.trail.length>96)this.trail.shift();
    if(this.phase==='RECOGNIZED')return this.phase;
    this.dx+=Math.abs(x-this.x);this.dy+=Math.abs(y-this.y);this.x=x;this.y=y;
    if(this.dy>3*this.min&&this.dy>1.5*this.dx)return this.phase='REJECTED';
    const delta=x-this.extreme;
    if(!this.direction){if(Math.abs(delta)>=this.min){this.direction=Math.sign(delta);this.extreme=x;this.start=time;}}
    else if(Math.sign(delta)===this.direction)this.extreme=x;
    else if(Math.abs(delta)>=this.min){this.direction=-this.direction;this.extreme=x;this.start=time;this.reversals++;}
    if(this.direction&&time-this.start>this.maxTime)return this.phase='REJECTED';
    if(this.reversals>=this.required)this.phase='RECOGNIZED';else if(this.reversals)this.phase='ARMED';
    return this.phase;
  }
  onExtraPointer(){if(this.phase!=='RECOGNIZED')this.phase='REJECTED';}
  onUpOrCancel(){if(this.phase!=='RECOGNIZED')this.phase='IDLE';}
}
export function visibleYToSourceY(y:number,bands:EraseBand[]){for(const b of bands){if(y<b.top)break;y+=b.bottom-b.top;}return y;}
export function sourceYToVisibleY(y:number,bands:EraseBand[]){let removed=0;for(const b of bands){if(y<=b.top)break;removed+=Math.min(y,b.bottom)-b.top;}return y-removed;}
const clamp=(v:number,max:number)=>Math.max(0,Math.min(max,v));
type ImageRect={left:number;top:number;width:number;height:number};
export function mapClientRectToSourceRegion(r:Region,box:ImageRect,width:number,height:number,sourceWidth:number,sourceHeight:number,bands:EraseBand[]):Region{
  const x=(v:number)=>clamp((v-box.left)*width/box.width,sourceWidth);
  const y=(v:number)=>clamp(visibleYToSourceY(clamp((v-box.top)*height/box.height,height),bands),sourceHeight);
  return {left:Math.floor(x(r.left)),right:Math.ceil(x(r.right)),top:Math.floor(y(r.top)),bottom:Math.ceil(y(r.bottom))};
}
export function mapSourceRegionToDisplayRect(r:Region,box:ImageRect,width:number,height:number,bands:EraseBand[]):Region{
  const x=(v:number)=>box.left+v*box.width/width;
  const y=(v:number)=>box.top+sourceYToVisibleY(v,bands)*box.height/height;
  return {left:x(r.left),right:x(r.right),top:y(r.top),bottom:y(r.bottom)};
}
