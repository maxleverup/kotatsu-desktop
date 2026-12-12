// src/__tests__/core.test.ts — TypeScript / Node / Windows
import test from 'node:test';
import assert from 'node:assert/strict';
import {initialNavigation,navigation} from '../navigation.ts';
import {dispatchBackNavigation,isEditableContextTarget,registerBackHandler} from '../backNavigation.ts';
import {planMangaMigration} from '../migrateManga.ts';
import {EraseGestureDetector,sourceYToVisibleY,visibleYToSourceY} from '../eraseGesture.ts';
import {CoverCache,PagesCache,PrewarmedPageCache,appendUniqueById,applyMangaOverride,calcMangaProgress,cleanDescription,computeInfinitePrefetchTarget,createLimiter,dedupeTags,formatReadingTime,groupHistoryByDate,loadCoverWithFallback,normalizeDomainInput,normalizeGridColumns,normalizeSuffixInput,splitDomainAndSuffix,scoreTitleMatch,sortAlternativesClient} from '../utils.ts';

test('formats reading time like Android Kotatsu and applies local manga overrides',()=>{
 assert.equal(formatReadingTime(0),'');
 assert.equal(formatReadingTime(3),'10 phút');
 assert.equal(formatReadingTime(19),'1 giờ 3 phút');
 const base={id:'7',source:'MEHENTAIVN',title:'Original',coverUrl:'https://a.example/1.jpg',largeCoverUrl:'https://a.example/1-lg.jpg',coverHandle:'h1',contentRating:'SAFE'};
 const overridden=applyMangaOverride(base,{'MEHENTAIVN:7':{title:'Edited',coverUrl:'https://b.example/2.jpg',contentRating:'ADULT'}});
 assert.equal(overridden.title,'Edited');
 assert.equal(overridden.coverUrl,'https://b.example/2.jpg');
 assert.equal(overridden.largeCoverUrl,'https://b.example/2.jpg');
 assert.equal(overridden.coverHandle,undefined);
 assert.equal(overridden.contentRating,'ADULT');
 assert.equal(applyMangaOverride(base,{}),base);
});

test('accepts relative start-page suffixes and splits pasted source URLs',()=>{
 assert.equal(normalizeSuffixInput('?page=1'),'/?page=1');
 assert.equal(normalizeSuffixInput('/truyen?page=1'),'/truyen?page=1');
 for(const v of ['','//example.com','https://example.com','/../x','/x y','/#x','/a\\b','/é','/'+'a'.repeat(256)])assert.equal(normalizeSuffixInput(v),undefined,v);
 assert.deepEqual(splitDomainAndSuffix('https://example.com/truyen?page=1'),{domain:'example.com',suffix:'/truyen?page=1'});
 assert.deepEqual(splitDomainAndSuffix('example.com/?page=1'),{domain:'example.com',suffix:'/?page=1'});
});
import {allLanguageOptions,filterSourcesByLanguages,languageLabel,sanitizeSourceLanguages,sourceLanguageOptions,sourceSearchText} from '../sourceLanguages.ts';
import {APP_LANGUAGES,STRINGS,sanitizeAppLanguage,translate} from '../i18nData.ts';
test('manual source domains accept only ASCII hostnames',()=>{
 assert.equal(normalizeDomainInput('  HTTPS://Next.Example.COM/  '),'next.example.com');
 assert.equal(normalizeDomainInput('mirror-2.example.net'),'mirror-2.example.net');
 for(const invalid of ['127.0.0.1','[::1]','localhost','example.com:443','user@example.com','example.com/path','example.com?x=1','example.com#x','ex ample.com','example.com\n','-bad.example','a..com','例.example'])assert.equal(normalizeDomainInput(invalid),undefined,invalid);
});

test('cover fallback runs once only for explicit missing or unsupported media',async()=>{
 let calls=0;
 const fallback=async()=>{calls++;return 'ordinary';};
 assert.equal(await loadCoverWithFallback(async()=> 'large',fallback),'large');
 assert.equal(await loadCoverWithFallback(async()=>undefined,fallback),undefined);
 for(const error of ['HTTP 401','HTTP 403','HTTP 429','cover_unrecognized',new Error('transport')]){
  await assert.rejects(loadCoverWithFallback(async()=>{throw error;},fallback),e=>e===error);
 }
 assert.equal(calls,0);
 for(const code of ['cover_missing','cover_unsupported']){
  assert.equal(await loadCoverWithFallback(async()=>{throw code;},fallback),'ordinary');
 }
 assert.equal(calls,2);
});

