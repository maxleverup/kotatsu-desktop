// src/components/OnboardingModal.tsx — React / first-run language & source setup / WebView2
import {useEffect,useMemo,useState} from 'react';
import {Check,ChevronLeft,ChevronRight,Search,Sparkles,X} from 'lucide-react';
import type {Source} from '../api';
import {useI18n} from '../i18n';
import {APP_LANGUAGES,RECOMMENDED_SOURCES_BY_LANG,type AppLanguage} from '../i18nData';
import {CURATED_LANGUAGES,filterSourcesByLanguages,languageLabel,sourceLanguage,sourceSearchText} from '../sourceLanguages';
import {SourceFavicon} from './SourceFavicon';
import {LanguageFlag} from './LanguageFlag';

type Props={
 open:boolean;
 isFirstRun:boolean;
 sources:Source[];
 initialAppLang:AppLanguage;
 initialSourceLangs:string[];
 initialEnabledSources:string[];
 onPreviewLanguage:(lang:AppLanguage)=>void;
 onComplete:(choice:{appLanguage:AppLanguage;sourceLanguages:string[];enabledSources:string[]})=>Promise<void>;
 onSkip:(appLanguage:AppLanguage)=>void;
};

const ADULT_TYPES=new Set(['HENTAI','DOUJINSHI','ARTIST_CG','GAME_CG']);
const TYPE_FILTERS=[
 {id:'',key:'onboarding.allTypes'},
 {id:'MANGA',label:'Manga'},
 {id:'MANHWA',label:'Manhwa'},
 {id:'MANHUA',label:'Manhua'},
 {id:'COMICS',label:'Comics'},
] as const;

function recommendedForLanguages(sources:Source[],langs:string[],includeAdult:boolean):string[]{
 const wantedLangs=langs.length?langs:[...CURATED_LANGUAGES];
 const valid=new Map(
  sources.filter(s=>!s.isBroken&&(includeAdult||!ADULT_TYPES.has(s.contentType))).map(s=>[s.name,s])
 );
 const picked=new Set<string>();
 for(const l of wantedLangs){
  const list=RECOMMENDED_SOURCES_BY_LANG[l as AppLanguage]??[];
  let addedForLang=0;
  for(const name of list){
   if(valid.has(name)){picked.add(name);addedForLang++;}
  }
  if(addedForLang===0){
   for(const s of valid.values()){
    if(sourceLanguage(s.locale)===l){
     picked.add(s.name);
     if(++addedForLang>=4)break;
    }
   }
  }
 }
 return [...picked];
}

