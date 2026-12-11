// src/main.tsx — TypeScript / React WebView2 / Windows
import React from 'react';
import {createRoot} from 'react-dom/client';
import {App} from './App';

class AppErrorBoundary extends React.Component<{children:React.ReactNode},{error:Error|null}>{
 constructor(props:{children:React.ReactNode}){super(props);this.state={error:null};}
 static getDerivedStateFromError(error:Error){return{error};}
 componentDidCatch(error:Error){console.error('Kotatsu UI error:',error);}
 render(){
  if(this.state.error){
   const msg=String(this.state.error.message||this.state.error);
   return <div role="alert" style={{minHeight:'100vh',display:'grid',placeItems:'center',padding:'24px',background:'#0d1116',color:'#ecf1f6',fontFamily:"'Segoe UI Variable','Segoe UI',sans-serif"}}>
    <div style={{maxWidth:'460px',width:'100%',padding:'20px',borderRadius:'16px',background:'#13181f',border:'1px solid #323e4b',display:'grid',gap:'14px'}}>
     <strong style={{fontSize:'1.05rem'}}>Kotatsu Desktop</strong>
     <p style={{margin:0,color:'#a3b0bd',fontSize:'.92rem',overflowWrap:'anywhere'}}>{msg}</p>
     <button type="button" onClick={()=>window.location.reload()} style={{justifySelf:'start',padding:'8px 16px',borderRadius:'20px',border:'0',background:'#8ccbff',color:'#003252',fontWeight:600,cursor:'pointer'}}>Tải lại giao diện</button>
    </div>
   </div>;
  }
  return this.props.children;
 }
}

createRoot(document.getElementById('root')!).render(<AppErrorBoundary><App/></AppErrorBoundary>);