const seed={id:'9223372036854775807',title:'Fixture',source:'TEST',url:'x',publicUrl:''};
for(const tab of ['history','explore','favourites','bookmarks'] as const)test(`immediate detail from ${tab}`,()=>{
 const origin=navigation(initialNavigation,{type:'SELECT_TAB',tab});
 const first=navigation(origin,{type:'OPEN_DETAIL',seed,originTab:tab,originScrollTop:165});
 assert.equal(first.activeTab,tab);assert.equal(first.detail?.seed,seed);assert.equal(first.detail?.loading,true);
 const closed=navigation(first,{type:'CLOSE_DETAIL'});assert.equal(closed.activeTab,tab);assert.equal(closed.scrollByTab[tab],165);
 const second=navigation(closed,{type:'OPEN_DETAIL',seed:{...seed,id:'2'},originTab:tab,originScrollTop:165});
 for(const state of [closed,second]){assert.equal(navigation(state,{type:'DETAIL_FAILED',requestId:first.detail!.requestId,error:'stale'}),state);assert.equal(navigation(state,{type:'DETAIL_RESOLVED',requestId:first.detail!.requestId,detail:{...seed,chapters:[]}}),state);}
});
test('recognizes scrub but rejects scroll, slow pan and extra pointer',()=>{
 const g=new EraseGestureDetector();g.onDown(0,0,0);g.onMove(90,0,100);assert.equal(g.onMove(10,0,200),'ARMED');assert.equal(g.onMove(93,0,300),'RECOGNIZED');g.onDown(0,0,0);assert.equal(g.onMove(5,140,100),'REJECTED');g.onDown(0,0,0);g.onMove(60,0,100);assert.equal(g.onMove(75,0,900),'REJECTED');g.onDown(0,0,0);g.onExtraPointer();assert.equal(g.onMove(90,0,100),'REJECTED');
});
test('maps more than one skipped band',()=>{const bands=[{top:10,bottom:20},{top:40,bottom:50}];assert.equal(visibleYToSourceY(35,bands),55);assert.equal(sourceYToVisibleY(55,bands),35);});
test('plain description and date grouping',()=>{assert.deepEqual(cleanDescription('<p><strong>Hello</strong></p><p><a href="/">Xin chào</a></p>'),['Hello','Xin chào']);const now=new Date(2026,11,3,12).getTime();assert.deepEqual(groupHistoryByDate([{updated_at:now},{updated_at:now-86400000},{updated_at:0}],now).map(g=>g.title),['Hôm nay','Hôm qua','Trước đó']);});

test('nested detail returns to parent and keeps origin scroll',()=>{
 const first=navigation(initialNavigation,{type:'OPEN_DETAIL',seed,originTab:'history',originScrollTop:210});
 const done=navigation(first,{type:'DETAIL_RESOLVED',requestId:first.detail!.requestId,detail:{...seed,chapters:[]}});
 const child=navigation(done,{type:'PUSH_DETAIL',seed:{...seed,id:'2'}});
 assert.equal(child.parents.length,1);assert.equal(child.detail?.seed.id,'2');
 const parent=navigation(child,{type:'CLOSE_DETAIL'});assert.equal(parent.detail,done.detail);
 const origin=navigation(parent,{type:'CLOSE_DETAIL'});assert.equal(origin.detail,null);assert.equal(origin.scrollByTab.history,210);
 assert.deepEqual(navigation(child,{type:'SELECT_TAB',tab:'explore'}).parents,[]);
});
test('restored loading parent gets a new request id',()=>{
 const first=navigation(initialNavigation,{type:'OPEN_DETAIL',seed,originTab:'history',originScrollTop:0});
 const child=navigation(first,{type:'PUSH_DETAIL',seed:{...seed,id:'2'}});
 const parent=navigation(child,{type:'CLOSE_DETAIL'});
 assert.equal(parent.detail?.viewId,first.detail?.viewId);assert.notEqual(parent.detail?.requestId,first.detail?.requestId);
 assert.equal(navigation(parent,{type:'DETAIL_FAILED',requestId:first.detail!.requestId,error:'stale'}),parent);
});
test('title match ranks exact, prefix, substring, tokens and alternate titles',()=>{
 assert.equal(scoreTitleMatch('  duong   den ', 'Đường đến'),1);
 assert.equal(scoreTitleMatch('rare','Rare Monster?'),.85);
 assert.equal(scoreTitleMatch('rare','A rare monster'),.7);
 assert.equal(scoreTitleMatch('rare gold','Gold book'),.3);
 assert.equal(scoreTitleMatch('rare','A book',['Rare']),1);
 assert.equal(scoreTitleMatch('rare','A book',[...Array(12).fill('Book'),'Rare']),0);
 assert.equal(scoreTitleMatch('rare','A book'),0);
 assert.equal(scoreTitleMatch(' ','A book'),0);
});

test('global work releases permits on settlement and skips stopped generations',async()=>{
 const limit=createLimiter(4),gates=Array.from({length:8},()=>Promise.withResolvers<void>());
 const started:number[]=[];let inFlight=0,peak=0,generation=1;
 const start=(id:number,epoch:number)=>limit(async()=>{
  if(epoch!==generation)return;
  started.push(id);peak=Math.max(peak,++inFlight);
  try{await gates[id].promise;}finally{inFlight--;}
 });
 const old=[0,1,2,3,7].map(id=>start(id,1));
 const rejected=assert.rejects(old[0],/fixture failure/);
 await Promise.resolve();assert.deepEqual(started,[0,1,2,3]);
 generation=2;
 const next=[4,5,6].map(id=>start(id,2));
 const flush=()=>new Promise<void>(resolve=>setImmediate(resolve));
 await flush();assert.deepEqual(started,[0,1,2,3]);
 gates[0].reject(new Error('fixture failure'));
 await rejected;await flush();assert.deepEqual(started,[0,1,2,3,4]);
 for(const gate of gates)gate.resolve();
 await Promise.all([...old.slice(1),...next]);
 assert.deepEqual(started,[0,1,2,3,4,5,6]);assert.equal(peak,4);assert.equal(inFlight,0);
});

