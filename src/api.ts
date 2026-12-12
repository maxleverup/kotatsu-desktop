// src/api.ts — TypeScript / Tauri IPC / Windows
import {invoke} from '@tauri-apps/api/core';
import type {AlternativeSortOrder,AppUpdateInfo,ChapterCountItem,DiscoverContentType,DiscoverForYouResult,DiscoverTopResult,DiscoverWindow,FilterCapabilities,MangaDetail,MangaSeed,PageImagePayload,Region,ReaderSettings,Alternatives,Related,GlobalSearchResult,SourceProbeResult,LanSyncStatus,LanSyncRunResult} from './types';
import {PagesCache,PrewarmedPageCache,RelatedCache,createLimiter} from './utils';
import {normalizeSearchSuggestPayload} from './searchSuggestions';
export type DiscoverLibraryRow={source:string;id:string;url:string;publicUrl?:string;coverUrl?:string;title:string;altTitles?:string[];tags?:string[];percent?:number;chapters?:number;updatedAt?:number;isFavourite?:boolean};
export type DiscoverDismissedRow={source:string;mangaId:string;title:string;tags?:string[]};
export type ApiClient = <T>(command:string,args?:Record<string,unknown>)=>Promise<T>;
export type Source = {name:string;title:string;locale:string;contentType:string;isBroken:boolean};
export type SourceDomainOverride={domain?:string;suffix?:string};
export type MangaOverride={title?:string;coverUrl?:string;contentRating?:string};
export type DismissedManga={key:string;source:string;mangaId:string;title:string;createdAt:number};
export type RelatedRequest={mangaHandle?:string;source?:string;url?:string;title?:string;altTitles?:string[];authors?:string[];tags?:{key:string;title:string}[];contentRating?:string;locale?:string;sources?:string[];excludeKeys?:string[]};
export type LibrarySnapshot={history:unknown[];favourites:unknown[];bookmarks:unknown[];categories:Category[];sources:unknown[];hidden:HiddenImage[];overrides:Record<string,MangaOverride>;dismissed:DismissedManga[];sourceDomains:Record<string,SourceDomainOverride>;settings:Record<string,unknown>};
const COVER_MIMES:Record<number,string>={1:'image/jpeg',2:'image/png',3:'image/webp',4:'image/gif',5:'image/avif',6:'image/x-icon'};
export type SourceDomainInfo={source:string;domain:string;defaultDomain:string;presetDomains:string[];customDomain:string|null;customSuffix:string|null};
export type PageItem = {id:string;pageHandle:string};
export type ListFilter = {offset:number;pageIndex?:number;query?:string;order?:string;minChapters?:number;tags?:string[];tagsExclude?:string[];genres?:string[];genresExclude?:string[];tolerant?:boolean;tagTitles?:Record<string,string>;states?:string[];contentRatings?:string[];contentTypes?:string[];demographics?:string[];author?:string;year?:number;yearFrom?:number;yearTo?:number;originalLocale?:string};
export type FilterOptions = {sortOrders:string[];tags:{key:string;title:string}[];states:string[];contentRatings:string[];contentTypes:string[];demographics:string[];locales?:string[];defaultSortOrder?:string;nativeChapterFilter?:boolean;nativeChapterPresets?:number[];capabilities:FilterCapabilities};
export type Preview={sections:Record<string,number>;identity_present:boolean};
export type Category={category_id:string;title:string;sort_key:number};
export type HiddenImage={created_at:number;manga_title?:string;page_id?:string;removes_rows?:boolean;has_keypoints:boolean};
export function backupManga(m:MangaSeed){return {id:m.id,title:m.title,source:m.source,url:m.url,public_url:m.publicUrl,cover_url:m.coverUrl,large_cover_url:m.largeCoverUrl,rating:m.rating??-1,author:m.authors?.join(', '),alt_title:m.altTitles?.join(', '),state:m.state,content_rating:m.contentRating,tags:m.tags??[]};}
const PAGES_CACHE_TTL_MS = 5 * 60 * 1000;
const PAGES_CACHE_MAX = 200;
const RELATED_CACHE_TTL_MS = 10 * 60 * 1000;
const RELATED_CACHE_MAX = 80;

