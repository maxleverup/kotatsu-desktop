// src/readerZoom.ts -- Proteus-style center-on-point GPU reader zoom math (100%-400%)
export const MIN_READER_ZOOM=100;
export const MAX_READER_ZOOM=400;

export interface ZoomRect{
 left:number;
 top:number;
 width:number;
 height:number;
}

export interface PageZoomAnchor<T=HTMLElement>{
 element:T;
 u:number;
 v:number;
 clientX:number;
 clientY:number;
}

export interface ZoomTransformParams{
 viewportLeft:number;
 viewportTop:number;
 viewportW:number;
 viewportH:number;
 scrollLeft:number;
 scrollTop:number;
 contentLeft:number;
 contentTop:number;
 contentW:number;
 contentH:number;
 px:number;
 py:number;
 scale:number;
 goalScreenX:number;
 goalScreenY:number;
}

export interface ZoomTransformResult{
 tx:number;
 ty:number;
 landedX:number;
 landedY:number;
}

export function clampReaderZoom(zoom:number):number{
 if(!Number.isFinite(zoom))return MIN_READER_ZOOM;
 return Math.max(MIN_READER_ZOOM,Math.min(MAX_READER_ZOOM,Math.round(zoom)));
}

export function clampReaderZoomFloat(zoom:number):number{
 if(!Number.isFinite(zoom))return MIN_READER_ZOOM;
 return Math.max(MIN_READER_ZOOM,Math.min(MAX_READER_ZOOM,zoom));
}

export function computeNextWheelZoom(currentZoom:number,deltaY:number,deltaMode=0):number{
 const base=clampReaderZoom(currentZoom);
 if(!Number.isFinite(deltaY)||deltaY===0)return base;
 const factor=deltaMode===1?32:deltaMode===2?240:1;
 const normalized=Math.max(-240,Math.min(240,deltaY*factor));
 const raw=base*Math.exp(-normalized*0.0020);
 let next=Math.round(raw);
 if(next===base)next=base+(normalized<0?1:-1);
 return clampReaderZoom(next);
}

export function computeNextWheelZoomFloat(currentZoom:number,deltaY:number,deltaMode=0):number{
 const base=clampReaderZoomFloat(currentZoom);
 if(!Number.isFinite(deltaY)||deltaY===0)return base;
 const factor=deltaMode===1?28:deltaMode===2?220:1;
 const normalized=Math.max(-220,Math.min(220,deltaY*factor));
 return clampReaderZoomFloat(base*Math.exp(-normalized*0.0018));
}

function pointDistanceToRect(x:number,y:number,rect:ZoomRect):number{
 const dx=x<rect.left?rect.left-x:x>rect.left+rect.width?x-(rect.left+rect.width):0;
 const dy=y<rect.top?rect.top-y:y>rect.top+rect.height?y-(rect.top+rect.height):0;
 return Math.hypot(dx,dy);
}

export function findZoomAnchorPage(container:ParentNode|null,clientX:number,clientY:number):HTMLElement|null{
 if(!container)return null;
 const pages=container.querySelectorAll<HTMLElement>('.reader-page[data-seg][data-page]');
 let best:HTMLElement|null=null;
 let bestDist=Infinity;
 for(const page of pages){
  const rect=page.getBoundingClientRect();
  if(rect.width<=0||rect.height<=0)continue;
  const dist=pointDistanceToRect(clientX,clientY,rect);
  if(dist===0)return page;
  if(dist<bestDist){
   bestDist=dist;
   best=page;
  }
 }
 return best;
}

export function capturePageAnchor<T>(element:T,rect:ZoomRect,clientX:number,clientY:number):PageZoomAnchor<T>|null{
 if(rect.width<=0||rect.height<=0)return null;
 return{
  element,
  u:(clientX-rect.left)/rect.width,
  v:(clientY-rect.top)/rect.height,
  clientX,
  clientY,
 };
}

export function computeCenteredScrollDelta(
 anchor:Pick<PageZoomAnchor,'u'|'v'>,
 afterRect:ZoomRect,
 viewportRect:ZoomRect,
):{dx:number;dy:number}{
 if(afterRect.width<=0||afterRect.height<=0||viewportRect.width<=0||viewportRect.height<=0)return{dx:0,dy:0};
 const targetX=afterRect.left+anchor.u*afterRect.width;
 const targetY=afterRect.top+anchor.v*afterRect.height;
 const centerX=viewportRect.left+viewportRect.width/2;
 const centerY=viewportRect.top+viewportRect.height/2;
 return{
  dx:targetX-centerX,
  dy:targetY-centerY,
 };
}

export function computeLandedCursorPoint(
 anchor:Pick<PageZoomAnchor,'u'|'v'>,
 landedRect:ZoomRect,
 viewportRect:ZoomRect,
):{x:number;y:number}{
 const centerX=viewportRect.left+viewportRect.width/2;
 const centerY=viewportRect.top+viewportRect.height/2;
 if(landedRect.width<=0||landedRect.height<=0||viewportRect.width<=0||viewportRect.height<=0){
  return{x:centerX,y:centerY};
 }
 const rawX=landedRect.left+anchor.u*landedRect.width;
 const rawY=landedRect.top+anchor.v*landedRect.height;
 const padX=Math.min(2,viewportRect.width/2);
 const padY=Math.min(2,viewportRect.height/2);
 return{
  x:Math.max(viewportRect.left+padX,Math.min(viewportRect.left+viewportRect.width-padX,rawX)),
  y:Math.max(viewportRect.top+padY,Math.min(viewportRect.top+viewportRect.height-padY,rawY)),
 };
}

export function computeZoomCanvasTransform(p:ZoomTransformParams):ZoomTransformResult{
 const scaledW=p.contentW*p.scale;
 const scaledH=p.contentH*p.scale;
 let tx:number;
 if(scaledW<=p.viewportW){
  tx=p.scrollLeft+(p.viewportW-scaledW)/2-p.contentLeft*p.scale;
 }else{
  const minTx=p.scrollLeft+(p.viewportW-scaledW)-p.contentLeft*p.scale;
  const maxTx=p.scrollLeft-p.contentLeft*p.scale;
  const idealTx=p.scrollLeft+(p.goalScreenX-p.viewportLeft)-p.px*p.scale;
  tx=Math.max(minTx,Math.min(maxTx,idealTx));
 }
 let ty:number;
 if(scaledH<=p.viewportH){
  ty=p.scrollTop+(p.viewportH-scaledH)/2-p.contentTop*p.scale;
 }else{
  const minTy=p.scrollTop+(p.viewportH-scaledH)-p.contentTop*p.scale;
  const maxTy=p.scrollTop-p.contentTop*p.scale;
  const idealTy=p.scrollTop+(p.goalScreenY-p.viewportTop)-p.py*p.scale;
  ty=Math.max(minTy,Math.min(maxTy,idealTy));
 }
 const rawLandedX=p.viewportLeft-p.scrollLeft+tx+p.px*p.scale;
 const rawLandedY=p.viewportTop-p.scrollTop+ty+p.py*p.scale;
 const padX=Math.min(2,p.viewportW/2);
 const padY=Math.min(2,p.viewportH/2);
 return{
  tx,
  ty,
  landedX:Math.max(p.viewportLeft+padX,Math.min(p.viewportLeft+p.viewportW-padX,rawLandedX)),
  landedY:Math.max(p.viewportTop+padY,Math.min(p.viewportTop+p.viewportH-padY,rawLandedY)),
 };
}