test('append keeps order, dedupes within batch and detects exhaustion',()=>{
 const prev=[{id:'1'}];const next=appendUniqueById(prev,[{id:'1'},{id:'2'},{id:'2'},{id:'3'}]);
 assert.equal(next.added,2);assert.deepEqual(next.items.map(x=>x.id),['1','2','3']);
 assert.equal(appendUniqueById(next.items,[{id:'2'},{id:'3'}]).added,0);
});
test('chapter and page contribute to bounded progress',()=>{
 assert.equal(calcMangaProgress(1,4,2,6),.375);
 assert.equal(calcMangaProgress(3,4,5,6),1);
 assert.equal(calcMangaProgress(-2,0,0,0),0);
 assert.equal(calcMangaProgress(8,2,4,3),1);
});

import {eventToCombo,formatShortcut,sanitizeShortcuts,formatPercent3,calcWebtoonChapterProgress,calcWebtoonTargetScroll} from '../shortcuts.ts';
import {filterSourcesByHealth,markSourceHealth,loadSourceHealth} from '../sourceHealth.ts';
test('reader shortcut normalization, conflicts and reserved keys',()=>{
 const mods={ctrlKey:false,altKey:false,shiftKey:false,metaKey:false};
 assert.equal(eventToCombo({...mods,code:'KeyN',shiftKey:true,altKey:true}),'Alt+Shift+KeyN');
 assert.equal(eventToCombo({...mods,code:'AltLeft',altKey:true}),null);
 assert.equal(eventToCombo({...mods,code:'F4',altKey:true}),null);
 assert.equal(formatShortcut('Shift+BracketRight'),'Shift + ]');
 const s=sanitizeShortcuts({nextChapter:'KeyN',prevChapter:'KeyN',toggleSettings:'',zoomIn:'bogus'});
 assert.deepEqual([s.nextChapter,s.prevChapter,s.toggleSettings,s.zoomIn],['KeyN','','','Equal']);
});
test('chapter progress measures the actual scrollable span',()=>{
 assert.equal(formatPercent3(.48275123),'48.275%');
 assert.equal(formatPercent3(4),'100.000%');assert.equal(formatPercent3(NaN),'0.000%');
 const target=calcWebtoonTargetScroll(.5,320,6300,780);
 assert.equal(target,3080);assert.equal(calcWebtoonChapterProgress(target,320,6300,780),.5);
 assert.equal(calcWebtoonTargetScroll(1,320,400,780),320);
 assert.equal(calcWebtoonChapterProgress(320,320,400,780),0);
 assert.equal(calcWebtoonChapterProgress(99999,320,6300,780),1);
});
test('source health keeps untested and reachable-empty separate',()=>{
 const catalog=['GOOD','EMPTY','BAD','NEW','BROKEN'].map(name=>({name,isBroken:name==='BROKEN'}));
 const update=(source:string,status:'ok'|'empty'|'protected'|'error')=>({source,status,count:status==='ok'?1:0,latencyMs:40});
 const health=markSourceHealth({},[update('GOOD','ok'),update('EMPTY','empty'),update('BAD','protected')],200);
 assert.equal(markSourceHealth(health,[update('GOOD','error')],199).GOOD.status,'ok');
 assert.deepEqual(filterSourcesByHealth(catalog,health,{hideUnreachable:true,hideBroken:true}).map(x=>x.name),['GOOD','EMPTY','NEW']);
 assert.deepEqual(filterSourcesByHealth(catalog,health,{onlyWorking:true}).map(x=>x.name),['GOOD']);
 assert.deepEqual(loadSourceHealth(),{});
});

import {getChapterStatusMap,loadReadChapters,markChapterRead,sanitizeReadChapters} from '../readChapters.ts';
test('read chapter state trusts only same-branch history, and current wins',()=>{
 const chapters=[{id:'2',number:2},{id:'4',number:1,branch:'B'},{id:'1',number:1},{id:'3',number:3}];
 assert.deepEqual(Object.fromEntries(getChapterStatusMap(chapters,'2',new Set(['2','3']))),{'1':'read','2':'current','3':'read','4':'unread'});
 assert.deepEqual(Object.fromEntries(getChapterStatusMap(chapters,'4',new Set(), '2')),{'1':'read','2':'unread','3':'unread','4':'current'});
});
test('read chapter storage validates IDs, preserves precision and bounds recency',()=>{
 const id='9223372036854775807';
 assert.deepEqual(sanitizeReadChapters({['TEST:'+id]:['-7','-7',3,'bad'],invalid:['1']}),{['TEST:'+id]:['-7']});
 assert.deepEqual(loadReadChapters({getItem:()=>'{'}),{});
 let m=Object.fromEntries(Array.from({length:500},(_,i)=>[`TEST:${i}`,['1']]));
 m=markChapterRead(m,'TEST',id,'-7');assert.equal(Object.keys(m).length,500);assert.equal(m['TEST:0'],undefined);
 assert.equal(markChapterRead(m,'TEST',id,'-7'),m);
 const n=markChapterRead({'TEST:1':Array.from({length:500},(_,i)=>String(i))},'TEST','1',id);
 assert.equal(n['TEST:1'].length,500);assert.equal(n['TEST:1'][0],'1');assert.equal(n['TEST:1'].at(-1),id);
});