export const isStaleBridgeHandleError = (err: unknown): boolean =>
  String(err).includes('stale_bridge_handle');

export function createApi(call:ApiClient=invoke) {
  const bridge=<T,>(action:string,arg?:string,payload?:unknown)=>call<T>('bridge',{action,arg,payload});
  const pagesCache = new PagesCache<PageItem>({ ttlMs: PAGES_CACHE_TTL_MS, maxEntries: PAGES_CACHE_MAX });
  const relatedCache = new RelatedCache<Related>({ ttlMs: RELATED_CACHE_TTL_MS, maxEntries: RELATED_CACHE_MAX });
  const peekPages = (handle: string): PageItem[] | undefined => pagesCache.peek(handle);
  const pages = (handle: string): Promise<PageItem[]> => pagesCache.getOrLoad(handle, () => bridge<PageItem[]>('pages', handle));
  const peekRelated = (payload: string | RelatedRequest): Related | undefined => relatedCache.peek(payload);
  const related = (payload: string | RelatedRequest): Promise<Related> => relatedCache.getOrLoad(
    payload,
    () => bridge<Related>('related', typeof payload === 'string' ? payload : payload.mangaHandle, typeof payload === 'string' ? undefined : payload),
  );
  return {
    call, sources:()=>bridge<Source[]>('sources'),
    allSources:()=>bridge<Source[]>('sources_all'),
    sourceDomain:(source:string)=>bridge<SourceDomainInfo>('source_domain',source),
    sourceDomains:()=>call<Record<string,SourceDomainOverride>>('get_source_domains'),
    setSourceDomain:(source:string,domain:string|null,suffix:string|null)=>call<Record<string,SourceDomainOverride>>('set_source_domain',{source,domain,suffix}),
    list:(source:string,filter:ListFilter)=>bridge<MangaSeed[]>('list',source,filter),
    filters:(source:string)=>bridge<FilterOptions>('filter_options',source),
    covers:(entries:{source:string;coverUrl:string}[])=>bridge<{coverHandle?:string}[]>('cover_handles',undefined,entries),
    resolve:(m:MangaSeed)=>bridge<{mangaHandle:string;coverHandle?:string}>('resolve_saved',m.source,{id:m.id,title:m.title,url:m.url,publicUrl:m.publicUrl,coverUrl:m.coverUrl}),
    details:(handle:string,opts?:{fast?:boolean;force?:boolean})=>bridge<MangaDetail>('details',handle,opts),
    chapterCounts:(mangaHandles:string[])=>bridge<{items:ChapterCountItem[]}>('chapter_counts',undefined,{mangaHandles}),
    related,
    peekRelated,
    alternatives:(query:{title:string;altTitles?:string[];excludeSource:string;sources:string[];locale?:string;sortOrder?:AlternativeSortOrder;referenceChapters?:number;seedCoverUrl?:string})=>bridge<Alternatives>('alternatives',undefined,query),
    image:(handle:string)=>bridge<string>('image',handle),
    coverBinary:async(req:string|{imageHandle?:string;source?:string;url?:string}):Promise<{url:string;byteLength:number;isBlobUrl:true}>=>{
      const args=typeof req==='string'?{imageHandle:req}:{imageHandle:req.imageHandle,source:req.source,url:req.url};
      const frame=await call<ArrayBuffer>('cover_binary',args);
      const invalid=()=>new Error('Dữ liệu ảnh bìa không hợp lệ.');
      if(!(frame instanceof ArrayBuffer)||frame.byteLength<2||frame.byteLength>1+20*1024*1024) throw invalid();
      const bytes=new Uint8Array(frame),mime=COVER_MIMES[bytes[0]];
      if(!mime) throw invalid();
      const payload=bytes.subarray(1);
      return {url:URL.createObjectURL(new Blob([payload],{type:mime})),byteLength:payload.byteLength,isBlobUrl:true};
    },
    faviconBinary:async(source:string):Promise<{url:string;byteLength:number;isBlobUrl:true}>=>{
      const frame=await call<ArrayBuffer>('favicon_binary',{source});
      const invalid=()=>new Error('Biểu tượng nguồn không hợp lệ.');
      if(!(frame instanceof ArrayBuffer)||frame.byteLength<2||frame.byteLength>1+2*1024*1024) throw invalid();
      const bytes=new Uint8Array(frame),mime=COVER_MIMES[bytes[0]];
      if(!mime) throw invalid();
      const payload=bytes.subarray(1);
      return {url:URL.createObjectURL(new Blob([payload],{type:mime})),byteLength:payload.byteLength,isBlobUrl:true};
    },
    verifiedSources:()=>call<string[]>('get_verified_sources'),
    librarySnapshot:()=>call<LibrarySnapshot>('get_library_snapshot'),
    pages,
    peekPages,
    invalidatePages:(chapterHandle?:string)=>{if(chapterHandle)pagesCache.delete(chapterHandle);else pagesCache.clear();},
    page:(pageHandle:string,applyErase=true)=>bridge<PageImagePayload>('page_image',undefined,{pageHandle,applyErase}),
    pageBinary:async(pageHandle:string,applyErase=true):Promise<PageImagePayload>=>{
      const frame=await call<ArrayBuffer>('page_binary',{pageHandle,applyErase});
      const invalid=()=>new Error('Dữ liệu ảnh không hợp lệ.');
      if(!(frame instanceof ArrayBuffer)||frame.byteLength<5) throw invalid();
      const length=new DataView(frame).getUint32(0,false),end=4+length;
      if(length===0||length>524288||end>frame.byteLength||frame.byteLength-end>32*1024*1024) throw invalid();
      const meta=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(new Uint8Array(frame,4,length))) as PageImagePayload;
      if(!meta || !Array.isArray(meta.bands)||!Array.isArray(meta.patches)||!meta.mime||
        !/^image\/(png|jpeg|webp|gif|avif)$/.test(meta.mime)) throw invalid();
      if(meta.status==='hidden'&&end===frame.byteLength) return meta;
      if((meta.status!=='visible'&&meta.status!=='masked')||end===frame.byteLength) throw invalid();
      const dataUrl=URL.createObjectURL(new Blob([new Uint8Array(frame,end)],{type:meta.mime}));
      return {...meta,dataUrl,isBlobUrl:true};
    },
    prefetch:(pageHandles:string[],applyErase=true)=>bridge<{queued:number}>('prefetch',undefined,{pageHandles:pageHandles.slice(0,10),applyErase}),
    globalSearch:(payload:{query:string;sources?:string[];locale?:string;includeHentai?:boolean})=>bridge<GlobalSearchResult>('global_search',undefined,payload),
    searchSuggest:(query:string,limit=8)=>bridge<{items?:MangaSeed[]}|MangaSeed[]>('search_suggest',undefined,{query,limit}).then(normalizeSearchSuggestPayload),
    discoverForYou:(payload:{sources:string[];library:DiscoverLibraryRow[];dismissed:DiscoverDismissedRow[];type?:DiscoverContentType;genre?:string;force?:boolean})=>bridge<DiscoverForYouResult>('discover_for_you',undefined,payload),
    discoverTop:(payload:{sources:string[];library:DiscoverLibraryRow[];dismissed:DiscoverDismissedRow[];window:DiscoverWindow;type?:DiscoverContentType;genre?:string;force?:boolean})=>bridge<DiscoverTopResult>('discover_top',undefined,payload),
    probeSources:(sources:string[])=>bridge<SourceProbeResult>('probe_sources',undefined,{sources}),
    propose:(pageHandle:string,region:Region,viewportAspect:number)=>bridge<{region:Region}>('erase_propose',undefined,{pageHandle,...region,viewportAspect}),
    remember:(pageHandle:string,region:Region,mangaTitle:string)=>bridge<{rule:Record<string,unknown>}>('erase_remember',undefined,{pageHandle,...region,mangaTitle}),
    syncErase:()=>call<{count:number}>('sync_erase_rules'),
    openWeb:(url:string)=>call<void>('open_external_url',{url}),
    openVerifyWindow:(url:string,source?:string)=>call<void>('open_verify_window',{url,source}),
    toggleWindowFullscreen:()=>call<boolean>('toggle_window_fullscreen'),
    setWindowCursorPosition:(x:number,y:number)=>call<void>('set_window_cursor_position',{x,y}),
    createShortcut:(path:string,source:string,mangaId:string,title:string,publicUrl?:string)=>call<void>('create_manga_shortcut',{path,source,mangaId,title,publicUrl}),
    takeLaunchTarget:()=>call<[string,string]|null>('take_launch_target'),
    mangaOverrides:()=>call<Record<string,MangaOverride>>('get_manga_overrides'),
    setMangaOverride:(source:string,mangaId:string,title:string|null,coverUrl:string|null,contentRating:string|null)=>call<Record<string,MangaOverride>>('set_manga_override',{source,mangaId,title,coverUrl,contentRating}),
    dismissedManga:()=>call<DismissedManga[]>('list_dismissed_manga'),
    setDismissedManga:(source:string,mangaId:string,title:string,dismissed:boolean)=>call<DismissedManga[]>('set_dismissed_manga',{source,mangaId,title,dismissed}),
    replaceMangaSource:(oldSource:string,oldId:string,newManga:MangaSeed,migration?:import('./migrateManga').MigrationDbPayload)=>call<void>('replace_manga_source',{oldSource,oldId,newManga:backupManga(newManga),migration:migration??null}),
    backupView:<T>(section:string)=>call<T[]>('backup_view',{section}),
    inspectBackup:(path:string)=>call<Preview>('inspect_backup',{path}),
    importBackup:(path:string)=>call<Preview>('import_backup',{path}),
    exportBackup:(path:string)=>call<void>('export_backup',{path}),
    getSettings:()=>call<Record<string,unknown>>('get_settings'),
    updateSettings:(patch:Partial<ReaderSettings>)=>call<void>('update_settings',{patch}),
    saveHistoryProgress:(manga:MangaSeed,chapterId:string,page:number,percent:number,chaptersCount:number,scroll:number)=>call<void>('save_history_progress',{manga:backupManga(manga),chapterId,page,percent,chaptersCount,scroll}),
    removeHistoryItem:(mangaId:string)=>call<void>('remove_history_item',{mangaId}),
    createCategory:(title:string)=>call<Category>('create_category',{title}),
    renameCategory:(categoryId:string,title:string)=>call<void>('rename_category',{categoryId,title}),
    deleteCategory:(categoryId:string)=>call<void>('delete_category',{categoryId}),
    setMangaCategories:(manga:MangaSeed,categoryIds:string[])=>call<void>('set_manga_categories',{manga:backupManga(manga),categoryIds}),
    updateSavedMangaCover:(source:string,mangaId:string,coverUrl?:string|null,largeCoverUrl?:string|null)=>call<boolean>('update_saved_manga_cover',{source,mangaId,coverUrl:coverUrl??null,largeCoverUrl:largeCoverUrl??null}),
    toggleBookmark:(manga:MangaSeed,chapterId:string,page:number,pageId:string,scroll:number,percent:number,imageUrl?:string)=>call<boolean>('toggle_bookmark',{manga:backupManga(manga),chapterId,page,pageId,scroll,percent,imageUrl}),
    removeBookmark:(mangaId:string,chapterId:string,pageId:string,page:number)=>call<void>('remove_bookmark',{mangaId,chapterId,pageId,page}),
    updateSourceState:(source:string,enabled?:boolean,pinned?:boolean)=>call<void>('update_source_state',{source,enabled,pinned}),
    setSourcesEnabled:(sources:string[])=>call<void>('set_sources_enabled',{sources}),
    listHiddenImages:()=>call<HiddenImage[]>('list_hidden_images'),
    addHiddenImage:(rule:Record<string,unknown>)=>call<number>('add_hidden_image',{rule}),
    deleteHiddenImage:(createdAt:number)=>call<void>('delete_hidden_image',{createdAt}),
    lanSyncStatus:()=>call<LanSyncStatus>('lan_sync_status'),
    lanSyncSetEnabled:(enabled:boolean)=>call<LanSyncStatus>('lan_sync_set_enabled',{enabled}),
    lanSyncDiscover:()=>call<LanSyncStatus>('lan_sync_discover'),
    lanSyncNow:(address?:string)=>call<LanSyncRunResult>('lan_sync_sync_now',{address}),
    lanSyncAddPeer:(address:string)=>call<LanSyncStatus>('lan_sync_add_peer',{address}),
    lanSyncRemovePeer:(address:string)=>call<LanSyncStatus>('lan_sync_remove_peer',{address}),
    lanSyncPoke:()=>call<void>('lan_sync_poke'),
    checkAppUpdate:()=>call<AppUpdateInfo>('check_app_update'),
    downloadAndInstallUpdate:(downloadUrl:string,assetName:string,expectedSha256?:string|null)=>call<string>('download_and_install_update',{downloadUrl,assetName,expectedSha256:expectedSha256??null}),
  };
}
export type Api=ReturnType<typeof createApi>;
export const api=createApi();