export function OnboardingModal({
 open,isFirstRun,sources,initialAppLang,initialSourceLangs,initialEnabledSources,
 onPreviewLanguage,onComplete,onSkip,
}:Props){
 const {t}=useI18n();
 const [step,setStep]=useState<1|2>(1);
 const [appLang,setAppLang]=useState<AppLanguage>(initialAppLang);
 const [sourceLangs,setSourceLangs]=useState<string[]>(()=>initialSourceLangs.length?initialSourceLangs:(initialEnabledSources.length?[]:[initialAppLang]));
 const [touchedSourceLangs,setTouchedSourceLangs]=useState(()=>initialSourceLangs.length>0);
 const [selectedSources,setSelectedSources]=useState<string[]>(initialEnabledSources);
 const [touchedSources,setTouchedSources]=useState(()=>initialEnabledSources.length>0);
 const [query,setQuery]=useState('');
 const [typeFilter,setTypeFilter]=useState('');
 const [includeAdult,setIncludeAdult]=useState(false);
 const [saving,setSaving]=useState(false);

 useEffect(()=>{
  if(!open)return;
  setStep(1);
  setAppLang(initialAppLang);
  setSourceLangs(initialSourceLangs.length?initialSourceLangs:(initialEnabledSources.length?[]:[initialAppLang]));
  setTouchedSourceLangs(initialSourceLangs.length>0);
  setSelectedSources(initialEnabledSources);
  setTouchedSources(initialEnabledSources.length>0);
  setQuery('');
  setTypeFilter('');
  setIncludeAdult(false);
  setSaving(false);
 },[open]);

 useEffect(()=>{
  if(!open||isFirstRun)return;
  const onKey=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!saving){e.preventDefault();e.stopImmediatePropagation();onSkip(appLang);}};
  window.addEventListener('keydown',onKey,true);
  return()=>window.removeEventListener('keydown',onKey,true);
 },[open,isFirstRun,saving,onSkip,appLang]);

 const countsByLang=useMemo(()=>{
  const map=new Map<string,number>(CURATED_LANGUAGES.map(c=>[c,0]));
  for(const s of sources){
   if(s.isBroken)continue;
   const c=sourceLanguage(s.locale);
   if(map.has(c))map.set(c,(map.get(c)??0)+1);
  }
  return map;
 },[sources]);

 const scopedSources=useMemo(()=>{
  const q=sourceSearchText(query).trim();
  const base=filterSourcesByLanguages(sources,sourceLangs)
   .filter(s=>!s.isBroken&&(includeAdult||!ADULT_TYPES.has(s.contentType))&&(!typeFilter||s.contentType===typeFilter)&&(!q||sourceSearchText(`${s.title} ${s.name}`).includes(q)));
  const recSet=new Set(CURATED_LANGUAGES.flatMap(l=>RECOMMENDED_SOURCES_BY_LANG[l as AppLanguage]??[]));
  return [...base].sort((a,b)=>Number(recSet.has(b.name))-Number(recSet.has(a.name))||a.title.localeCompare(b.title,appLang));
 },[sources,sourceLangs,includeAdult,typeFilter,query,appLang]);

 const selectedSet=useMemo(()=>new Set(selectedSources),[selectedSources]);

 if(!open)return null;

 const pickAppLanguage=(code:AppLanguage)=>{
  setAppLang(code);
  onPreviewLanguage(code);
  if(!touchedSourceLangs&&initialEnabledSources.length===0){
   setSourceLangs([code]);
  }
 };

 const toggleSourceLang=(code:string)=>{
  setTouchedSourceLangs(true);
  setSourceLangs(prev=>prev.includes(code)?prev.filter(x=>x!==code):[...prev,code]);
 };

 const goStep2=()=>{
  if(!touchedSources){
   const recs=recommendedForLanguages(sources,sourceLangs,includeAdult);
   if(recs.length)setSelectedSources(recs);
  }
  setStep(2);
 };

 const toggleSource=(name:string)=>{
  setTouchedSources(true);
  setSelectedSources(prev=>prev.includes(name)?prev.filter(x=>x!==name):[...prev,name]);
 };

 const pickRecommended=()=>{
  setTouchedSources(true);
  const recs=recommendedForLanguages(sources,sourceLangs,includeAdult);
  setSelectedSources(prev=>[...new Set([...prev,...recs])]);
 };

 const selectAllVisible=()=>{
  setTouchedSources(true);
  setSelectedSources(prev=>[...new Set([...prev,...scopedSources.map(s=>s.name)])]);
 };

 const clearSelection=()=>{
  setTouchedSources(true);
  setSelectedSources([]);
 };

 const finish=async()=>{
  setSaving(true);
  try{
   await onComplete({appLanguage:appLang,sourceLanguages:sourceLangs,enabledSources:selectedSources});
  }finally{
   setSaving(false);
  }
 };

 return <div className="onboarding-backdrop" role="presentation">
  <section className="onboarding-modal" role="dialog" aria-modal="true" aria-labelledby="onboarding-title">
   <header className="onboarding-head">
    <div className="onboarding-head-copy">
     <h2 id="onboarding-title">{t('onboarding.title')}</h2>
     <p className="muted">{t('onboarding.subtitle')}</p>
    </div>
    {!isFirstRun&&<button type="button" className="icon-button" aria-label={t('common.close')} disabled={saving} onClick={()=>onSkip(appLang)}><X size={18} aria-hidden="true"/></button>}
   </header>

   <div className="onboarding-steps" role="tablist" aria-label={t('onboarding.title')}>
    <button type="button" role="tab" className="onboarding-step-pill" aria-selected={step===1} onClick={()=>setStep(1)}>{t('onboarding.step1')}</button>
    <button type="button" role="tab" className="onboarding-step-pill" aria-selected={step===2} onClick={goStep2}>{t('onboarding.step2')}</button>
   </div>

   {step===1?<div className="onboarding-body">
    <section className="onboarding-section">
     <h3>{t('onboarding.appLanguage')}</h3>
     <p className="muted onboarding-hint">{t('onboarding.appLanguageHint')}</p>
     <div className="onboarding-lang-grid" role="radiogroup" aria-label={t('onboarding.appLanguage')}>
      {APP_LANGUAGES.map(item=><button key={item.code} type="button" className="onboarding-lang-card" role="radio" aria-checked={appLang===item.code} onClick={()=>pickAppLanguage(item.code)}>
       <LanguageFlag locale={item.code} className="onboarding-flag"/>
       <span><strong>{item.nativeName}</strong><small>{item.subtitle}</small></span>
       {appLang===item.code&&<Check size={16} className="onboarding-check" aria-hidden="true"/>}
      </button>)}
     </div>
    </section>

    <section className="onboarding-section">
     <h3>{t('onboarding.sourceLanguages')}</h3>
     <p className="muted onboarding-hint">{t('onboarding.sourceLanguagesHint')}</p>
     <div className="onboarding-chip-wrap" role="group" aria-label={t('onboarding.sourceLanguages')}>
      {CURATED_LANGUAGES.map(code=>{
       const active=sourceLangs.includes(code);
       const cnt=countsByLang.get(code)??0;
       return <button key={code} type="button" className="quick-chip onboarding-lang-chip" aria-pressed={active} onClick={()=>toggleSourceLang(code)}>
        <LanguageFlag locale={code}/>
        <span>{languageLabel(code,appLang)}</span>
        <small className="muted">({cnt})</small>
       </button>;
      })}
     </div>
    </section>
   </div>:<div className="onboarding-body">
    <section className="onboarding-section">
     <div className="onboarding-source-head">
      <div><h3>{t('onboarding.selectSources')}</h3><p className="muted onboarding-hint">{t('onboarding.selectSourcesHint')}</p></div>
      <span className="onboarding-count-pill">{t('onboarding.selectedCount',{count:selectedSources.length})}</span>
     </div>
     <div className="onboarding-toolbar">
      <div className="onboarding-search">
       <Search size={15} aria-hidden="true"/>
       <input type="search" aria-label={t('onboarding.searchSources')} placeholder={t('onboarding.searchSources')} value={query} onChange={e=>setQuery(e.target.value)} maxLength={120}/>
       {!!query&&<button type="button" className="icon-button" aria-label={t('common.clear')} onClick={()=>setQuery('')}><X size={14} aria-hidden="true"/></button>}
      </div>
      <div className="onboarding-quick-actions">
       <button type="button" className="quick-chip" onClick={pickRecommended}><Sparkles size={13} aria-hidden="true"/>{t('onboarding.pickRecommended')}</button>
       <button type="button" className="quick-chip" onClick={selectAllVisible}>{t('onboarding.selectAll')}</button>
       {selectedSources.length>0&&<button type="button" className="quick-chip" onClick={clearSelection}>{t('onboarding.clearAll')}</button>}
      </div>
     </div>
     <div className="onboarding-chip-wrap">
      {TYPE_FILTERS.map(f=>{
       const label='key' in f?t(f.key):f.label;
       return <button key={f.id||'all'} type="button" className="quick-chip" aria-pressed={typeFilter===f.id} onClick={()=>setTypeFilter(f.id)}>{label}</button>;
      })}
      <button type="button" className="quick-chip" aria-pressed={includeAdult} onClick={()=>setIncludeAdult(v=>!v)}>{t('onboarding.includeAdult')}</button>
     </div>
     {scopedSources.length?<ul className="onboarding-source-grid" aria-label={t('onboarding.selectSources')}>
      {scopedSources.map(s=>{
       const checked=selectedSet.has(s.name);
       return <li key={s.name}><button type="button" className="onboarding-source-card" aria-pressed={checked} onClick={()=>toggleSource(s.name)}>
        <SourceFavicon source={s.name} title={s.title} size="md"/>
        <span className="onboarding-source-meta"><strong>{s.title}</strong><small><LanguageFlag locale={s.locale}/> {s.contentType}</small></span>
        <span className="onboarding-source-check">{checked&&<Check size={15} aria-hidden="true"/>}</span>
       </button></li>;
      })}
     </ul>:<p className="muted onboarding-empty">{t('onboarding.noMatchingSources')}</p>}
    </section>
   </div>}

   <footer className="onboarding-foot">
    {step===1?<>
     <button type="button" disabled={saving} onClick={()=>onSkip(appLang)}>{t('onboarding.skip')}</button>
     <button type="button" className="primary" disabled={saving} onClick={goStep2}>{t('onboarding.next')}<ChevronRight size={16} aria-hidden="true"/></button>
    </>:<>
     <button type="button" disabled={saving} onClick={()=>setStep(1)}><ChevronLeft size={16} aria-hidden="true"/>{t('onboarding.back')}</button>
     <button type="button" className="primary" disabled={saving} onClick={()=>void finish()}>{saving?t('onboarding.saving'):t('onboarding.finish')}</button>
    </>}
   </footer>
  </section>
 </div>;
}