test('preserves different genre names that share a source key',()=>{
 const tags=[{key:'series',title:'Series'},{key:'series',title:'Romance'},{key:'series',title:' Ｒｏｍａｎｃｅ '},{key:'alt',title:'Romance'},{key:'',title:'Unlisted'}];
 assert.deepEqual(dedupeTags(tags),[tags[0],tags[1],tags[3],tags[4]]);
});
test('source language scope keeps only curated language groups',()=>{
 const sources=[{name:'TRUYENQQ',locale:'vi-VN'},{name:'MANGADEX',locale:''},{name:'MANGAHERE',locale:'en'}];
 const chosen=sanitizeSourceLanguages([' VI_vn ','multi','vi',null,99,'x!']);
 assert.deepEqual(chosen,['vi']);
 assert.deepEqual(sanitizeSourceLanguages('vi'),[]);
 assert.deepEqual(sanitizeSourceLanguages(['fr','ru','vn','en_GB','us','jp','kr','cn']),['vi','en','ja','ko','zh']);
 assert.deepEqual(filterSourcesByLanguages(sources,[]),[sources[0],sources[2]]);
 assert.deepEqual(filterSourcesByLanguages(sources,chosen),sources.slice(0,1));
 assert.equal(languageLabel('multi'),'Đa ngôn ngữ');
 assert.equal(languageLabel('zh'),'Tiếng Trung');
 assert.equal(languageLabel('en','en'),'English');
 assert.equal(sourceLanguageOptions(sources,[],'ja').length,5);
 assert.equal(sourceSearchText('Đọc Truyện'),'doc truyen');
 const multiAll=[{locale:'vi'},{locale:'es'},{locale:'es'},{locale:'ja'},{locale:'multi'},{locale:'pt'}];
 const opts=allLanguageOptions(multiAll,'en');
 assert.equal(opts[0].code,'vi');
 assert.equal(opts[1].code,'ja');
 assert.ok(opts.some(o=>o.code==='es'&&o.total===2));
 assert.ok(opts.some(o=>o.code==='multi'&&o.total===1));
 assert.ok(opts.some(o=>o.code==='pt'&&o.total===1));
});

test('i18n supports all 5 priority languages with complete translation keys',()=>{
 assert.deepEqual(APP_LANGUAGES.map(l=>l.code),['vi','en','ja','ko','zh']);
 assert.equal(sanitizeAppLanguage('vn'),'vi');
 assert.equal(sanitizeAppLanguage('en-US'),'en');
 assert.equal(sanitizeAppLanguage('jp'),'ja');
 assert.equal(sanitizeAppLanguage('kr'),'ko');
 assert.equal(sanitizeAppLanguage('zh-TW'),'zh');
 assert.equal(sanitizeAppLanguage('fr'),'vi');
 const baseKeys=Object.keys(STRINGS.vi).sort();
 for(const lang of ['en','ja','ko','zh'] as const){
  assert.deepEqual(Object.keys(STRINGS[lang]).sort(),baseKeys,`key mismatch in ${lang}`);
  for(const key of baseKeys){
   assert.ok(String(STRINGS[lang][key as keyof typeof STRINGS.vi]).trim().length>0,`empty string for ${lang}.${key}`);
  }
 }
 assert.equal(translate('en','onboarding.selectedCount',{count:4}),'4 selected');
});

import {countKey,filterByChapterCount,parseMinChapters} from '../chapterFilter.ts';
test('chapter counts distinguish known zero, unavailable and signed IDs from each source',()=>{
 const entries=[{title:'Same',source:'A',id:'-9007199254740999',url:'',publicUrl:''},{title:'Other',source:'B',id:'-9007199254740999',url:'',publicUrl:''},{title:'Zero',source:'A',id:'2',url:'',publicUrl:'',chaptersCount:0},{title:'Missing',source:'A',id:'3',url:'',publicUrl:''},{title:'Failed',source:'A',id:'4',url:'',publicUrl:''}];
 const counts={[countKey(entries[0])]:75,[countKey(entries[1])]:150};
 const result=filterByChapterCount(entries,counts,50,true,new Set([countKey(entries[4])]));
 assert.deepEqual(result.items.map(m=>m.title),['Other','Same']);
 assert.deepEqual([result.checked,result.matched,result.excluded,result.pending,result.unavailable],[3,2,1,1,1]);
 assert.deepEqual(filterByChapterCount(entries,counts,0,true).items.map(m=>m.title),['Other','Same','Zero','Missing','Failed']);
 assert.equal(parseMinChapters('-3'),0);assert.equal(parseMinChapters('18.5'),18);assert.equal(parseMinChapters('1e9'),100000);
});


test('reader issues one prioritized page request at a time and skips stale work',async()=>{
 const {createPageScheduler}=await import('../pageScheduler.ts');
 const queue=createPageScheduler<string>();
 const starts:string[]=[];
 let release!:()=>void,active=0,peak=0,live=true;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 const fetch=(label:string,wait=Promise.resolve())=>async()=>{
  starts.push(label);peak=Math.max(peak,++active);
  try{await wait;return label;}finally{active--;}
 };
 const ahead=queue.run(4,fetch('ahead'));
 const current=queue.run(0,fetch('current',gate));
 const stale=queue.run(1,fetch('stale'),()=>live);
 const near=queue.run(2,fetch('near'));
 try{
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.deepEqual(starts,['current']);
 }finally{live=false;release();}
 assert.deepEqual(await Promise.all([current,stale,near,ahead]),['current',undefined,'near','ahead']);
 assert.deepEqual(starts,['current','near','ahead']);
 assert.equal(peak,1);
});