const prewarmedPages = new PrewarmedPageCache<PageImagePayload>({
  maxEntries: 12,
  maxBytes: 48 * 1024 * 1024,
  ttlMs: 5 * 60 * 1000,
});
const prewarmInFlight = new Map<string, Promise<void>>();
const prewarmClaimed = new Set<string>();
const prewarmLimit = createLimiter(2);
const prewarmKey = (pageHandle: string, applyErase = true) => `${pageHandle}:${applyErase ? 1 : 0}`;

/** Fetches and off-thread decodes upcoming chapter page binaries into a bounded LRU cache. */
export async function prewarmPageBinaries(pageHandles: readonly string[], applyErase = true): Promise<void> {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const h of pageHandles) {
    if (!h || seen.has(h)) continue;
    seen.add(h);
    unique.push(h);
    if (unique.length >= 12) break;
  }
  await Promise.all(unique.map((handle) => {
    const key = prewarmKey(handle, applyErase);
    if (prewarmedPages.has(key)) return Promise.resolve();
    const pending = prewarmInFlight.get(key);
    if (pending) return pending;
    prewarmClaimed.delete(key);
    const task = prewarmLimit(async () => {
      if (prewarmClaimed.has(key) || prewarmedPages.has(key)) return;
      const payload = await api.pageBinary(handle, applyErase);
      if (prewarmClaimed.delete(key)) {
        if (payload.isBlobUrl && payload.dataUrl) {
          try { URL.revokeObjectURL(payload.dataUrl); } catch { /* ignore */ }
        }
        return;
      }
      let decodedImg: HTMLImageElement | undefined;
      if (payload.status !== 'hidden' && payload.dataUrl && typeof Image !== 'undefined') {
        const img = new Image();
        img.decoding = 'async';
        img.src = payload.dataUrl;
        if (typeof img.decode === 'function') {
          await img.decode().catch(() => {});
        }
        decodedImg = img;
      }
      if (prewarmClaimed.delete(key)) {
        if (decodedImg) {
          try { decodedImg.src = ''; } catch { /* ignore */ }
        }
        if (payload.isBlobUrl && payload.dataUrl) {
          try { URL.revokeObjectURL(payload.dataUrl); } catch { /* ignore */ }
        }
        return;
      }
      const estBytes = payload.status === 'hidden'
        ? 256
        : Math.max(256 * 1024, Math.round((payload.width ?? 800) * (payload.height ?? 1200) * 0.5));
      prewarmedPages.set(key, payload, estBytes, decodedImg);
    }).catch(() => {}).finally(() => {
      prewarmClaimed.delete(key);
      if (prewarmInFlight.get(key) === task) prewarmInFlight.delete(key);
    });
    prewarmInFlight.set(key, task);
    return task;
  }));
}

/** Clears all prewarmed page binary entries and revokes their object URLs. */
export function clearPrewarmedPageBinaries(): void {
  prewarmedPages.clear();
  prewarmInFlight.clear();
  prewarmClaimed.clear();
}

/** Pops a prewarmed page binary payload and transfers blob URL ownership to the caller. */
export function takePrewarmedPageBinary(pageHandle: string, applyErase = true): PageImagePayload | undefined {
  const key = prewarmKey(pageHandle, applyErase);
  const hit = prewarmedPages.take(key);
  if (hit) return hit;
  if (prewarmInFlight.has(key)) {
    prewarmClaimed.add(key);
  }
  return undefined;
}
