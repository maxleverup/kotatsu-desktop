// src/components/SettingsView.tsx — React / shared reading preferences / WebView2
import type {ReaderSettings} from '../types';
import {useI18n} from '../i18n';
import {SegmentedControl,ToggleSwitch} from './FormControls';

type Prefs={settings:ReaderSettings;onChange:(patch:Partial<ReaderSettings>)=>void;section:'display'|'reading'};
export const fitOptions=[['contain','Vừa khung'],['width','Vừa rộng'],['height','Vừa cao'],['original','Gốc']] as const;

export function ReaderPreferences({settings:s,onChange,section}:Prefs) {
 const {t}=useI18n();
 const modes=[{value:'WEBTOON',label:'Webtoon'},{value:'LTR',label:t('tab.history')==='Lịch sử'?'Trái -> Phải':'LTR'},{value:'RTL',label:t('tab.history')==='Lịch sử'?'Phải -> Trái':'RTL'},{value:'DOUBLE',label:t('tab.history')==='Lịch sử'?'Trang đôi':'Double'}];
 const fitLabels:Record<string,string>=t('tab.history')==='Lịch sử'
  ?{contain:'Vừa khung',width:'Vừa rộng',height:'Vừa cao',original:'Gốc'}
  :{contain:'Contain',width:'Fit width',height:'Fit height',original:'Original'};
 const fitSegmented=fitOptions.map(([value,fallback])=>({value,label:fitLabels[value]??fallback}));
 const backgrounds=[{value:'black',label:'Dark/Black'},{value:'dark',label:'Gray-Dark'},{value:'gray',label:'Gray'},{value:'paper',label:'Sepia'},{value:'white',label:'White'}];
 const maxWidthOptions=[{value:'full',label:t('reader.maxWidthFull')},{value:'limited',label:t('reader.maxWidthLimited')}];
 const check=(key:{[K in keyof ReaderSettings]:ReaderSettings[K] extends boolean?K:never}[keyof ReaderSettings],label:string)=>
  <ToggleSwitch checked={s[key]} label={label} onChange={v=>onChange({[key]:v})}/>;
 const range=(key:{[K in keyof ReaderSettings]:ReaderSettings[K] extends number?K:never}[keyof ReaderSettings],label:string,min:number,max:number,step:number,unit:string)=>
  <label className="setting-range"><span>{label} <output>{s[key]}{unit}</output></span><input aria-label={label} type="range" min={min} max={max} step={step} value={s[key]} onChange={e=>onChange({[key]:e.target.valueAsNumber})}/></label>;
 return <div className="settings-fields">{section==='display'?<>
  <SegmentedControl label={t('reader.mode')} value={s.reader_mode} options={modes} onChange={v=>onChange({reader_mode:v as ReaderSettings['reader_mode']})}/>
  <SegmentedControl label={t('reader.fit')} value={s.reader_fit} options={fitSegmented} onChange={v=>onChange({reader_fit:v as ReaderSettings['reader_fit'],reader_zoom:100})}/>
  {range('reader_zoom',t('reader.zoom'),100,400,1,'%')}
  <SegmentedControl label={t('reader.maxWidth')} value={s.reader_max_width>0?'limited':'full'} options={maxWidthOptions} onChange={v=>onChange({reader_max_width:v==='full'?0:900})}/>
  {s.reader_max_width>0&&range('reader_max_width',t('reader.maxWidthLimited'),600,1400,1,' px')}
  <SegmentedControl label={t('reader.bg')} value={s.reader_bg} options={t('tab.history')==='Lịch sử'?[{value:'black',label:'Đen'},{value:'dark',label:'Tối'},{value:'gray',label:'Xám'},{value:'paper',label:'Giấy'},{value:'white',label:'Trắng'}]:backgrounds} onChange={v=>onChange({reader_bg:v as ReaderSettings['reader_bg']})}/>
  {check('reader_gaps',t('reader.gaps'))}{s.reader_gaps&&range('reader_gap_size',t('reader.gapSize'),0,32,1,' px')}
  <fieldset className="settings-fieldset"><legend>{t('reader.imageColor')}</legend>{range('reader_brightness',t('reader.brightness'),50,160,1,'%')}{range('reader_contrast',t('reader.contrast'),50,160,1,'%')}
   {check('reader_invert',t('reader.invert'))}{check('reader_grayscale',t('reader.grayscale'))}
   <button type="button" className="reset-pill-btn" onClick={()=>onChange({reader_brightness:100,reader_contrast:100,reader_invert:false,reader_grayscale:false})}>{t('reader.resetColor')}</button>
  </fieldset>
 </>:<>
  {check('reader_infinite_scroll',t('reader.infiniteScroll'))}{check('reader_hud_pinned',t('reader.pinHud'))}
  {check('reader_tap_zones',t('reader.tapZones'))}{check('reader_wipe_gesture',t('reader.wipeGesture'))}
  {range('reader_scroll_step',t('reader.scrollStep'),80,1600,1,' px')}
  {range('reader_preload_pages',t('reader.preloadPages'),0,10,1,'')}{range('reader_concurrency',t('reader.concurrency'),1,8,1,'')}
 </>}</div>;
}