test('CoverCache tracks binary blob byte cost, evicts LRU and revokes blob URLs',()=>{
 const revoked:string[]=[];
 const cache=new CoverCache({revoke:u=>revoked.push(u),maxEntries:2,maxBytes:100});
 cache.set('a',{url:'blob:1',byteLength:40,isBlobUrl:true});
 cache.set('b',{url:'blob:2',byteLength:40,isBlobUrl:true});
 assert.equal(cache.get('a'),'blob:1'); // 'a' becomes MRU, 'b' becomes LRU
 cache.set('c',{url:'blob:3',byteLength:40,isBlobUrl:true}); // evicts 'b'
 assert.equal(cache.get('b'),undefined);
 assert.deepEqual(revoked,['blob:2']);
 cache.set('a',{url:'blob:4',byteLength:30,isBlobUrl:true}); // overwrites 'a'
 assert.deepEqual(revoked,['blob:2','blob:1']);
});

test('sortAlternativesClient supports Android BEST_MATCH, MOST_CHAPTERS and CLOSEST_CHAPTER_COUNT',()=>{
 const items=[
  {id:'1',matchScore:0.92,chaptersCount:18,coverMatch:false},
  {id:'2',matchScore:0.89,chaptersCount:55,coverMatch:true},
  {id:'3',matchScore:0.85,chaptersCount:20,coverMatch:false},
 ];
 assert.equal(sortAlternativesClient(items,'BEST_MATCH')[0].id,'2');
 assert.equal(sortAlternativesClient(items,'MOST_CHAPTERS')[0].id,'2');
 assert.equal(sortAlternativesClient(items,'CLOSEST_CHAPTER_COUNT',19)[0].id,'1');
});

import {buildLocalSuggestions,normalizeSearchSuggestPayload,recordRecentQuery,removeRecentQuery,loadRecentQueries} from '../searchSuggestions.ts';
test('buildLocalSuggestions matches titles, altTitles, tags, deduplicates local items and filters sources',()=>{
 const localItems=[
  {id:'1',source:'TRUYENQQ',title:'Harem Thời Kim Tiền',altTitles:['Gold Time'],authors:['Tác giả A'],tags:[{key:'t1',title:'Harem'}],url:'',publicUrl:''},
  {id:'1',source:'TRUYENQQ',title:'Harem Thời Kim Tiền',url:'',publicUrl:''},
  {id:'2',source:'NHATTRUYENVN',title:'Wistoria',altTitles:['Gậy và Kiếm'],tags:[{key:'t2',title:'Fantasy'}],url:'',publicUrl:''},
 ];
 const sources=[
  {name:'TRUYENQQ',title:'TruyenQQ',locale:'vi',contentType:'MANGA',isBroken:false},
  {name:'MEHENTAIVN',title:'MeHentaiVN',locale:'vi',contentType:'HENTAI',isBroken:false},
 ];
 const byTitle=buildLocalSuggestions('harem',localItems,sources);
 assert.equal(byTitle.localManga.length,1);
 assert.equal(byTitle.localManga[0].id,'1');
 assert.equal(byTitle.matchingTags.map(t=>t.tag.title).join(','),'Harem');
 const byAlt=buildLocalSuggestions('gậy',localItems,sources);
 assert.equal(byAlt.localManga.map(m=>m.id).join(','),'2');
 const bySource=buildLocalSuggestions('mehentai',localItems,sources);
 assert.equal(bySource.matchingSources.map(s=>s.name).join(','),'MEHENTAIVN');
 assert.deepEqual(buildLocalSuggestions('   ',localItems,sources),{localManga:[],matchingSources:[],matchingTags:[]});

 const qStore=new Map<string,string>();
 const qStorage={getItem:(k:string)=>qStore.get(k)??null,setItem:(k:string,v:string)=>{qStore.set(k,v);}};
 assert.deepEqual(recordRecentQuery('harem',qStorage),['harem']);
 assert.deepEqual(recordRecentQuery('Love Quest',qStorage),['Love Quest','harem']);
 assert.deepEqual(recordRecentQuery('HAREM',qStorage),['HAREM','Love Quest']);
 assert.deepEqual(removeRecentQuery('love quest',qStorage),['HAREM']);
 assert.deepEqual(loadRecentQueries(qStorage),['HAREM']);
});

test('normalizeSearchSuggestPayload unwraps wrapped bridge objects and ignores malformed inputs',()=>{
 const item={id:'42',source:'TRUYENQQ',title:'Love Sample',url:'',publicUrl:''};
 assert.deepEqual(normalizeSearchSuggestPayload({items:[item]}),[item]);
 assert.deepEqual(normalizeSearchSuggestPayload([item]),[item]);
 assert.deepEqual(normalizeSearchSuggestPayload({}),[]);
 assert.deepEqual(normalizeSearchSuggestPayload(null),[]);
 assert.deepEqual(normalizeSearchSuggestPayload({items:null}),[]);
});

