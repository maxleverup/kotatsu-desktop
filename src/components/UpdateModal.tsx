// src/components/UpdateModal.tsx — TypeScript / React Update Changelog Modal / WebView2
import {useEffect,useMemo,useState,type ReactNode} from 'react';
import {listen} from '@tauri-apps/api/event';
import {AlertCircle,ArrowRight,Calendar,CheckCircle2,Download,ExternalLink,Package,Sparkles,X} from 'lucide-react';
import {api} from '../api';
import {useBackHandler} from '../backNavigation';
import {useI18n} from '../i18n';
import type {AppLanguage} from '../i18nData';
import type {AppUpdateInfo,AppUpdateProgress} from '../types';

type Props={
 open:boolean;
 info:AppUpdateInfo|null;
 onClose:()=>void;
 onSkipVersion:(version:string)=>void;
 onPortableSaved?:(path:string)=>void;
};

const DATE_LOCALES:Record<AppLanguage,string>={
 vi:'vi-VN',
 en:'en-US',
 ja:'ja-JP',
 ko:'ko-KR',
 zh:'zh-CN',
};

function formatBytes(bytes:number|null|undefined):string{
 if(typeof bytes!=='number'||!Number.isFinite(bytes)||bytes<=0)return '';
 const mb=bytes/(1024*1024);
 if(mb>=1)return `${mb.toFixed(1)} MB`;
 return `${Math.max(1,Math.round(bytes/1024))} KB`;
}

function formatPublishedDate(iso:string|null,lang:AppLanguage):string{
 if(!iso)return '';
 const date=new Date(iso);
 if(Number.isNaN(date.getTime()))return '';
 try{
  return new Intl.DateTimeFormat(DATE_LOCALES[lang]??'en-US',{dateStyle:'medium'}).format(date);
 }catch{
  return date.toISOString().slice(0,10);
 }
}

