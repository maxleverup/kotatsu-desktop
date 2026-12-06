// src/navigation.ts — TypeScript / React WebView2 / Windows
import type {DetailSession, MangaDetail, MangaSeed, NavTab, Resume} from './types.ts';
export type Navigation = {activeTab:NavTab;detail:DetailSession|null;parents:DetailSession[];nextRequestId:number;scrollByTab:Record<NavTab,number>};
export const initialNavigation:Navigation = {activeTab:'history',detail:null,parents:[],nextRequestId:1,scrollByTab:{favourites:0,history:0,explore:0,sources:0,bookmarks:0,statistics:0,settings:0}};
export type Action =
  | {type:'SELECT_TAB';tab:NavTab;scrollTop?:number}
  | {type:'OPEN_DETAIL';originTab:NavTab;seed:MangaSeed;resume?:Resume;originScrollTop:number}
  | {type:'PUSH_DETAIL';seed:MangaSeed}
  | {type:'DETAIL_RESOLVED';requestId:number;detail:MangaDetail}
  | {type:'DETAIL_FAILED';requestId:number;error:string}
  | {type:'DETAIL_RETRY'|'CLOSE_DETAIL'};
export function navigation(state:Navigation, action:Action):Navigation {
  const current=state.detail;
  switch(action.type) {
    case 'SELECT_TAB': return {...state,activeTab:action.tab,detail:null,parents:[],nextRequestId:state.nextRequestId+1,
      scrollByTab:action.scrollTop===undefined||current ? state.scrollByTab : {...state.scrollByTab,[state.activeTab]:action.scrollTop}};
    case 'OPEN_DETAIL': {
      if(action.originTab!==state.activeTab) return state;
      return {...state,parents:[],nextRequestId:state.nextRequestId+1,
        scrollByTab:{...state.scrollByTab,[action.originTab]:current ? state.scrollByTab[action.originTab] : action.originScrollTop},
        detail:{viewId:state.nextRequestId,requestId:state.nextRequestId,originTab:action.originTab,seed:action.seed,resume:action.resume,loading:true}};
    }
    case 'PUSH_DETAIL': return !current||state.parents.length>=12 ? state : {...state,parents:[...state.parents,current],nextRequestId:state.nextRequestId+1,
      detail:{viewId:state.nextRequestId,requestId:state.nextRequestId,originTab:current.originTab,seed:action.seed,loading:true}};
    case 'DETAIL_RESOLVED': return current?.requestId!==action.requestId ? state : {...state,detail:{...current,detail:action.detail,error:undefined,loading:false}};
    case 'DETAIL_FAILED': return current?.requestId!==action.requestId ? state : {...state,detail:{...current,error:action.error,loading:false}};
    case 'DETAIL_RETRY': return !current ? state : {...state,nextRequestId:state.nextRequestId+1,detail:{...current,requestId:state.nextRequestId,loading:true,error:undefined}};
    case 'CLOSE_DETAIL': {
      if(!current) return state;
      const parent=state.parents.at(-1);
      return {...state,parents:state.parents.slice(0,-1),detail:parent?.loading?{...parent,requestId:state.nextRequestId}:parent??null,nextRequestId:state.nextRequestId+1};
    }
  }
}