import {computeReleaseVelocity,pickDragAxis,stepMomentum} from '../dragScroll.ts';
import {loadCachedChapterCounts,saveCachedChapterCounts} from '../chapterFilter.ts';
import {createChapterCountQueue} from '../chapterCountQueue.ts';
test('pickDragAxis respects deadzone and nested horizontal/vertical disambiguation',()=>{
 assert.equal(pickDragAxis(2,3,true,true,false),null);
 assert.equal(pickDragAxis(12,4,true,true,false),'x');
 assert.equal(pickDragAxis(4,12,true,true,false),'y');
 assert.equal(pickDragAxis(10,12,true,true,true),'xy');
 assert.equal(pickDragAxis(2,14,false,true,false),'y');
});

test('stepMomentum matches coast distance across 60Hz and 120Hz and computeReleaseVelocity zeroes stale pauses',()=>{
 const totalDistance=(dtMs:number)=>{
  let vx=0,vy=-1.8,dist=0;
  for(let i=0;i<300;i++){
   const s=stepMomentum(vx,vy,dtMs);
   dist+=Math.hypot(s.dx,s.dy);vx=s.vx;vy=s.vy;
   if(s.done)break;
  }
  return dist;
 };
 const d60=totalDistance(1000/60),d120=totalDistance(1000/120);
 assert.ok(Math.abs(d60-d120)/d60<0.02,`60Hz (${d60}) vs 120Hz (${d120}) mismatch`);
 assert.deepEqual(computeReleaseVelocity([{x:0,y:100,t:0},{x:0,y:20,t:20}],120),{vx:0,vy:0});
 const active=computeReleaseVelocity([{x:0,y:120,t:40},{x:0,y:80,t:60},{x:0,y:40,t:80}],95);
 assert.equal(active.vx,0);
 assert.ok(active.vy<-1.5&&active.vy>-2.5,`unexpected release velocity: ${active.vy}`);
});

test('chapter count persistent cache filters corrupt entries and queue resolves + retries busy batches',async()=>{
 const store=new Map<string,string>();
 const storage={getItem:(k:string)=>store.get(k)??null,setItem:(k:string,v:string)=>{store.set(k,v);}};
 saveCachedChapterCounts({'TRUYENQQ:1':42,'badkey':9,'A:neg':-1},storage);
 assert.deepEqual(loadCachedChapterCounts(storage),{'TRUYENQQ:1':42});

 let calls=0;
 const updates:Record<string,number>[]=[];
 const queue=createChapterCountQueue({
  debounceMs:5,
  batchGapMs:5,
  busyRetryMs:15,
  resolve:async m=>({mangaHandle:`handle-${m.id}`}),
  chapterCounts:async handles=>{
   calls++;
   if(calls===1)throw new Error('chapter_count_busy (HTTP 503)');
   return {items:handles.map(h=>({id:h.replace('handle-',''),mangaHandle:h,status:'ok' as const,chaptersCount:99}))};
  },
  onCounts:p=>updates.push(p),
 });
 queue.enqueue({id:'10',source:'TRUYENQQ',title:'Saved Manga',url:'/m/10',publicUrl:'https://example.com/10'});
 queue.enqueue({id:'10',source:'TRUYENQQ',title:'Saved Manga',url:'/m/10',publicUrl:'https://example.com/10'});
 queue.enqueue({id:'11',source:'MANGAHERE',title:'Already Known',url:'/m/11',publicUrl:'',chaptersCount:12});
 await new Promise(r=>setTimeout(r,120));
 queue.dispose();
 assert.equal(calls,2);
 assert.deepEqual(updates,[{'TRUYENQQ:10':99}]);
});