function renderInlineMarkdown(text:string,keyPrefix:string):ReactNode[]{
 const nodes:ReactNode[]=[];
 const tokenRe=/`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
 let last=0;
 let idx=0;
 let match:RegExpExecArray|null;
 while((match=tokenRe.exec(text))!==null){
  if(match.index>last)nodes.push(text.slice(last,match.index));
  if(match[1]!==undefined){
   nodes.push(<code key={`${keyPrefix}-c-${idx++}`}>{match[1]}</code>);
  }else if(match[2]!==undefined){
   nodes.push(<strong key={`${keyPrefix}-b-${idx++}`}>{match[2]}</strong>);
  }else if(match[3]!==undefined&&match[4]!==undefined){
   const href=match[4];
   nodes.push(<a key={`${keyPrefix}-a-${idx++}`} href={href} onClick={e=>{e.preventDefault();void api.openWeb(href).catch(()=>{});}}>{match[3]}</a>);
  }
  last=match.index+match[0].length;
 }
 if(last<text.length)nodes.push(text.slice(last));
 return nodes;
}

function splitChangelogSections(markdown:string):{mainLines:string[];checksumLines:string[]}{
 const lines=markdown.replace(/\r\n?/g,'\n').split('\n');
 const mainLines:string[]=[];
 const checksumLines:string[]=[];
 let inChecksums=false;
 let checksumHeadingLevel=2;
 for(const line of lines){
  const headingMatch=/^(#{1,6})\s+(.+?)\s*$/.exec(line);
  if(headingMatch){
   const level=headingMatch[1].length;
   const title=headingMatch[2];
   if(/(?:checksum|sha-?256)/i.test(title)){
    inChecksums=true;
    checksumHeadingLevel=level;
    continue;
   }
   if(inChecksums&&level<=checksumHeadingLevel){
    inChecksums=false;
   }
  }
  if(inChecksums)checksumLines.push(line);
  else mainLines.push(line);
 }
 return {mainLines,checksumLines};
}

function renderMarkdownBlocks(lines:string[],keyPrefix:string):ReactNode[]{
 const blocks:ReactNode[]=[];
 let i=0;
 let blockIdx=0;
 while(i<lines.length){
  const raw=lines[i];
  const trimmed=raw.trim();
  if(!trimmed){i++;continue;}
  if(trimmed.startsWith('```')){
   const codeLines:string[]=[];
   i++;
   while(i<lines.length&&!lines[i].trim().startsWith('```')){
    codeLines.push(lines[i]);
    i++;
   }
   if(i<lines.length)i++;
   blocks.push(<pre key={`${keyPrefix}-pre-${blockIdx++}`}><code>{codeLines.join('\n')}</code></pre>);
   continue;
  }
  if(/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)){
   blocks.push(<hr key={`${keyPrefix}-hr-${blockIdx++}`}/>);
   i++;
   continue;
  }
  const heading=/^(#{1,4})\s+(.+)$/.exec(trimmed);
  if(heading){
   const level=heading[1].length;
   const content=renderInlineMarkdown(heading[2],`${keyPrefix}-h-${blockIdx}`);
   if(level<=2)blocks.push(<h3 key={`${keyPrefix}-h-${blockIdx++}`}>{content}</h3>);
   else blocks.push(<h4 key={`${keyPrefix}-h-${blockIdx++}`}>{content}</h4>);
   i++;
   continue;
  }
  if(/^[-*•]\s+/.test(trimmed)){
   const items:ReactNode[]=[];
   let itemIdx=0;
   while(i<lines.length){
    const cur=lines[i].trim();
    const m=/^[-*•]\s+(.+)$/.exec(cur);
    if(!m)break;
    items.push(<li key={`${keyPrefix}-li-${blockIdx}-${itemIdx++}`}>{renderInlineMarkdown(m[1],`${keyPrefix}-li-${blockIdx}-${itemIdx}`)}</li>);
    i++;
   }
   blocks.push(<ul key={`${keyPrefix}-ul-${blockIdx++}`}>{items}</ul>);
   continue;
  }
  if(/^\d+\.\s+/.test(trimmed)){
   const items:ReactNode[]=[];
   let itemIdx=0;
   while(i<lines.length){
    const cur=lines[i].trim();
    const m=/^\d+\.\s+(.+)$/.exec(cur);
    if(!m)break;
    items.push(<li key={`${keyPrefix}-oli-${blockIdx}-${itemIdx++}`}>{renderInlineMarkdown(m[1],`${keyPrefix}-oli-${blockIdx}-${itemIdx}`)}</li>);
    i++;
   }
   blocks.push(<ol key={`${keyPrefix}-ol-${blockIdx++}`}>{items}</ol>);
   continue;
  }
  const paraLines:string[]=[trimmed];
  i++;
  while(i<lines.length){
   const next=lines[i].trim();
   if(!next||/^(#{1,4}\s+|[-*•]\s+|\d+\.\s+|```|-{3,}$|\*{3,}$)/.test(next))break;
   paraLines.push(next);
   i++;
  }
  blocks.push(<p key={`${keyPrefix}-p-${blockIdx++}`}>{renderInlineMarkdown(paraLines.join(' '),`${keyPrefix}-p-${blockIdx}`)}</p>);
 }
 return blocks;
}

export function UpdateModal({open,info,onClose,onSkipVersion,onPortableSaved}:Props){
 const {t,lang}=useI18n();
 const [busy,setBusy]=useState(false);
 const [progress,setProgress]=useState<AppUpdateProgress|null>(null);
 const [error,setError]=useState('');
 const [portablePath,setPortablePath]=useState('');

 useEffect(()=>{
  if(!open)return;
  setBusy(false);
  setProgress(null);
  setError('');
  setPortablePath('');
 },[open,info?.tagName]);

 useBackHandler(open&&!busy,110,()=>{onClose();});

 useEffect(()=>{
  if(!open||busy)return;
  const onKey=(e:KeyboardEvent)=>{
   if(e.key==='Escape'){
    e.preventDefault();
    e.stopImmediatePropagation();
    onClose();
   }
  };
  window.addEventListener('keydown',onKey,true);
  return()=>window.removeEventListener('keydown',onKey,true);
 },[open,busy,onClose]);

 useEffect(()=>{
  if(!open)return;
  let cancelled=false;
  let unlisten:(()=>void)|undefined;
  Promise.resolve()
   .then(()=>listen<AppUpdateProgress>('app-update-progress',ev=>{
    if(!cancelled&&ev.payload)setProgress(ev.payload);
   }))
   .then(fn=>{
    if(cancelled)fn();
    else unlisten=fn;
   })
   .catch(()=>{});
  return()=>{
   cancelled=true;
   unlisten?.();
  };
 },[open]);

 const {mainBlocks,checksumBlocks}=useMemo(()=>{
  const raw=(info?.changelog??'').trim();
  if(!raw)return {mainBlocks:[] as ReactNode[],checksumBlocks:[] as ReactNode[]};
  const {mainLines,checksumLines}=splitChangelogSections(raw);
  return {
   mainBlocks:renderMarkdownBlocks(mainLines,'main'),
   checksumBlocks:renderMarkdownBlocks(checksumLines,'sha'),
  };
 },[info?.changelog]);

 if(!open||!info)return null;

 const publishedLabel=formatPublishedDate(info.publishedAt,lang);
 const sizeLabel=formatBytes(info.assetSize);
 const assetBadge=info.assetName
  ?(sizeLabel?`${info.assetName} · ${sizeLabel}`:info.assetName)
  :(info.isPortable?t('settings.buildPortable'):t('settings.buildInstaller'));
 const canDownload=Boolean(info.downloadUrl&&info.assetName);

 const statusLabel=progress?.status==='launching'
  ?t('update.statusLaunching')
  :progress?.status==='verifying'
   ?t('update.statusVerifying')
   :t('update.statusDownloading');
 const pct=typeof progress?.percent==='number'?Math.max(0,Math.min(100,progress.percent)):null;
 const downloadedText=formatBytes(progress?.downloaded);
 const totalText=formatBytes(progress?.total??info.assetSize);

 const handleDownload=async()=>{
  if(busy)return;
  if(!info.downloadUrl||!info.assetName){
   setError(t('update.noAsset'));
   return;
  }
  setBusy(true);
  setError('');
  setPortablePath('');
  setProgress({downloaded:0,total:info.assetSize??null,percent:0,status:'downloading'});
  try{
   const savedPath=await api.downloadAndInstallUpdate(info.downloadUrl,info.assetName,info.expectedSha256);
   if(info.isPortable||info.assetName.toLowerCase().endsWith('.zip')){
    setPortablePath(savedPath);
    setBusy(false);
    setProgress(null);
    onPortableSaved?.(savedPath);
   }else{
    setProgress({downloaded:info.assetSize??0,total:info.assetSize??null,percent:100,status:'launching'});
   }
  }catch(e){
   setError(t('update.installError',{error:String(e)}));
   setBusy(false);
  }
 };

 const openGithub=()=>void api.openWeb(info.releaseUrl).catch(()=>{});

 return <div className="onboarding-backdrop update-modal-backdrop" role="presentation">
  <section className="onboarding-modal update-modal" role="dialog" aria-modal="true" aria-labelledby="update-modal-title">
   <header className="onboarding-head update-modal-head">
    <div className="update-head-main">
     <span className="update-head-icon" aria-hidden="true"><Sparkles size={20}/></span>
     <div className="onboarding-head-copy">
      <h2 id="update-modal-title">{t('update.title')}</h2>
      <p className="muted">{info.releaseName||t('update.subtitle')}</p>
     </div>
    </div>
    <button type="button" className="icon-button" aria-label={t('common.close')} disabled={busy} onClick={onClose}>
     <X size={18} aria-hidden="true"/>
    </button>
   </header>

   <div className="update-meta-bar">
    <span className="update-version-badge">
     <span>v{info.currentVersion}</span>
     <ArrowRight size={14} aria-hidden="true"/>
     <strong>v{info.latestVersion}</strong>
    </span>
    {publishedLabel&&<span className="update-meta-chip"><Calendar size={14} aria-hidden="true"/>{t('update.publishedAt',{date:publishedLabel})}</span>}
    <span className="update-meta-chip"><Package size={14} aria-hidden="true"/>{assetBadge}</span>
   </div>

   <div className="onboarding-body update-modal-body">
    <section className="update-changelog-wrap" aria-label={t('update.changelogTitle')}>
     <div className="update-changelog">
      {mainBlocks.length?mainBlocks:<p className="muted">{t('update.noChangelog')}</p>}
      {checksumBlocks.length>0&&<details className="update-checksums">
       <summary>{t('update.checksumsToggle')}</summary>
       <div className="update-checksums-body">{checksumBlocks}</div>
      </details>}
     </div>
    </section>

    {(busy||progress)&&<div className="update-progress" role="status" aria-live="polite">
     <div className="update-progress-head">
      <strong>{statusLabel}</strong>
      <span className="muted">
       {downloadedText&&totalText?`${downloadedText} / ${totalText}`:(downloadedText||`${pct??0}%`)}
       {pct!==null?` (${pct}%)`:''}
      </span>
     </div>
     <div className="update-progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct??undefined}>
      <div className={`update-progress-fill${pct===null?' is-indeterminate':''}`} style={pct!==null?{width:`${pct}%`}:undefined}/>
     </div>
    </div>}

    {portablePath&&<div className="update-banner is-success" role="status">
     <CheckCircle2 size={18} aria-hidden="true"/>
     <span>{t('update.portableDone',{path:portablePath})}</span>
    </div>}

    {error&&<div className="update-banner is-error" role="alert">
     <AlertCircle size={18} aria-hidden="true"/>
     <div className="update-banner-copy">
      <span>{error}</span>
      <button type="button" className="update-link-btn" onClick={openGithub}>
       <ExternalLink size={14} aria-hidden="true"/>
       {t('update.viewOnGithub')}
      </button>
     </div>
    </div>}
   </div>

   <footer className="onboarding-foot update-modal-foot">
    <div className="update-foot-left">
     <button type="button" className="update-ghost-btn" onClick={openGithub}>
      <ExternalLink size={15} aria-hidden="true"/>
      {t('update.viewOnGithub')}
     </button>
     <button type="button" className="update-ghost-btn" disabled={busy} onClick={()=>onSkipVersion(info.latestVersion)}>
      {t('update.skipVersion')}
     </button>
    </div>
    <div className="update-foot-right">
     <button type="button" disabled={busy} onClick={onClose}>{t('update.later')}</button>
     <button type="button" className="primary" disabled={busy||!canDownload} onClick={()=>void handleDownload()}>
      <Download size={16} aria-hidden="true"/>
      {info.isPortable?t('update.downloadPortable'):t('update.updateNow')}
     </button>
    </div>
   </footer>
  </section>
 </div>;
}