test('normalizeGridColumns defaults to 3 and clamps user choices into [2, 8]',()=>{
 assert.equal(normalizeGridColumns(undefined),3);
 assert.equal(normalizeGridColumns(null),3);
 assert.equal(normalizeGridColumns(Number.NaN),3);
 assert.equal(normalizeGridColumns('abc'),3);
 assert.equal(normalizeGridColumns(1),2);
 assert.equal(normalizeGridColumns(12),8);
  assert.equal(normalizeGridColumns(3.6),4);
 assert.equal(normalizeGridColumns('5'),5);
});
test('preserves parent detail underneath find-similar global search stack',()=>{
 let nav=navigation(initialNavigation,{type:'OPEN_DETAIL',originTab:'history',seed:{id:'1',source:'MEHENTAIVN',title:'Book A'},originScrollTop:120});
 assert.equal(nav.parents.length,0);
 assert.equal(nav.detail?.seed.id,'1');
 nav=navigation(nav,{type:'PUSH_DETAIL',seed:{id:'2',source:'HENTAIVN',title:'Book B'}});
 assert.equal(nav.parents.length,1);
 assert.equal(nav.parents[0].seed.id,'1');
 assert.equal(nav.detail?.seed.id,'2');
 nav=navigation(nav,{type:'CLOSE_DETAIL'});
 assert.equal(nav.parents.length,0);
 assert.equal(nav.detail?.seed.id,'1');
});
test('computes 2-page lookahead prefetch targets cleanly across pages and short viewports',()=>{
 assert.equal(computeInfinitePrefetchTarget({loadedPages:1,scrollTop:0,viewportHeight:800,scrollHeight:2350,gridTop:100,gridHeight:2200}),1);
 assert.equal(computeInfinitePrefetchTarget({loadedPages:1,scrollTop:320,viewportHeight:800,scrollHeight:2350,gridTop:100,gridHeight:2200}),3);
 assert.equal(computeInfinitePrefetchTarget({loadedPages:3,scrollTop:1550,viewportHeight:800,scrollHeight:6750,gridTop:100,gridHeight:6600}),4);
 assert.equal(computeInfinitePrefetchTarget({loadedPages:4,scrollTop:3750,viewportHeight:800,scrollHeight:8950,gridTop:100,gridHeight:8800}),5);
 assert.equal(computeInfinitePrefetchTarget({loadedPages:1,scrollTop:0,viewportHeight:900,scrollHeight:980,gridTop:60,gridHeight:800}),3);
});
test('dispatches right-click back stack by priority, LIFO order, and editable-input guard',()=>{
 const log:string[]=[];
 const offRoot=registerBackHandler(10,()=>{log.push('root');});
 const offDetail1=registerBackHandler(60,()=>{log.push('detail-1');});
 const offDetail2=registerBackHandler(60,()=>{log.push('detail-2');});
 const offSkip=registerBackHandler(100,()=>{log.push('skip');return false;});
 assert.equal(dispatchBackNavigation(),true);
 assert.deepEqual(log,['skip','detail-2']);
 offSkip();
 offDetail2();
 assert.equal(dispatchBackNavigation(),true);
 assert.deepEqual(log,['skip','detail-2','detail-1']);
 offDetail1();
 assert.equal(dispatchBackNavigation(),true);
 assert.deepEqual(log,['skip','detail-2','detail-1','root']);
 offRoot();
 assert.equal(dispatchBackNavigation(),false);
 assert.equal(isEditableContextTarget({tagName:'INPUT',type:'search'}),true);
 assert.equal(isEditableContextTarget({tagName:'INPUT',type:'checkbox'}),false);
 assert.equal(isEditableContextTarget({tagName:'TEXTAREA'}),true);
 assert.equal(isEditableContextTarget({tagName:'BUTTON'}),false);
});
test('planMangaMigration maps reading progress, bookmarks and read chapters across sources like Android',()=>{
  const oldChapters=[
    {id:'100',title:'Chương 1',chapterHandle:'oh1',number:1},
    {id:'101',title:'Chương 12.5',chapterHandle:'oh2',number:12.5},
    {id:'102',title:'Chương 20',chapterHandle:'oh3',number:20},
  ];
  const newChapters=[
    {id:'900',title:'Chapter 1',chapterHandle:'nh1',number:1},
    {id:'901',title:'Ch. 5',chapterHandle:'nh2',number:5},
    {id:'902',title:'Extra 12.5',chapterHandle:'nh3',number:12.5},
    {id:'903',title:'Chapter 20',chapterHandle:'nh4',number:20},
  ];
  const plan=planMangaMigration({
    oldChapters,
    newChapters,
    history:{chapterId:'101',page:7,scroll:420,percent:0.65},
    bookmarks:[{chapter_id:'100'},{chapter_id:'101'}],
    oldReadChapterIds:['102'],
  });
  assert.equal(plan.dbMigration.chapterId,'902');
  assert.equal(plan.dbMigration.page,7);
  assert.equal(plan.dbMigration.scroll,420);
  assert.equal(plan.dbMigration.chapters,4);
  assert.deepEqual(plan.dbMigration.bookmarkChapterMap,{'100':'900','101':'902'});
  assert.deepEqual(plan.readChapterIds,['900','901','903']);

  const noNumTarget=[
    {id:'500',title:'Tập 1: Mở đầu',chapterHandle:'th1'},
    {id:'501',title:'Tập 2',chapterHandle:'th2'},
    {id:'502',title:'Tập 3',chapterHandle:'th3'},
  ];
  const byTitle=planMangaMigration({
    oldChapters:[{id:'1',title:'Chương 2: Tiếp theo',chapterHandle:'o1'}],
    newChapters:noNumTarget,
    history:{chapterId:'1',page:2,scroll:0,percent:0.2},
  });
  assert.equal(byTitle.dbMigration.chapterId,'501');

  const brokenOld=planMangaMigration({
    oldChapters:[],
    newChapters:noNumTarget,
    history:{chapterId:'9999',page:4,scroll:110,percent:1},
  });
  assert.equal(brokenOld.dbMigration.chapterId,'502');
  assert.equal(brokenOld.dbMigration.page,4);
  assert.equal(brokenOld.dbMigration.scroll,110);

  assert.throws(()=>planMangaMigration({oldChapters,newChapters:[]}));
});

test('PagesCache caches non-empty responses for TTL, coalesces in-flight calls and exposes peek',async()=>{
  let calls=0;
  const gate=Promise.withResolvers<{id:string;pageHandle:string}[]>();
  const cache=new PagesCache<{id:string;pageHandle:string}>({ttlMs:60_000,maxEntries:2});
  assert.equal(cache.peek('ch-1'),undefined);
  const loader=()=>{calls++;return gate.promise;};
  const p1=cache.getOrLoad('ch-1',loader);
  const p2=cache.getOrLoad('ch-1',loader);
  assert.equal(calls,1);
  gate.resolve([{id:'1',pageHandle:'p1'}]);
  const [r1,r2]=await Promise.all([p1,p2]);
  assert.deepEqual(r1,[{id:'1',pageHandle:'p1'}]);
  assert.equal(r2,r1);
  assert.deepEqual(cache.peek('ch-1'),r1);
  const r3=await cache.getOrLoad('ch-1',loader);
  assert.equal(r3,r1);
  assert.equal(calls,1);
  assert.equal(cache.peek('ch-1',Date.now()+120_000),undefined);
  await cache.getOrLoad('ch-2',async()=>[{id:'2',pageHandle:'p2'}]);
  assert.equal(cache.peek('ch-2')?.[0]?.pageHandle,'p2');
  cache.delete('ch-2');
  assert.equal(cache.peek('ch-2'),undefined);
  await cache.getOrLoad('ch-3',async()=>[{id:'3',pageHandle:'p3'}]);
  cache.clear();
  assert.equal(cache.peek('ch-3'),undefined);
});

import type {AppUpdateInfo,AppUpdateProgress,ReaderSettings} from '../types.ts';
test('PrewarmedPageCache transfers ownership on take and revokes blob URLs on LRU/TTL eviction',()=>{
  const revoked:string[]=[];
  const cache=new PrewarmedPageCache<{dataUrl?:string;isBlobUrl?:boolean}>({
    maxEntries:2,
    maxBytes:100,
    ttlMs:1000,
    revoke:p=>{if(p.isBlobUrl&&p.dataUrl)revoked.push(p.dataUrl);},
  });
  const imgA={src:'blob:p1'};
  cache.set('a',{dataUrl:'blob:p1',isBlobUrl:true},40,imgA,100);
  cache.set('b',{dataUrl:'blob:p2',isBlobUrl:true},40,undefined,100);
  cache.set('c',{dataUrl:'blob:p3',isBlobUrl:true},40,undefined,100); // evicts 'a'
  assert.deepEqual(revoked,['blob:p1']);
  assert.equal(imgA.src,'');
  const taken=cache.take('b',200);
  assert.equal(taken?.dataUrl,'blob:p2');
  assert.deepEqual(revoked,['blob:p1']); // ownership transferred, not revoked
  assert.equal(cache.take('b',200),undefined);
  assert.equal(cache.take('c',1500),undefined); // expired at 1500 (> 1100)
  assert.deepEqual(revoked,['blob:p1','blob:p3']);
});

test('updater contract types include AppUpdateInfo, AppUpdateProgress and ReaderSettings update fields',()=>{
  const info:AppUpdateInfo={
    currentVersion:'0.63.0',
    latestVersion:'0.64.0',
    tagName:'v0.64.0',
    releaseName:'Kotatsu Desktop v0.64.0',
    changelog:'## Changes\n- Added feature',
    publishedAt:'2026-12-07T15:00:00Z',
    releaseUrl:'https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.64.0',
    hasUpdate:true,
    isPortable:false,
    assetName:'KotatsuDesktop-Setup-v64.exe',
    downloadUrl:'https://github.com/maxleverup/kotatsu-desktop/releases/download/v0.64.0/KotatsuDesktop-Setup-v64.exe',
    assetSize:80_000_000,
    expectedSha256:'0'.repeat(64),
  };
  const progress:AppUpdateProgress={downloaded:50,total:100,percent:50,status:'downloading'};
  const updateFields:Pick<ReaderSettings,'auto_check_updates'|'skipped_update_version'>={
    auto_check_updates:true,
    skipped_update_version:'',
  };
  assert.equal(info.hasUpdate,true);
  assert.equal(progress.status,'downloading');
  assert.equal(updateFields.auto_check_updates,true);
});

import {RelatedCache} from '../utils.ts';
test('RelatedCache caches non-empty responses, coalesces concurrent requests and filters excludes',async()=>{
  let calls=0;
  const gate=Promise.withResolvers<{strategy:string;searchedSources:number;items:{id:string;title:string;source:string}[]}>();
  const cache=new RelatedCache<{strategy:string;searchedSources:number;items:{id:string;title:string;source:string}[]}>({ttlMs:60_000,maxEntries:2});
  const req={source:'TRUYENQQ',url:'/m/1',title:'Test Manga',locale:'vi',mangaHandle:'h-1'};
  assert.equal(cache.peek(req),undefined);
  const loader=()=>{calls++;return gate.promise;};
  const p1=cache.getOrLoad(req,loader);
  const p2=cache.getOrLoad({...req,excludeKeys:['TRUYENQQ:2']},loader);
  assert.equal(calls,1);
  gate.resolve({
    strategy:'related',
    searchedSources:1,
    items:[
      {id:'2',title:'Two',source:'TRUYENQQ'},
      {id:'3',title:'Three',source:'OTRUYEN'},
    ],
  });
  const [r1,r2]=await Promise.all([p1,p2]);
  assert.equal(r1.items.length,2);
  assert.deepEqual(r2.items.map(i=>i.id),['3']);
  assert.equal(cache.peek(req)?.items.length,2);
  assert.deepEqual(cache.peek({...req,excludeKeys:['OTRUYEN:3']})?.items.map(i=>i.id),['2']);
  const r3=await cache.getOrLoad(req,loader);
  assert.equal(r3.items.length,2);
  assert.equal(calls,1);
});
