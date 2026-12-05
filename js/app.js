const $=id=>document.getElementById(id);
const APP_VERSION='1.10.1';
let pdfFile=null,editPdf=null;
let books=[],logs=[],col=null,logsCol=null,photo='',lookupSeq=0,pendingMeta={},openBookId='',editMode=false,lendMode=false,reserveMode=false,delMode=false,modalOrigin='list',lendPrefill='',lastReturned=null,editPhoto='',currentUser='';
let filt='all';
const COLORS=['#5a3a22','#3f4f2f','#4a3a2a','#2f4046','#6b4a2a','#46402f','#503a30'];
let view='list';try{view=localStorage.getItem('biblioteca_view')||'list'}catch(e){}
function toggleView(){view=view==='grid'?'list':'grid';try{localStorage.setItem('biblioteca_view',view)}catch(e){}render()}
function createLocalCol(key){
  let onSnap=null;
  const load=()=>{try{return JSON.parse(localStorage.getItem(key)||'[]')}catch(e){return []}};
  const persist=arr=>{localStorage.setItem(key,JSON.stringify(arr));emit(arr)};
  const emit=arr=>{
    if(!onSnap)return;
    const sorted=[...arr].sort((a,b)=>(b.criado||0)-(a.criado||0));
    onSnap({docs:sorted.map(x=>({id:x.id,data:()=>x}))});
  };
  return {
    orderBy(){return {onSnapshot(cb){onSnap=cb;emit(load())}}},
    doc(id){
      return {
        async set(data){const arr=load().filter(x=>x.id!==id);arr.push({id,...data});persist(arr)},
        async update(patch){const arr=load().map(x=>x.id===id?{...x,...patch}:x);persist(arr)},
        async delete(){persist(load().filter(x=>x.id!==id))}
      };
    }
  };
}
let idbPromise=null;
function openIdb(){
  return idbPromise||(idbPromise=new Promise((res,rej)=>{
    const req=indexedDB.open('BibliotecaConventoDB',3);
    req.onupgradeneeded=()=>{
      const db=req.result;
      if(!db.objectStoreNames.contains('livros'))db.createObjectStore('livros',{keyPath:'id'});
      if(!db.objectStoreNames.contains('logs'))db.createObjectStore('logs',{keyPath:'id'});
      if(!db.objectStoreNames.contains('pdfs'))db.createObjectStore('pdfs',{keyPath:'id'});
    };
    req.onsuccess=()=>res(req.result);
    req.onerror=()=>rej(req.error);
  }));
}
function createIdbCol(storeName,legacyKey){
  let onSnap=null;
  const tx=async(mode,fn)=>{
    const db=await openIdb();
    return new Promise((res,rej)=>{
      const t=db.transaction(storeName,mode),st=t.objectStore(storeName),r=fn(st);
      t.oncomplete=()=>res(r&&r.result!==undefined?r.result:undefined);
      t.onerror=()=>rej(t.error);
    });
  };
  const all=()=>tx('readonly',st=>st.getAll());
  const emit=async()=>{
    if(!onSnap)return;
    const arr=(await all())||[];
    arr.sort((a,b)=>(b.criado||0)-(a.criado||0));
    onSnap({docs:arr.map(x=>({id:x.id,data:()=>x}))});
  };
  const migrate=async()=>{
    try{
      if(!legacyKey)return;
      const cur=await all();
      if(cur&&cur.length)return;
      const raw=localStorage.getItem(legacyKey);
      if(!raw)return;
      const arr=JSON.parse(raw);
      if(Array.isArray(arr)&&arr.length)await tx('readwrite',st=>arr.forEach(x=>x&&x.id&&st.put(x)));
    }catch(e){}
  };
  return {
    orderBy(){return {onSnapshot(cb){onSnap=cb;migrate().then(emit).catch(()=>{})}}},
    doc(id){
      return {
        async set(data){await tx('readwrite',st=>st.put({id,...data}));await emit()},
        async update(patch){const cur=await tx('readonly',st=>st.get(id));if(cur){await tx('readwrite',st=>st.put({...cur,...patch,id}));await emit()}},
        async delete(){await tx('readwrite',st=>st.delete(id));await emit()}
      };
    }
  };
}
let supaLastSync=0,supaTimer=null,supaSyncing=false,supaLastErr='';
function hasAppSupaCfg(){return !!(getAppKey('SUPABASE_URL')&&getAppKey('SUPABASE_KEY'))}
function getSupaCfg(){
  try{
    const cu=getAppKey('SUPABASE_URL'),ck=getAppKey('SUPABASE_KEY');if(cu&&ck)return {url:cu.replace(/\/+$/,''),key:ck,fromApp:true};
    const raw=localStorage.getItem('biblioteca_supabase');
    if(!raw)return null;
    const p=JSON.parse(raw);
    return p&&p.url&&p.key?{url:String(p.url).replace(/\/+$/,''),key:String(p.key).trim(),fromApp:false}:null;
  }catch(e){return null}
}
function getSupaSession(){
  try{return JSON.parse(localStorage.getItem('biblioteca_supa_session')||'null')}catch(e){return null}
}
function saveSupaSession(sess){
  try{
    if(!sess||!sess.access_token){localStorage.removeItem('biblioteca_supa_session');return null}
    const exp=sess.expires_at?(+sess.expires_at<1e12?+sess.expires_at*1000:+sess.expires_at):(Date.now()+((+sess.expires_in||3600)*1000));
    const norm={access_token:String(sess.access_token),refresh_token:String(sess.refresh_token||''),expires_at:exp,email:String((sess.user&&sess.user.email)||sess.email||'')};
    localStorage.setItem('biblioteca_supa_session',JSON.stringify(norm));
    return norm;
  }catch(e){return null}
}
async function signInSupabaseWithGoogle(idToken){
  const cfg=getSupaCfg();
  if(!cfg)return '';
  const tok=String(idToken||(typeof localStorage!=='undefined'&&localStorage.getItem('biblioteca_google_id_token'))||'').trim();
  if(!tok)return '';
  try{
    const res=await fetch(cfg.url+'/auth/v1/token?grant_type=id_token',{
      method:'POST',
      headers:{apikey:cfg.key,'Content-Type':'application/json'},
      body:JSON.stringify({provider:'google',id_token:tok})
    });
    const txt=await res.text(),data=txt?JSON.parse(txt):null;
    if(!res.ok){
      const msg=(data&&(data.msg||data.error_description||data.error))||('HTTP '+res.status);
      supaLastErr='Autenticação Supabase falhou ('+msg+'). Verifique o provedor Google e "Skip nonce checks".';
      console.error('[Sync] '+supaLastErr,data);
      return '';
    }
    const saved=saveSupaSession(data);
    if(saved)supaLastErr='';
    return saved?saved.access_token:'';
  }catch(e){
    console.error('[Sync] Erro na autenticação Supabase com Google:',e);
    return '';
  }
}
async function refreshSupaSession(){
  const cfg=getSupaCfg(),sess=getSupaSession();
  if(!cfg)return '';
  if(!sess||!sess.refresh_token)return signInSupabaseWithGoogle();
  try{
    const res=await fetch(cfg.url+'/auth/v1/token?grant_type=refresh_token',{
      method:'POST',
      headers:{apikey:cfg.key,'Content-Type':'application/json'},
      body:JSON.stringify({refresh_token:sess.refresh_token})
    });
    if(!res.ok){
      console.warn('[Sync] Refresh token Supabase recusado (HTTP '+res.status+'). Tentando reautenticar via Google.');
      saveSupaSession(null);
      return signInSupabaseWithGoogle();
    }
    const txt=await res.text(),data=txt?JSON.parse(txt):null;
    const saved=saveSupaSession(data);
    return saved?saved.access_token:'';
  }catch(e){
    console.error('[Sync] Erro ao renovar sessão do Supabase:',e);
    return '';
  }
}
async function getValidSupaToken(forceRefresh=false){
  const sess=getSupaSession();
  if(!forceRefresh&&sess&&sess.access_token&&(!sess.expires_at||sess.expires_at-Date.now()>60000))return sess.access_token;
  if(sess&&sess.refresh_token)return refreshSupaSession();
  return signInSupabaseWithGoogle();
}
function signOutSupabase(){
  const cfg=getSupaCfg(),sess=getSupaSession();
  try{localStorage.removeItem('biblioteca_supa_session');localStorage.removeItem('biblioteca_google_id_token')}catch(e){}
  if(cfg&&sess&&sess.access_token){
    fetch(cfg.url+'/auth/v1/logout',{method:'POST',headers:{apikey:cfg.key,Authorization:'Bearer '+sess.access_token}}).catch(()=>{});
  }
}
async function supaReq(path,opts={},retried=false){
  const cfg=getSupaCfg();
  if(!cfg)return null;
  const tok=await getValidSupaToken(false);
  if(!tok){
    if(!supaLastErr)supaLastErr='Sessão de nuvem inativa. Clique em Sair e entre novamente com Google.';
    throw new Error(supaLastErr);
  }
  const headers={apikey:cfg.key,'Content-Type':'application/json',Authorization:'Bearer '+tok,...(opts.headers||{})};
  const res=await fetch(cfg.url+'/rest/v1/'+path,{...opts,headers});
  if(res.status===401&&!retried){
    const fresh=await getValidSupaToken(true);
    if(fresh&&fresh!==tok)return supaReq(path,opts,true);
  }
  if(!res.ok){
    let det='';
    try{const et=res.text?await res.text():'',ej=et?JSON.parse(et):null;det=ej&&(ej.message||ej.error||ej.code)?' ['+(ej.code?ej.code+': ':'')+(ej.message||ej.error)+']':(et?' ['+et.slice(0,120)+']':'')}catch(e){}
    supaLastErr=(res.status===401||res.status===403?'Acesso negado pelo Supabase (HTTP '+res.status+').':'Erro Supabase HTTP '+res.status)+det;
    console.error('[Sync] Erro na requisição Supabase ('+(opts.method||'GET')+' '+path+' -> HTTP '+res.status+'):'+(det||' sem detalhes'));
    throw new Error('Supabase HTTP '+res.status+det);
  }
  supaLastErr='';
  const txt=await res.text();
  return txt?JSON.parse(txt):null;
}
function createSupaCol(table,baseCol){
  let localItems=[];
  const syncKey=table==='logs'?'biblioteca_synced_v2_logs':'biblioteca_synced_ids_'+table;
  const getSynced=()=>{try{return new Set(JSON.parse(localStorage.getItem(syncKey)||'[]'))}catch(e){return new Set()}};
  const saveSynced=s=>{try{localStorage.setItem(syncKey,JSON.stringify([...s]))}catch(e){}};
  const markSynced=id=>{const s=getSynced();s.add(id);saveSynced(s)};
  const unmarkSynced=id=>{const s=getSynced();s.delete(id);saveSynced(s)};
  const upsertRemote=(id,doc)=>{
    const ts=+doc.updated_at||+doc.criado||Date.now();
    const payload={...doc,id,updated_at:ts};
    const prefer=table==='logs'?'resolution=ignore-duplicates,return=minimal':'resolution=merge-duplicates,return=minimal';
    return supaReq(table+'?on_conflict=id',{method:'POST',headers:{Prefer:prefer},body:JSON.stringify({id,data:payload,updated_at:ts})}).then(()=>{markSynced(id);return true}).catch(e=>{console.error('[Sync] Erro ao enviar registro ('+table+'/'+id+'):',e);return false});
  };
  const deleteRemote=(id)=>{
    if(table==='logs')return Promise.resolve(true);
    return supaReq(table+'?id=eq.'+encodeURIComponent(id),{method:'DELETE'}).then(()=>{unmarkSynced(id);return true}).catch(e=>{console.error('[Sync] Erro ao remover registro ('+table+'/'+id+'):',e);return false});
  };
  return {
    orderBy(f,d){
      const q=baseCol.orderBy(f,d);
      return {
        onSnapshot(cb){
          q.onSnapshot(sn=>{
            localItems=sn.docs.map(x=>({id:x.id,...x.data()}));
            cb(sn);
          });
        }
      };
    },
    doc(id){
      const bDoc=baseCol.doc(id);
      return {
        async set(data){
          const ts=+data.updated_at||Date.now(),next={...data,id,updated_at:ts};
          await bDoc.set(next);
          await upsertRemote(id,next);
        },
        async update(patch){
          const ts=+patch.updated_at||Date.now();
          await bDoc.update({...patch,updated_at:ts});
          const cur=localItems.find(x=>x.id===id);
          if(cur&&table!=='logs')await upsertRemote(id,{...cur,...patch,id,updated_at:ts});
        },
        async delete(){
          unmarkSynced(id);
          await bDoc.delete();
          await deleteRemote(id);
        }
      };
    },
    async pull(){
      const query=table==='logs'?'logs?select=id,data,updated_at&order=updated_at.desc&limit=250':table+'?select=id,data,updated_at';
      const rows=await supaReq(query);
      if(!Array.isArray(rows))return;
      const synced=getSynced();
      const remoteMap=new Map();
      let minRemoteTs=Infinity;
      for(const r of rows){
        if(!r||!r.id||!r.data)continue;
        const rTs=+r.updated_at||+r.data.updated_at||0;
        if(rTs<minRemoteTs)minRemoteTs=rTs;
        remoteMap.set(r.id,rTs);
        synced.add(r.id);
        const loc=localItems.find(x=>x&&x.id===r.id);
        const lTs=loc?(+loc.updated_at||+loc.criado||0):-1;
        if(!loc||rTs>=lTs){
          await baseCol.doc(r.id).set({...r.data,id:r.id,updated_at:rTs});
        }else if(table!=='logs'&&lTs>rTs){
          await upsertRemote(r.id,{...loc,updated_at:lTs});
        }
      }
      for(const loc of [...localItems]){
        if(!loc||!loc.id||remoteMap.has(loc.id))continue;
        const lTs=+loc.updated_at||+loc.criado||0;
        if(table==='logs'&&synced.has(loc.id)&&rows.length>=250&&lTs<minRemoteTs)continue;
        if(table!=='logs'&&synced.has(loc.id)){
          synced.delete(loc.id);
          await baseCol.doc(loc.id).delete();
        }else{
          const ok=await upsertRemote(loc.id,loc);
          if(ok)synced.add(loc.id);
        }
      }
      saveSynced(synced);
    }
  };
}
async function syncNow(silent=false){
  const cfg=getSupaCfg();
  if(!cfg||supaSyncing)return;
  if(silent&&!currentUser)return;
  supaSyncing=true;
  try{
    const tok=await getValidSupaToken(false);
    if(!tok){
      if(!supaLastErr)supaLastErr='Sessão de nuvem inativa. Clique em Sair e entre novamente com Google.';
      if(!silent){
        console.warn('[Sync] '+supaLastErr);
        toast(supaLastErr);
      }
      if($('p4')&&!$('p4').hidden)renderProfile();
      return;
    }
    if(col&&col.pull)await col.pull();
    if(logsCol&&logsCol.pull)await logsCol.pull();
    await syncPendingPdfs();
    supaLastSync=Date.now();
    supaLastErr='';
    if(!silent)toast('Sincronizado com Supabase ✔');
    if($('p4')&&!$('p4').hidden)renderProfile();
  }catch(e){
    console.error('[Sync] Falha na sincronização com Supabase:',e,supaLastErr||'');
    if(!silent)toast(supaLastErr||'Erro ao sincronizar com Supabase');
    if($('p4')&&!$('p4').hidden)renderProfile();
  }finally{supaSyncing=false}
}
// ===== PDFs: armazenamento local (IndexedDB) + Supabase Storage (bucket privado "pdfs") =====
const PDF_MAX=50*1024*1024,PDF_BUCKET='pdfs';
function fmtBytes(n){n=+n||0;return n>=1048576?(n/1048576).toFixed(1).replace('.',',')+' MB':Math.max(1,Math.round(n/1024))+' KB'}
function newPdfId(){return 'pdf_'+Date.now()+'_'+Math.random().toString(36).slice(2,8)+'.pdf'}
function pdfTitleFromName(n){return String(n||'').replace(/\.pdf$/i,'').replace(/[_]+/g,' ').replace(/\s+/g,' ').trim()}
async function validatePdf(f){
  if(!f)return 'Selecione um arquivo PDF.';
  if(!(f.type==='application/pdf'||/\.pdf$/i.test(f.name||'')))return 'O arquivo precisa estar no formato PDF.';
  if(f.size>PDF_MAX)return 'PDF muito grande ('+fmtBytes(f.size)+'). O limite é 50 MB.';
  try{const head=await f.slice(0,5).text();if(head&&!head.startsWith('%PDF'))return 'Este arquivo não parece ser um PDF válido.'}catch(e){}
  return '';
}
async function pdfLocal(op,id,blob){
  if(typeof indexedDB==='undefined')return undefined;
  const db=await openIdb();
  return new Promise((res,rej)=>{
    const t=db.transaction('pdfs',op==='get'?'readonly':'readwrite'),st=t.objectStore('pdfs');
    const r=op==='get'?st.get(id):op==='put'?st.put({id,blob}):st.delete(id);
    t.oncomplete=()=>res(r&&r.result);
    t.onerror=()=>rej(t.error);
  });
}
async function supaStorageReq(method,path,body,headers={},retried=false){
  const cfg=getSupaCfg();
  if(!cfg)throw new Error('Supabase não configurado');
  const tok=await getValidSupaToken(retried);
  if(!tok)throw new Error('Sessão de nuvem inativa');
  const res=await fetch(cfg.url+'/storage/v1/'+path,{method,headers:{apikey:cfg.key,Authorization:'Bearer '+tok,...headers},body});
  if(res.status===401&&!retried)return supaStorageReq(method,path,body,headers,true);
  if(!res.ok){let t='';try{t=await res.text()}catch(e){}throw new Error('Storage HTTP '+res.status+(t?' ['+t.slice(0,160)+']':''))}
  return res;
}
const uploadPdfRemote=(id,blob)=>supaStorageReq('POST','object/'+PDF_BUCKET+'/'+encodeURIComponent(id),blob,{'Content-Type':'application/pdf','x-upsert':'true','cache-control':'3600'});
const downloadPdfRemote=id=>supaStorageReq('GET','object/authenticated/'+PDF_BUCKET+'/'+encodeURIComponent(id)).then(r=>r.blob());
const deletePdfRemote=id=>supaStorageReq('DELETE','object/'+PDF_BUCKET+'/'+encodeURIComponent(id));
async function storePdf(file){
  const id=newPdfId(),blob=new Blob([file],{type:'application/pdf'});
  let local=false,remoto=false;
  try{await pdfLocal('put',id,blob);local=true}catch(e){console.warn('[PDF] Falha ao guardar PDF localmente:',e)}
  if(getSupaCfg()){
    try{await uploadPdfRemote(id,blob);remoto=true}
    catch(e){console.warn('[PDF] Envio para a nuvem adiado:',e)}
  }
  if(!local&&!remoto)throw new Error('Não foi possível armazenar o PDF neste aparelho.');
  return {id,nome:String(file.name||'documento.pdf'),tamanho:file.size||blob.size,remoto,enviadoEm:Date.now(),enviadoPor:currentUser||''};
}
async function removePdfFiles(meta){
  if(!meta||!meta.id)return;
  try{await pdfLocal('delete',meta.id)}catch(e){}
  if(meta.remoto&&getSupaCfg()){try{await deletePdfRemote(meta.id)}catch(e){console.warn('[PDF] Falha ao remover PDF da nuvem:',e)}}
}
async function getPdfBlob(meta){
  if(!meta||!meta.id)return null;
  try{const rec=await pdfLocal('get',meta.id);if(rec&&rec.blob)return rec.blob}catch(e){}
  if(!getSupaCfg())return null;
  const blob=await downloadPdfRemote(meta.id);
  try{await pdfLocal('put',meta.id,blob)}catch(e){}
  return blob;
}
async function openPdf(id,download=false){
  const b=books.find(x=>x.id===id);
  if(!b||!b.pdf){toast('Esta obra não possui PDF');return}
  const w=!download&&typeof window!=='undefined'&&window.open?window.open('','_blank'):null;
  toast(download?'Preparando download…':'Abrindo PDF…');
  let blob=null;
  try{blob=await getPdfBlob(b.pdf)}catch(e){console.warn('[PDF] Falha ao baixar PDF:',e)}
  if(!blob){
    if(w)w.close();
    toast(b.pdf.remoto?'Não foi possível baixar o PDF. Verifique sua conexão.':'O PDF ainda não foi enviado para a nuvem pelo aparelho que o cadastrou.','','',4200);
    return;
  }
  const url=URL.createObjectURL(new Blob([blob],{type:'application/pdf'}));
  if(w&&!download){
    try{w.location.href=url}catch(e){window.open(url,'_blank')}
  }else{
    const a=document.createElement('a');a.href=url;a.rel='noopener';
    if(download)a.download=b.pdf.nome||'documento.pdf';else a.target='_blank';
    document.body.appendChild(a);a.click();a.remove();
  }
  setTimeout(()=>URL.revokeObjectURL(url),120000);
}
async function syncPendingPdfs(){
  if(!getSupaCfg()||!col)return;
  for(const b of books.filter(x=>x.pdf&&x.pdf.id&&!x.pdf.remoto)){
    try{
      const rec=await pdfLocal('get',b.pdf.id);
      if(!rec||!rec.blob)continue;
      await uploadPdfRemote(b.pdf.id,rec.blob);
      await col.doc(b.id).update({pdf:{...b.pdf,remoto:true}});
    }catch(e){console.warn('[PDF] Envio pendente falhou ('+b.id+'):',e)}
  }
}
async function pickPdf(inp){
  const f=inp.files&&inp.files[0];
  if(!f){clearPdfPick();return}
  const err=await validatePdf(f);
  if(err){inp.value='';pdfFile=null;say('pdfMsg',err,'warn');return}
  pdfFile=f;
  say('pdfMsg','PDF selecionado: '+f.name+' ('+fmtBytes(f.size)+')','ok');
  if($('pdfRm'))$('pdfRm').hidden=false;
  if($('titulo')&&!$('titulo').value.trim()){$('titulo').value=pdfTitleFromName(f.name);$('titulo').focus()}
}
function clearPdfPick(){
  pdfFile=null;
  if($('pdfInp'))$('pdfInp').value='';
  if($('pdfRm'))$('pdfRm').hidden=true;
  if($('pdfMsg'))say('pdfMsg','');
}
async function pickEditPdf(inp){
  const f=inp.files&&inp.files[0];if(!f)return;
  const err=await validatePdf(f);
  if(err){inp.value='';say('editMsg',err,'warn');return}
  editPdf={action:'new',file:f};
  renderEditPdfState();
}
function removeEditPdf(){editPdf={action:'remove'};if($('ePdf'))$('ePdf').value='';renderEditPdfState()}
function renderEditPdfState(){
  const el=$('ePdfState');if(!el)return;
  const b=books.find(x=>x.id===openBookId),cur=b&&b.pdf;
  const act=editPdf&&editPdf.action;
  if(act==='new')el.innerHTML=`Novo PDF: <b>${esc(editPdf.file.name)}</b> (${fmtBytes(editPdf.file.size)})${cur?' · substituirá o atual':''}`;
  else if(act==='remove')el.innerHTML=cur?`O PDF <b>${esc(cur.nome)}</b> será removido ao salvar.`:'Nenhum PDF anexado.';
  else el.innerHTML=cur?`Atual: <b>${esc(cur.nome)}</b> (${fmtBytes(cur.tamanho)})`:'Nenhum PDF anexado.';
  const rm=$('ePdfRm');if(rm)rm.hidden=!(cur&&act!=='remove')&&act!=='new';
}
async function saveSupabaseCfg(){
  const url=($('sbUrlInput')&&$('sbUrlInput').value||'').trim().replace(/\/+$/,'');
  const key=($('sbKeyInput')&&$('sbKeyInput').value||'').trim();
  if(!url||!key){say('sbStatus','Informe a URL e a Publishable / Anon Key do Supabase.','warn');return}
  try{localStorage.setItem('biblioteca_supabase',JSON.stringify({url,key}))}catch(e){}
  say('sbStatus','Conectando ao Supabase…');
  await signInSupabaseWithGoogle();
  await syncNow(false);
  if(supaLastSync){
    await addLog('Perfil','Sincronização Supabase configurada');
    if(!supaTimer)supaTimer=setInterval(()=>syncNow(true),30000);
  }
  renderProfile();
}
function clearSupabaseCfg(){
  try{
    localStorage.removeItem('biblioteca_supabase');
    localStorage.removeItem('biblioteca_supa_session');
    localStorage.removeItem('biblioteca_synced_ids_livros');
    localStorage.removeItem('biblioteca_synced_ids_logs');
  }catch(e){}
  supaLastSync=0;supaLastErr='';
  if(supaTimer){clearInterval(supaTimer);supaTimer=null}
  if($('sbUrlInput'))$('sbUrlInput').value='';
  if($('sbKeyInput'))$('sbKeyInput').value='';
  renderProfile();
  toast('Supabase desconectado');
}
async function useLocalDb(){
  const key='biblioteca_convento_livros',logKey='biblioteca_convento_logs';
  let bCol,lCol;
  if(typeof indexedDB!=='undefined'){
    try{bCol=createIdbCol('livros',key);lCol=createIdbCol('logs',logKey)}catch(e){}
  }
  if(!bCol){bCol=createLocalCol(key);lCol=createLocalCol(logKey)}
  col=createSupaCol('livros',bCol);
  logsCol=createSupaCol('logs',lCol);
  col.orderBy('criado','desc').onSnapshot(sn=>{$('dbBanner').hidden=true;books=sn.docs.map(d=>({id:d.id,...d.data()}));render()});
  logsCol.orderBy('criado','desc').onSnapshot(sn=>{logs=sn.docs.map(d=>({id:d.id,...d.data()}));renderHome();renderLogs()});
  if(getSupaCfg()){
    syncNow(true);
    if(!supaTimer)supaTimer=setInterval(()=>syncNow(true),30000);
  }
}
function getUsers(){try{return JSON.parse(localStorage.getItem('biblioteca_users')||'{}')}catch(e){return {}}}
function saveUsers(u){try{localStorage.setItem('biblioteca_users',JSON.stringify(u))}catch(e){}}
function getAppKey(k){try{return String((typeof window!=='undefined'&&((window.APP_CONFIG&&window.APP_CONFIG[k])||window[k]))||'').trim()}catch(e){return ''}}
function getGoogleCid(){try{return getAppKey('GOOGLE_CLIENT_ID')||String(localStorage.getItem('biblioteca_google_cid')||'').trim()}catch(e){return ''}}
function parseJwt(token){
  try{
    const part=String(token||'').split('.')[1];
    if(!part)return {};
    const b64=part.replace(/-/g,'+').replace(/_/g,'/');
    const json=decodeURIComponent(atob(b64).split('').map(c=>'%'+('00'+c.charCodeAt(0).toString(16)).slice(-2)).join(''));
    return JSON.parse(json)||{};
  }catch(e){return {}}
}
function toggleGoogleCfg(force){
  const box=$('gCfgBox');if(!box)return;
  box.hidden=typeof force==='boolean'?!force:!box.hidden;
  if(!box.hidden&&$('gCidInput')){$('gCidInput').value=getGoogleCid();$('gCidInput').focus()}
}
function saveGoogleCid(){
  const cid=($('gCidInput')&&$('gCidInput').value||'').trim();
  if(!cid){say('gStatus','Informe um Client ID válido.','warn');return}
  try{localStorage.setItem('biblioteca_google_cid',cid)}catch(e){}
  toggleGoogleCfg(false);
  initGoogleSignIn();
  toast('Client ID salvo ✔');
}
function clearGoogleCid(){
  try{localStorage.removeItem('biblioteca_google_cid')}catch(e){}
  if($('gCidInput'))$('gCidInput').value='';
  initGoogleSignIn();
}
function showOfficialGoogleBtn(){
  const wrap=$('gBtnWrap'),fb=$('gFallbackBtn');
  const cid=getGoogleCid();
  const g=typeof window!=='undefined'&&window.google&&window.google.accounts&&window.google.accounts.id;
  if(!wrap||!cid||!g)return false;
  try{
    const btnW=Math.min(360,Math.max(200,(wrap.parentElement&&wrap.parentElement.clientWidth)||320));
    wrap.hidden=false;
    wrap.innerHTML='';
    g.renderButton(wrap,{theme:'filled_black',size:'large',text:'signin_with',shape:'rectangular',width:btnW});
    lastGsiW=btnW;
    if(fb)fb.hidden=true;
    return true;
  }catch(e){return false}
}
function triggerGoogleSetup(){
  const cid=getGoogleCid();
  const g=typeof window!=='undefined'&&window.google&&window.google.accounts&&window.google.accounts.id;
  if(cid&&g){
    initGoogleSignIn();
    try{
      say('loginMsg','');
      g.prompt();
      return;
    }catch(e){
      if(showOfficialGoogleBtn())return;
    }
  }
  say('loginMsg',cid?'Login com Google indisponível sem conexão.':'Login com Google ainda não habilitado. Entre com seu nome.','warn');
}
async function handleGoogleCredential(resp){
  const idTok=String(resp&&resp.credential||'').trim();
  const p=parseJwt(idTok);
  const nome=String(p.name||p.email||'').trim();
  if(!nome){say('loginMsg','Não foi possível ler os dados da conta Google.','warn');return}
  const email=String(p.email||'').trim(),foto=String(p.picture||'').trim();
  const users=getUsers();
  const prev=users[nome]||{};
  users[nome]={...prev,email,foto,tipo:'google',criado:prev.criado||Date.now()};
  saveUsers(users);
  currentUser=nome;
  try{
    localStorage.setItem('biblioteca_user',nome);
    if(idTok)localStorage.setItem('biblioteca_google_id_token',idTok);
  }catch(e){}
  say('loginMsg','');
  renderAuth();tab(0);
  if(getSupaCfg()&&idTok){
    await signInSupabaseWithGoogle(idTok);
    await syncNow(true);
  }
  addLog('Acesso','Entrou com Google'+(email?' ('+email+')':''));
}
let lastGsiW=0,gsiInitialized=false,gsiResizeT=0;
function initGoogleSignIn(){
  if(currentUser)return;
  const wrap=$('gBtnWrap'),fb=$('gFallbackBtn'),st=$('gStatus'),blk=$('googleLoginBlock');
  if(!wrap||!fb)return;
  if(blk)blk.hidden=false;
  const cid=getGoogleCid();
  const g=typeof window!=='undefined'&&window.google&&window.google.accounts&&window.google.accounts.id;
  if(cid&&g){
    try{
      if(!gsiInitialized){
        g.initialize({client_id:cid,callback:handleGoogleCredential,use_fedcm_for_prompt:true});
        gsiInitialized=true;
      }
      if(!wrap.hidden&&wrap.childElementCount){
        showOfficialGoogleBtn();
        return;
      }
      wrap.hidden=true;
      wrap.innerHTML='';
      fb.hidden=false;
      return;
    }catch(e){}
  }
  lastGsiW=0;
  wrap.hidden=true;
  wrap.innerHTML='';
  fb.hidden=false;
  if(st)st.hidden=true;
}
if(typeof addEventListener==='function')addEventListener('resize',()=>{
  if(currentUser)return;
  clearTimeout(gsiResizeT);
  gsiResizeT=setTimeout(initGoogleSignIn,150);
});
function openWhatsNew(){const m=$('newsModal');if(m)m.hidden=false}
function closeWhatsNew(){const m=$('newsModal');if(m)m.hidden=true;try{localStorage.setItem('biblioteca_seen_version',APP_VERSION)}catch(e){}}
function maybeShowWhatsNew(){if(!currentUser)return;try{if(localStorage.getItem('biblioteca_seen_version')!==APP_VERSION)openWhatsNew()}catch(e){}}
function renderAuth(){
  const logged=!!currentUser;
  $('loginView').hidden=logged;
  $('appView').hidden=!logged;
  if(logged){
    $('userLabel').textContent=currentUser;
    const u=getUsers()[currentUser],av=$('userAvatar');
    if(av){
      if(u&&u.foto){av.src=u.foto;av.hidden=false}
      else{av.hidden=true;av.removeAttribute('src')}
    }
    renderHome();
    maybeShowWhatsNew();
    return;
  }
  initGoogleSignIn();
}
function logout(){
  const who=currentUser;
  if(who)addLog('Acesso','Saiu do sistema');
  signOutSupabase();
  currentUser='';lastGsiW=0;
  try{localStorage.removeItem('biblioteca_user')}catch(e){}
  renderAuth();
}
try{
  const saved=localStorage.getItem('biblioteca_user')||'';
  const su=saved&&getUsers()[saved];
  if(su&&su.tipo==='google')currentUser=saved;
  else if(saved)localStorage.removeItem('biblioteca_user');
}catch(e){}
renderAuth();
async function addLog(acao,detalhes,livro=''){
  if(!logsCol)return;
  try{
    const id='l'+Date.now()+'_'+Math.random().toString(36).slice(2,6);
    await logsCol.doc(id).set({acao,detalhes,livro,usuario:currentUser||'Sistema',criado:Date.now()});
  }catch(e){}
}
(async()=>{
  if(!window.claude){useLocalDb();return}
  const t=setTimeout(()=>{if(!col){const b=$('dbBanner');b.hidden=false;b.textContent='Banco de dados indisponível no momento. Verifique sua conexão.'}},10000);
  try{
    const db=await claude.use('db');
    if(!db){clearTimeout(t);useLocalDb();return}
    col=db.collection('livros');
    col.orderBy('criado','desc').onSnapshot(sn=>{clearTimeout(t);$('dbBanner').hidden=true;books=sn.docs.map(d=>({id:d.id,...d.data()}));render()},e=>{$('dbBanner').hidden=false;$('dbBanner').textContent='Erro ao ler o acervo ('+e.code+').'});
  }catch(e){clearTimeout(t);useLocalDb()}
})();
function applyTheme(t){
  try{
    if(t==='light'||t==='dark'){document.documentElement.dataset.theme=t;localStorage.setItem('biblioteca_theme',t)}
    else{delete document.documentElement.dataset.theme;localStorage.removeItem('biblioteca_theme')}
  }catch(e){}
}
try{applyTheme(localStorage.getItem('biblioteca_theme')||'')}catch(e){}
function setTheme(t){
  applyTheme(t);
  renderProfile();
  toast('Tema atualizado ✔');
}
function applyFontSize(f){
  try{
    if(f==='lg'){document.documentElement.dataset.font='lg';localStorage.setItem('biblioteca_font','lg')}
    else{delete document.documentElement.dataset.font;localStorage.removeItem('biblioteca_font')}
  }catch(e){}
}
try{applyFontSize(localStorage.getItem('biblioteca_font')||'')}catch(e){}
function setFontSize(f){
  applyFontSize(f);
  renderProfile();
  toast('Tamanho da letra atualizado ✔');
}
function applyAccent(a){
  try{
    if(a==='bronze'||a==='terracota'||a==='borgonha'){document.documentElement.dataset.accent=a;localStorage.setItem('biblioteca_accent',a)}
    else{delete document.documentElement.dataset.accent;localStorage.removeItem('biblioteca_accent')}
  }catch(e){}
}
try{
  const pCor=typeof location!=='undefined'?new URLSearchParams(location.search).get('cor'):'';
  applyAccent(pCor||localStorage.getItem('biblioteca_accent')||'');
}catch(e){}
function setAccent(a){
  applyAccent(a);
  renderProfile();
  toast('Cor de destaque atualizada ✔');
}
function renderProfile(){
  if(!currentUser)return;
  const users=getUsers(),u=users[currentUser]||{};
  const av=$('profAv');
  if(av)av.innerHTML=u.foto?`<img src="${esc(u.foto)}" alt="${esc(currentUser)}">`:esc(currentUser.charAt(0).toUpperCase()||'?');
  $('profName').textContent=currentUser;
  const parts=['Conta Google'];
  if(u.email)parts.push(u.email);
  if(u.role)parts.push(u.role);
  if(u.criado)parts.push('Desde '+new Date(u.criado).toLocaleDateString('pt-BR'));
  $('profMeta').textContent=parts.join(' · ');
  const myBooks=books.filter(b=>b.criadoPor===currentUser).length;
  const myLogs=logs.filter(l=>l.usuario===currentUser);
  const myLoans=myLogs.filter(l=>l.acao==='Empréstimo').length;
  $('profKpis').innerHTML=`<div class="kpi"><b>${myBooks}</b><span>Obras cadastradas</span></div><div class="kpi"><b>${myLoans}</b><span>Empréstimos feitos</span></div><div class="kpi"><b>${myLogs.length}</b><span>Registros no log</span></div>`;
  const mine=[],meLow=currentUser.toLowerCase();
  books.forEach(b=>(b.emp||[]).forEach((p,i)=>{const inf=loanInfo(p);if((inf.nome||'').toLowerCase()===meLow)mine.push({b,p,i,inf})}));
  if($('profLoansTitle'))$('profLoansTitle').textContent=mine.length?`Livros comigo agora (${mine.length})`:'Livros comigo agora';
  if($('profLoans'))$('profLoans').innerHTML=mine.length?mine.map(({b,p,i,inf})=>`<div class="loan${inf.atraso>0?' late':''}"><span class="loan-main"><button type="button" class="loan-link" onclick="openBook('${b.id}')">${esc(b.titulo)}</button> · ${loanTagHtml(p)}</span><span class="loan-acts"><button type="button" class="btn alt sm" onclick="renewLoan('${b.id}',${i})">+15d</button><button type="button" class="btn alt sm" onclick="ret('${b.id}',${i})">Devolvido</button></span></div>`).join(''):'<p class="msg">Você não possui nenhum livro emprestado no momento.</p>';
  $('profNomeInput').value=currentUser;
  $('profRoleInput').value=u.role||'';
  say('profMsg','');
  let th='';try{th=localStorage.getItem('biblioteca_theme')||''}catch(e){}
  $('thAuto').classList.toggle('on',!th);
  $('thLight').classList.toggle('on',th==='light');
  $('thDark').classList.toggle('on',th==='dark');
  let fn='';try{fn=localStorage.getItem('biblioteca_font')||''}catch(e){}
  if($('fnStd'))$('fnStd').classList.toggle('on',!fn);
  if($('fnLg'))$('fnLg').classList.toggle('on',fn==='lg');
  let ac='';try{ac=localStorage.getItem('biblioteca_accent')||''}catch(e){}
  if($('acDefault'))$('acDefault').classList.toggle('on',!ac);
  if($('acBronze'))$('acBronze').classList.toggle('on',ac==='bronze');
  if($('acTerracota'))$('acTerracota').classList.toggle('on',ac==='terracota');
  if($('acBorgonha'))$('acBorgonha').classList.toggle('on',ac==='borgonha');
  const sb=getSupaCfg(),sess=getSupaSession();
  if($('supaCard'))$('supaCard').hidden=!sb;
  if($('sbSyncBtn'))$('sbSyncBtn').hidden=!sb;
  if($('sbStatus')&&sb){
    if(supaLastErr)say('sbStatus',supaLastErr,'warn');
    else{
      const authLbl=sess&&sess.access_token?'autenticado via Google':'aguardando autenticação';
      const syncLbl=supaLastSync?' · última sinc: '+new Date(supaLastSync).toLocaleTimeString('pt-BR'):'';
      say('sbStatus','Acervo sincronizado ('+authLbl+')'+syncLbl,'ok');
    }
  }
  const recent=myLogs.slice(0,8);
  $('profLogs').innerHTML=recent.length?recent.map(l=>`<div class="log-row"><div class="log-top"><span class="log-act">${esc(l.acao)}${l.livro?' · '+esc(l.livro):''}</span><span class="log-time">${new Date(l.criado||0).toLocaleString('pt-BR')}</span></div><div class="log-det">${esc(l.detalhes||'')}</div></div>`).join(''):'<p class="msg">Nenhuma atividade registrada ainda para este usuário.</p>';
}
async function saveProfile(){
  const novo=$('profNomeInput').value.trim(),role=$('profRoleInput').value.trim();
  if(!novo){say('profMsg','Informe o nome de exibição.','warn');return}
  const users=getUsers(),oldName=currentUser,prev=users[oldName]||{criado:Date.now(),tipo:'google'};
  if(novo!==oldName&&users[novo]){say('profMsg','Já existe outro usuário com o nome “'+novo+'”.','warn');return}
  const diffs=[];
  if(novo!==oldName)diffs.push('Nome: '+oldName+' → '+novo);
  if((prev.role||'')!==role)diffs.push('Função: '+(prev.role||'vazio')+' → '+(role||'vazio'));
  const next={...prev,role};
  if(novo!==oldName)delete users[oldName];
  users[novo]=next;
  saveUsers(users);
  currentUser=novo;
  try{localStorage.setItem('biblioteca_user',novo)}catch(e){}
  if(novo!==oldName){
    if(col)for(const b of books)if(b.criadoPor===oldName)await col.doc(b.id).update({criadoPor:novo});
    if(logsCol)for(const l of logs)if(l.usuario===oldName)await logsCol.doc(l.id).update({usuario:novo});
  }
  renderAuth();
  renderProfile();
  if(diffs.length)await addLog('Perfil',diffs.join('; '));
  toast('Perfil salvo ✔');
}
function tab(n){[0,1,2,3,4].forEach(i=>{$('p'+i).hidden=i!==n;const b=$('t'+i);b.classList.toggle('on',i===n);if(b.setAttribute)b.setAttribute('aria-selected',String(i===n))});if(n===0)renderHome();if(n===2)render();if(n===3)renderLogs();if(n===4)renderProfile();if(typeof scrollTo==='function')scrollTo(0,0)}
function goCatalog(f,q){filt=f||'all';if($('q'))$('q').value=q?String(q).trim():'';if($('homeQ'))$('homeQ').value='';tab(2)}
function startLendFlow(){goCatalog('in','');if($('q'))$('q').focus();toast('Escolha um livro disponível para emprestar')}
function startPdfFlow(){tab(1);if($('pdfInp'))$('pdfInp').click()}
function esc(s){return String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))}
function say(id,t,c){const m=$(id);m.textContent=t;m.className='msg '+(c||'')}
function normIsbn(s){return String(s||'').toUpperCase().replace(/[^0-9X]/g,'')}
function isValidIsbn10(s){
  if(!/^\d{9}[\dX]$/.test(s))return false;
  let sum=0;for(let i=0;i<10;i++)sum+=(10-i)*(s[i]==='X'?10:+s[i]);
  return sum%11===0;
}
function isValidIsbn13(s){
  if(!/^(978|979)\d{10}$/.test(s))return false;
  let sum=0;for(let i=0;i<13;i++)sum+=(+s[i])*(i%2?3:1);
  return sum%10===0;
}
function isbn10to13(s){
  const core='978'+s.slice(0,9);let sum=0;
  for(let i=0;i<12;i++)sum+=(+core[i])*(i%2?3:1);
  return core+((10-(sum%10))%10);
}
function isbn13to10(s){
  if(!s.startsWith('978'))return '';
  const core=s.slice(3,12);let sum=0;
  for(let i=0;i<9;i++)sum+=(+core[i])*(10-i);
  const r=(11-(sum%11))%11;
  return core+(r===10?'X':String(r));
}
function isbnVariants(code){
  if(isValidIsbn10(code))return [code,isbn10to13(code)];
  if(isValidIsbn13(code)){const a=isbn13to10(code);return a?[code,a]:[code]}
  return code?[code]:[];
}
function parseIsbn(raw){
  const code=normIsbn(raw);
  if(code.length===10)return {code,valid:isValidIsbn10(code),variants:isbnVariants(code)};
  if(code.length===13)return {code,valid:isValidIsbn13(code),variants:isbnVariants(code)};
  return {code,valid:false,variants:[]};
}
function resizePhoto(inp,cb){
  const f=inp.files&&inp.files[0];if(!f)return;
  const img=new Image();img.onload=()=>{
    const k=Math.min(1,480/Math.max(img.width,img.height)),c=document.createElement('canvas');
    c.width=Math.round(img.width*k);c.height=Math.round(img.height*k);
    c.getContext('2d').drawImage(img,0,0,c.width,c.height);
    URL.revokeObjectURL(img.src);cb(c.toDataURL('image/jpeg',0.72));
  };
  img.src=URL.createObjectURL(f);
}
function pickPhoto(inp){
  resizePhoto(inp,url=>{photo=url;$('prev').src=photo;$('prev').hidden=false;$('readBtn').hidden=false});
}
function pickEditPhoto(inp){
  resizePhoto(inp,url=>{editPhoto=url;const p=$('ePrev');if(p){p.src=url;p.hidden=false}const rm=$('eRmCov');if(rm)rm.hidden=false});
}
let stream=null,scanning=false,bdPromise=null;
function ensureBarcodeDetector(){
  if(typeof window!=='undefined'&&'BarcodeDetector' in window)return Promise.resolve(true);
  if(typeof document==='undefined'||!document.createElement)return Promise.resolve(false);
  return bdPromise||(bdPromise=new Promise(res=>{
    const s=document.createElement('script');
    s.src='https://fastly.jsdelivr.net/npm/barcode-detector@2/dist/umd/ponyfill.min.js';
    s.onload=()=>{
      if(typeof window!=='undefined'&&!('BarcodeDetector' in window)){
        const poly=(window.BarcodeDetectorPolyfill&&window.BarcodeDetectorPolyfill.BarcodeDetector)||window.BarcodeDetectorPonyfill;
        if(poly)window.BarcodeDetector=poly;
      }
      res(typeof window!=='undefined'&&'BarcodeDetector' in window);
    };
    s.onerror=()=>res(false);
    if(document.head)document.head.appendChild(s);else res(false);
  }));
}
async function startScan(){
  if(scanning){stopScan();return}
  if(!('BarcodeDetector' in window)){
    say('scanMsg','Preparando leitor de câmera…');
    const ok=await ensureBarcodeDetector();
    if(!ok){say('scanMsg','Este navegador não pôde iniciar o leitor de código de barras. Digite o ISBN ou busque pelo título.','warn');return}
  }
  try{
    stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'}});
  }catch(e){say('scanMsg','Não foi possível abrir a câmera. Permita o acesso ou digite o ISBN.','warn');return}
  const v=$('vid');v.srcObject=stream;v.hidden=false;await v.play();
  scanning=true;$('scanBtn').textContent='✖ Parar câmera';say('scanMsg','Procurando código…');
  const det=new BarcodeDetector({formats:['ean_13','ean_8','upc_a']});
  const loop=async()=>{
    if(!scanning)return;
    try{
      const r=await det.detect(v);
      if(r.length){
        const hit=r.find(x=>parseIsbn(x.rawValue).valid)||r[0];
        const code=hit.rawValue;
        stopScan();$('isbn').value=code;if(navigator.vibrate)navigator.vibrate(120);lookup(code);return;
      }
    }catch(e){}
    setTimeout(loop,250);
  };loop();
}
function stopScan(){scanning=false;if(stream)stream.getTracks().forEach(t=>t.stop());$('vid').srcObject=null;$('vid').hidden=true;$('scanBtn').textContent='Escanear código de barras'}

function joinTitle(t,sub){
  t=(t||'').trim();sub=(sub||'').trim();
  if(!sub||t.toLowerCase().includes(sub.toLowerCase()))return t;
  return t+': '+sub;
}
async function fetchJson(url,ms=7000){
  const ac=new AbortController(),timer=setTimeout(()=>ac.abort(),ms);
  try{
    const r=await fetch(url,{signal:ac.signal});
    if(!r.ok){const e=new Error('HTTP '+r.status);e.status=r.status;throw e}
    return await r.json();
  }finally{clearTimeout(timer)}
}
function cleanText(s){
  return String(s||'').replace(/<br\s*\/?>/gi,'\n').replace(/<\/p>/gi,'\n\n').replace(/<[^>]+>/g,'').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/\n{3,}/g,'\n\n').trim();
}
function normCatTxt(s){return String(s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'')}
const CAT_RULES=[
  ['Liturgia',/\b(liturg|missal|breviario|liturgia das horas|sacrament|eucarist|lecionario|ritual romano)\b/],
  ['Vida dos Santos',/\b(vida dos santos|hagiograf|saints|canoniz|martir|biograf.*sant[oa])\b/],
  ['Espiritualidade',/\b(espiritual|devoc|orac|meditac|contemplac|mistica|ascet|mariolog|virgem maria|santissima virgem|imitacao de cristo|retiro|spiritual|devotion|prayer|mystic|christian life|vida crista|piety|piedade)\b/],
  ['Bíblia e Teologia',/\b(biblia|teolog|catecismo|evangelh|escritura|patristic|dogma|apologetic|eclesiolog|cristolog|trindade|religiao|religion|theology|bible|biblical|christian|catholic|catolic|igreja catolica)\b/],
  ['História da Igreja',/\b(historia da igreja|church history|concilio|papado|patrologia|reforma catolica)\b/],
  ['Filosofia',/\b(filosof|philosoph|etica|metafisica|logica|escolastica|tomismo)\b/],
  ['Infantil',/\b(infantil|juvenile|children|infantojuvenil|crianca)\b/],
  ['Literatura',/\b(literatura|romance|poesia|poetry|novela|ficcao|fiction|drama|contos|classicos)\b/]
];
function classifyBookCategory(cats,title,sinopse){
  const list=(Array.isArray(cats)?cats:[cats]).flatMap(c=>String(c||'').split(/[\/;]+/)).map(s=>s.trim()).filter(Boolean);
  const strongTxt=normCatTxt(list.join(' ')+' '+(title||''));
  const fullTxt=normCatTxt(list.join(' ')+' '+(title||'')+' '+(sinopse||''));
  for(const [label,re] of CAT_RULES)if(re.test(strongTxt))return label;
  for(const [label,re] of CAT_RULES)if(re.test(fullTxt))return label;
  const first=list.find(s=>!/^(general|geral|nonfiction|nao ficcao|books|livros)$/i.test(s));
  return first||'';
}
const BOOK_META_KEYS=['author','cover','category','editora','ano','paginas','sinopse'];
function mergeBookMeta(target,src){
  if(!target||!src)return target||src||null;
  const tc=Array.isArray(target._cats)?target._cats:(target.category?[target.category]:[]);
  const sc=Array.isArray(src._cats)?src._cats:(src.category?[src.category]:[]);
  if(tc.length||sc.length)target._cats=[...new Set([...tc,...sc])];
  for(const k of BOOK_META_KEYS)if(!target[k]&&src[k])target[k]=src[k];
  return target;
}
function parseGoogleItem(best,items){
  const v=best&&best.volumeInfo;
  if(!v)return null;
  const pick=fn=>{for(const it of items){const r=fn(it,it&&it.volumeInfo||{});if(r)return r}return ''};
  const cover=pick((it,vi)=>{const il=vi.imageLinks||{},u=il.thumbnail||il.smallThumbnail||'';return u?u.replace(/^http:/,'https:').replace('&edge=curl',''):''});
  const sin=cleanText(pick((it,vi)=>vi.description||(it&&it.searchInfo&&it.searchInfo.textSnippet)||''));
  const cats=items.flatMap(it=>Array.isArray(it&&it.volumeInfo&&it.volumeInfo.categories)?it.volumeInfo.categories:[]).map(String);
  const title=joinTitle(v.title,v.subtitle);
  return {
    title,
    author:Array.isArray(v.authors)?v.authors.filter(Boolean).join(', '):pick((it,vi)=>Array.isArray(vi.authors)?vi.authors.filter(Boolean).join(', '):''),
    cover,
    _cats:cats,
    category:classifyBookCategory(cats,title,sin),
    editora:v.publisher||pick((it,vi)=>vi.publisher||''),
    ano:v.publishedDate?String(v.publishedDate):pick((it,vi)=>vi.publishedDate?String(vi.publishedDate):''),
    paginas:v.pageCount?String(v.pageCount):pick((it,vi)=>vi.pageCount?String(vi.pageCount):''),
    sinopse:sin,
    source:'Google Books'
  };
}
const ISBN_PROVIDERS=[
  {name:'BrasilAPI',async get(code){
    const d=await fetchJson('https://brasilapi.com.br/api/isbn/v1/'+encodeURIComponent(code));
    if(!d||!d.title)return null;
    const author=Array.isArray(d.authors)?d.authors.filter(Boolean).join(', '):(d.authors||'');
    const cats=Array.isArray(d.subjects)?d.subjects.map(String):[];
    const title=joinTitle(d.title,d.subtitle),sin=cleanText(d.synopsis);
    return {title,author,cover:d.cover_url||'',_cats:cats,category:classifyBookCategory(cats,title,sin),editora:String(d.publisher||'').trim(),ano:d.year?String(d.year):'',paginas:d.page_count?String(d.page_count):'',sinopse:sin,source:'BrasilAPI'};
  }},
  {name:'Google Books',async get(code){
    const d=await fetchJson('https://www.googleapis.com/books/v1/volumes?q=isbn:'+encodeURIComponent(code)+(getAppKey('GOOGLE_BOOKS_API_KEY')?'&key='+encodeURIComponent(getAppKey('GOOGLE_BOOKS_API_KEY')):''));
    const items=Array.isArray(d&&d.items)?d.items:[];
    const best=items.find(x=>x&&x.volumeInfo&&x.volumeInfo.title&&Array.isArray(x.volumeInfo.authors)&&x.volumeInfo.authors.length)||items.find(x=>x&&x.volumeInfo&&x.volumeInfo.title);
    return parseGoogleItem(best,items);
  }},
  {name:'Open Library',async get(code){
    const key='ISBN:'+code;
    const d=await fetchJson('https://openlibrary.org/api/books?bibkeys='+encodeURIComponent(key)+'&format=json&jscmd=data');
    const b=d&&d[key];
    if(!b||!b.title)return null;
    const author=Array.isArray(b.authors)&&b.authors.length?b.authors.map(a=>a&&a.name).filter(Boolean).join(', '):(b.by_statement||'');
    const cv=b.cover||{},ex=Array.isArray(b.excerpts)&&b.excerpts[0]&&b.excerpts[0].text;
    const cats=Array.isArray(b.subjects)?b.subjects.map(s=>s&&s.name).filter(Boolean):[];
    const title=joinTitle(b.title,b.subtitle),sin=cleanText(b.notes||ex||'');
    return {title,author,cover:cv.medium||cv.large||cv.small||'',_cats:cats,category:classifyBookCategory(cats,title,sin),editora:Array.isArray(b.publishers)&&b.publishers[0]?b.publishers[0].name:'',ano:b.publish_date||'',paginas:b.number_of_pages?String(b.number_of_pages):'',sinopse:sin,source:'Open Library'};
  }},
  {name:'Open Library Search',async get(code){
    const d=await fetchJson('https://openlibrary.org/search.json?isbn='+encodeURIComponent(code)+'&fields=title,subtitle,author_name,publisher,first_publish_year,number_of_pages_median,subject,cover_i&limit=3');
    const docs=Array.isArray(d&&d.docs)?d.docs:[];
    const doc=docs.find(x=>x&&x.title&&Array.isArray(x.author_name)&&x.author_name.length)||docs.find(x=>x&&x.title);
    if(!doc)return null;
    const cats=Array.isArray(doc.subject)?doc.subject.map(String):[],title=joinTitle(doc.title,doc.subtitle);
    return {
      title,
      author:Array.isArray(doc.author_name)?doc.author_name.filter(Boolean).join(', '):'',
      cover:doc.cover_i?'https://covers.openlibrary.org/b/id/'+doc.cover_i+'-L.jpg?default=false':'',
      _cats:cats,
      category:classifyBookCategory(cats,title,''),
      editora:Array.isArray(doc.publisher)&&doc.publisher[0]?String(doc.publisher[0]):'',
      ano:doc.first_publish_year?String(doc.first_publish_year):'',
      paginas:doc.number_of_pages_median?String(doc.number_of_pages_median):'',
      sinopse:'',
      source:'Open Library'
    };
  }}
];
async function queryIsbnProviders(code){
  let reachable=false;
  const results=await Promise.all(ISBN_PROVIDERS.map(async p=>{
    try{
      const book=await p.get(code);
      reachable=true;
      return book;
    }catch(e){
      if(e&&(e.status===400||e.status===404))reachable=true;
      return null;
    }
  }));
  const found=results.find(Boolean);
  if(found){
    for(const r of results)mergeBookMeta(found,r);
    found.category=classifyBookCategory(found._cats,found.title,found.sinopse)||found.category;
  }
  return {book:found||null,reachable};
}
async function queryWikiSummary(title){
  if(!title)return null;
  try{
    const sUrl='https://pt.wikipedia.org/w/api.php?action=query&list=search&srsearch='+encodeURIComponent(title)+'&format=json&origin=*&srlimit=1';
    const sd=await fetchJson(sUrl,4000);
    const hit=sd&&sd.query&&Array.isArray(sd.query.search)&&sd.query.search[0];
    if(!hit||!hit.pageid)return null;
    const norm=x=>String(x||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9 ]/g,'').trim();
    const t1=norm(title),t2=norm(hit.title);
    if(!t1||!t2||(!t2.startsWith(t1.slice(0,14))&&!t1.startsWith(t2.slice(0,14))))return null;
    const eUrl='https://pt.wikipedia.org/w/api.php?action=query&prop=extracts|pageimages&exintro=1&explaintext=1&pithumbsize=400&pageids='+hit.pageid+'&format=json&origin=*';
    const ed=await fetchJson(eUrl,4000);
    const pg=ed&&ed.query&&ed.query.pages&&ed.query.pages[String(hit.pageid)];
    if(!pg||!pg.extract)return null;
    const ext=String(pg.extract).split('\n')[0].trim();
    if(!/(livro|obra|tratado|romance|escrito|publicad|autor|santo|teolog)/i.test(ext))return null;
    return {sinopse:ext.slice(0,700),cover:(pg.thumbnail&&pg.thumbnail.source)||''};
  }catch(e){return null}
}
async function queryByTitleAuthor(title,author){
  if(!title)return null;
  const out={};
  const olUrl='https://openlibrary.org/search.json?title='+encodeURIComponent(title)+(author?'&author='+encodeURIComponent(author.split(',')[0].trim()):'')+'&fields=title,subtitle,author_name,publisher,first_publish_year,number_of_pages_median,subject,cover_i&limit=3';
  const gbUrl='https://www.googleapis.com/books/v1/volumes?q='+encodeURIComponent('intitle:'+title+(author?' inauthor:'+author.split(',')[0].trim():''))+'&maxResults=3'+(getAppKey('GOOGLE_BOOKS_API_KEY')?'&key='+encodeURIComponent(getAppKey('GOOGLE_BOOKS_API_KEY')):'');
  const [olRes,gbRes]=await Promise.all([
    fetchJson(olUrl,4500).then(d=>{
      const docs=Array.isArray(d&&d.docs)?d.docs:[];
      const doc=docs.find(x=>x&&x.title&&Array.isArray(x.author_name)&&x.author_name.length)||docs[0];
      if(!doc)return null;
      const cats=Array.isArray(doc.subject)?doc.subject.map(String):[],olTitle=joinTitle(doc.title,doc.subtitle);
      return {
        title:olTitle,
        author:Array.isArray(doc.author_name)?doc.author_name.filter(Boolean).join(', '):'',
        cover:doc.cover_i?'https://covers.openlibrary.org/b/id/'+doc.cover_i+'-L.jpg?default=false':'',
        _cats:cats,
        category:classifyBookCategory(cats,olTitle||title,''),
        editora:Array.isArray(doc.publisher)&&doc.publisher[0]?String(doc.publisher[0]):'',
        ano:doc.first_publish_year?String(doc.first_publish_year):'',
        paginas:doc.number_of_pages_median?String(doc.number_of_pages_median):'',
        sinopse:''
      };
    }).catch(()=>null),
    fetchJson(gbUrl,4500).then(d=>{
      const items=Array.isArray(d&&d.items)?d.items:[];
      const tLow=title.toLowerCase();
      const best=items.find(x=>x&&x.volumeInfo&&x.volumeInfo.title&&x.volumeInfo.title.toLowerCase().includes(tLow.slice(0,12)))||items[0];
      return parseGoogleItem(best,items);
    }).catch(()=>null)
  ]);
  if(olRes)mergeBookMeta(out,olRes);
  if(gbRes)mergeBookMeta(out,gbRes);
  if(!out.sinopse){
    const wk=await queryWikiSummary(title);
    if(wk)mergeBookMeta(out,wk);
  }
  if(Object.keys(out).length)out.category=classifyBookCategory(out._cats,out.title||title,out.sinopse)||out.category;
  return Object.keys(out).length?out:null;
}
async function resolveBookByVariants(variants){
  let res=await queryIsbnProviders(variants[0]);
  const missing=b=>!b||BOOK_META_KEYS.some(k=>!b[k]);
  if(variants[1]&&missing(res.book)){
    const alt=await queryIsbnProviders(variants[1]);
    if(alt.book)res.book=res.book?mergeBookMeta(res.book,alt.book):alt.book;
    res.reachable=res.reachable||alt.reachable;
  }
  if(res.book&&missing(res.book)){
    const fb=await queryByTitleAuthor(res.book.title,res.book.author);
    if(fb)mergeBookMeta(res.book,fb);
  }
  if(res.book)res.book.category=classifyBookCategory(res.book._cats,res.book.title,res.book.sinopse)||res.book.category;
  return res;
}

function imgOk(url,ms=6000){
  return new Promise(res=>{
    if(!url)return res(false);
    const i=new Image(),t=setTimeout(()=>res(false),ms);
    i.onload=()=>{clearTimeout(t);res(i.naturalWidth>1&&i.naturalHeight>1)};
    i.onerror=()=>{clearTimeout(t);res(false)};
    i.src=url;
  });
}
async function findCover(book,codes){
  const urls=[book&&book.cover,...codes.map(c=>'https://covers.openlibrary.org/b/isbn/'+c+'-L.jpg?default=false')].filter(Boolean);
  for(const u of urls)if(await imgOk(u))return u;
  return '';
}
function setCover(url){
  photo=url||'';
  const p=$('prev');p.src=photo;p.hidden=!photo;$('readBtn').hidden=true;
}
async function lookup(raw){
  const seq=++lookupSeq;
  const parsed=parseIsbn(raw);
  if(!parsed.valid){
    say('scanMsg',parsed.code.length===10||parsed.code.length===13?'ISBN inválido (dígito verificador incorreto).':'ISBN inválido. Informe 10 ou 13 dígitos.','warn');
    return;
  }
  const code=parsed.code,variants=parsed.variants;
  $('isbn').value=code;
  const ex=books.find(b=>variants.includes(normIsbn(b.isbn)));
    if(ex){
    say('scanMsg','Este livro já está cadastrado: “'+ex.titulo+'”. Salvar de novo soma um exemplar.','warn');
    $('titulo').value=ex.titulo;$('autor').value=ex.autor;$('local').value=ex.local;$('categoria').value=ex.categoria||'';$('sinopse').value=ex.sinopse||'';
    if($('editora'))$('editora').value=ex.editora||'';if($('ano'))$('ano').value=ex.ano||'';if($('paginas'))$('paginas').value=ex.paginas||'';
    return;
  }
  const btn=$('lookupBtn');btn.disabled=true;btn.textContent='Buscando…';
  pendingMeta={};
  say('scanMsg','Buscando dados do livro…');
  try{
    const res=await resolveBookByVariants(variants);
    if(seq!==lookupSeq)return;
    if(res.book){
      $('titulo').value=res.book.title||'';
      $('autor').value=res.book.author||'';
      if(!$('categoria').value&&res.book.category)$('categoria').value=res.book.category;
      if(res.book.sinopse)$('sinopse').value=res.book.sinopse;
      if($('editora'))$('editora').value=res.book.editora||'';
      if($('ano'))$('ano').value=res.book.ano||'';
      if($('paginas'))$('paginas').value=res.book.paginas||'';
      pendingMeta={editora:res.book.editora||'',ano:res.book.ano||'',paginas:res.book.paginas||''};
      say('scanMsg','Livro encontrado ('+res.book.source+')! Buscando capa…','ok');
      const cv=await findCover(res.book,variants);
      if(seq!==lookupSeq)return;
      if(cv&&!$('foto').value)setCover(cv);
      say('scanMsg','Livro encontrado ('+res.book.source+')'+(cv?' com capa':'')+'! Confira os dados e informe onde ele fica.','ok');
      ($('local').value?$('titulo'):$('local')).focus();
      return;
    }
    const cv0=await findCover(null,variants);if(seq!==lookupSeq)return;if(cv0&&!$('foto').value)setCover(cv0);
    if(window.claude){await guess(code)}
    else if(!res.reachable){say('scanMsg','Não foi possível consultar as bases online (sem conexão ou acesso bloqueado). Preencha título e autor manualmente.','warn');$('titulo').focus()}
    else{say('scanMsg','ISBN '+code+' não encontrado nas bases consultadas. Preencha título e autor, ou use a foto da capa.','warn');$('titulo').focus()}
  }finally{
    if(seq===lookupSeq){btn.disabled=false;btn.textContent='Buscar'}
  }
}
async function lookupByTitle(){
  const titulo=$('titulo')?$('titulo').value.trim():'',autor=$('autor')?$('autor').value.trim():'';
  if(!titulo){if($('titleLookupMsg'))say('titleLookupMsg','Informe ao menos o título para buscar.','warn');if($('titulo'))$('titulo').focus();return}
  const seq=++lookupSeq;
  const btn=$('titleLookupBtn');
  if(btn){btn.disabled=true;btn.textContent='Buscando…'}
  if($('titleLookupMsg'))say('titleLookupMsg','Buscando dados pelo título e autor…');
  try{
    const bk=await queryByTitleAuthor(titulo,autor);
    if(seq!==lookupSeq)return;
    if(!bk){if($('titleLookupMsg'))say('titleLookupMsg','Nenhum dado adicional encontrado para este título.','warn');return}
    if(bk.author&&$('autor')&&!$('autor').value.trim())$('autor').value=bk.author;
    if(bk.category&&$('categoria')&&!$('categoria').value.trim())$('categoria').value=bk.category;
    if(bk.sinopse&&$('sinopse')&&!$('sinopse').value.trim())$('sinopse').value=bk.sinopse;
    if(bk.editora&&$('editora')&&!$('editora').value.trim())$('editora').value=bk.editora;
    if(bk.ano&&$('ano')&&!$('ano').value.trim())$('ano').value=bk.ano;
    if(bk.paginas&&$('paginas')&&!$('paginas').value.trim())$('paginas').value=bk.paginas;
    pendingMeta={editora:($('editora')&&$('editora').value.trim())||bk.editora||'',ano:($('ano')&&$('ano').value.trim())||bk.ano||'',paginas:($('paginas')&&$('paginas').value.trim())||bk.paginas||''};
    let gotCov=false;
    if(!photo&&(!($('foto')&&$('foto').value))){
      const cv=await findCover(bk,[]);
      if(seq!==lookupSeq)return;
      if(cv){setCover(cv);gotCov=true}
    }
    if($('titleLookupMsg'))say('titleLookupMsg','Dados preenchidos'+(gotCov?' com capa':'')+'! Confira antes de salvar.','ok');
  }finally{
    if(seq===lookupSeq&&btn){btn.disabled=false;btn.textContent='Buscar dados pelo título e autor'}
  }
}

function toBlob(u){const a=u.split(','),bin=atob(a[1]),n=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)n[i]=bin.charCodeAt(i);return new Blob([n],{type:'image/jpeg'})}
async function ask(prompt,opts){
  const s=window.claude&&await claude.use('sample');
  if(!s)throw {code:'unavailable'};
  return s.json(prompt,Object.assign({modelTier:'quick'},opts||{}));
}
async function guess(code){
  say('scanMsg','Código lido: '+code+'. Consultando Claude…');
  try{
    const r=await ask('ISBN '+code+'. Se você reconhece este livro com segurança, responda só JSON {"titulo":"...","autor":"..."}. Se não tiver certeza, responda {"titulo":"","autor":""}. Não invente.');
    if(r&&r.titulo){$('titulo').value=r.titulo;$('autor').value=r.autor||'';say('scanMsg','Sugestão do Claude (confira antes de salvar). Tirar uma foto da capa dá resultado mais seguro.','ok')}
    else say('scanMsg','Não reconheci este ISBN. Tire uma foto da capa e toque em “Ler título e autor da foto”, ou preencha à mão.','warn');
  }catch(e){say('scanMsg','Código lido: '+code+'. Preencha título e autor, ou use a foto da capa.','warn')}
}
async function readPhoto(){
  if(!photo||!photo.startsWith('data:'))return;
  const b=$('readBtn');b.disabled=true;b.textContent='Lendo a capa…';
  try{
    const r=await ask('Esta é a capa de um livro. Leia o texto da imagem e responda só JSON {"titulo":"...","autor":"..."}. Use "" para o que não estiver legível.',{images:[toBlob(photo)]});
    if(r&&r.titulo)$('titulo').value=r.titulo;if(r&&r.autor)$('autor').value=r.autor;
    say('saveMsg','Dados lidos da capa. Confira antes de salvar.','ok');
  }catch(e){say('saveMsg','Não foi possível ler a capa agora. Preencha à mão.','warn')}
  b.disabled=false;b.textContent='Ler título e autor da foto';
}
function normTitleKey(s){return String(s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,' ').trim()}
async function save(){
  const titulo=$('titulo').value.trim();
  if(!col){say('saveMsg','Sem conexão com o banco de dados.','warn');return}
  if(!titulo){say('saveMsg','Informe ao menos o título.','warn');return}
  const autor=$('autor').value.trim(),categoria=$('categoria').value.trim(),sinopse=$('sinopse').value.trim(),isbn=normIsbn($('isbn').value),qtd=Math.max(1,+$('qtd').value||1);
  const meta={editora:($('editora')?$('editora').value.trim():pendingMeta.editora)||'',ano:($('ano')?$('ano').value.trim():pendingMeta.ano)||'',paginas:($('paginas')?$('paginas').value.trim():pendingMeta.paginas)||''};
  const variants=isbnVariants(isbn);
  const exIsbn=isbn&&books.find(b=>{const bi=normIsbn(b.isbn);return bi&&(bi===isbn||variants.includes(bi))});
  const tKey=normTitleKey(titulo),aKey=normTitleKey(autor);
  const exTitle=!exIsbn&&tKey&&books.find(b=>normTitleKey(b.titulo)===tKey&&(!aKey||!normTitleKey(b.autor)||normTitleKey(b.autor)===aKey));
  const ex=exIsbn||exTitle;
  let pdfMeta=null;
  if(pdfFile&&!(ex&&ex.pdf)){
    say('saveMsg','Armazenando PDF…');
    try{pdfMeta=await storePdf(pdfFile)}
    catch(e){say('saveMsg',(e&&e.message)||'Não foi possível armazenar o PDF.','warn');return}
  }
  const pdfNote=pdfMeta?' · PDF anexado'+(pdfMeta.remoto?'':' (envio à nuvem pendente)'):'';
  try{
    if(ex){const u={qtd:(ex.qtd||1)+qtd};if(isbn&&!ex.isbn)u.isbn=isbn;if(autor&&!ex.autor)u.autor=autor;if(photo&&!ex.foto)u.foto=photo;if(categoria&&!ex.categoria)u.categoria=categoria;if(sinopse&&!ex.sinopse)u.sinopse=sinopse;if(meta.editora&&!ex.editora)u.editora=meta.editora;if(meta.ano&&!ex.ano)u.ano=meta.ano;if(meta.paginas&&!ex.paginas)u.paginas=meta.paginas;if(pdfMeta)u.pdf=pdfMeta;await col.doc(ex.id).update(u);await addLog('Cadastro','Somou '+qtd+' exemplar(es)'+pdfNote,ex.titulo)}
    else{await col.doc(isbn?'isbn'+isbn:'b'+Date.now()).set({isbn,titulo,autor,local:$('local').value.trim(),categoria,sinopse,...meta,qtd,emp:[],reservas:[],foto:photo,pdf:pdfMeta,criado:Date.now(),criadoPor:currentUser||''});await addLog('Cadastro','Novo livro ('+qtd+' ex.)'+pdfNote,titulo)}
    const pdfIgnored=!!(pdfFile&&ex&&ex.pdf);
    pendingMeta={};clearPdfPick();
    ['isbn','titulo','autor','categoria','sinopse','editora','ano','paginas'].forEach(i=>{if($(i))$(i).value=''});$('qtd').value=1;$('foto').value='';photo='';$('prev').hidden=true;$('readBtn').hidden=true;
    say('saveMsg',(ex?'✔ Exemplar somado à obra existente “'+ex.titulo+'”.':'✔ “'+titulo+'” salvo no acervo. Escaneie o próximo livro.')+(pdfIgnored?' A obra já tinha um PDF; para trocá-lo use Editar.':pdfMeta&&!pdfMeta.remoto&&getSupaCfg()?' O PDF será enviado à nuvem na próxima sincronização.':''),pdfIgnored?'warn':'ok');toast(ex?'Exemplar somado ✔':'Livro registrado ✔');window.scrollTo({top:0,behavior:'smooth'});say('scanMsg','Aponte a câmera para o código de barras na contracapa.');if($('titleLookupMsg'))say('titleLookupMsg','');
  }catch(err){if(pdfMeta)removePdfFiles(pdfMeta);say('saveMsg','Não foi possível salvar ('+(err&&(err.code||err.name)||'erro')+'). Você precisa ter permissão de edição.','warn')}
}
function hue(t){let h=0;for(const c of String(t))h=(h*31+c.charCodeAt(0))>>>0;return COLORS[h%COLORS.length]}
function toast(t,actLabel='',actOnclick='',ms=2600){
  const e=$('toast');if(!e)return;
  e.textContent=t;
  if(actLabel&&actOnclick)e.innerHTML=`<span>${esc(t)}</span><button type="button" class="toast-btn" onclick="${actOnclick}">${esc(actLabel)}</button>`;
  e.classList.add('show');
  clearTimeout(toast.t);
  toast.t=setTimeout(()=>e.classList.remove('show'),actLabel?Math.max(ms,5200):ms);
}
function normLoan(x){
  if(x&&typeof x==='object')return {nome:String(x.nome||'').trim(),retiradoEm:+x.retiradoEm||0,prazo:Math.max(1,+x.prazo||15)};
  return {nome:String(x||'').trim(),retiradoEm:0,prazo:15};
}
function loanInfo(x){
  const l=normLoan(x);
  if(!l.retiradoEm)return {nome:l.nome,dias:0,atraso:0,prazo:l.prazo,retiradoEm:0};
  const dias=Math.max(0,Math.floor((Date.now()-l.retiradoEm)/86400000));
  return {nome:l.nome,dias,atraso:Math.max(0,dias-l.prazo),prazo:l.prazo,retiradoEm:l.retiradoEm};
}
function loanTagHtml(x){
  const inf=loanInfo(x);
  if(!inf.retiradoEm)return `<b>${esc(inf.nome)}</b>`;
  const dt=new Date(inf.retiradoEm).toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit',year:'numeric'});
  return `<b>${esc(inf.nome)}</b> <span class="loan-date">· retirado em ${dt}</span> · ${inf.atraso>0?`<span class="tag out" style="margin:0">Vencido há ${inf.atraso}d</span>`:`${inf.dias}d/${inf.prazo}d`}`;
}
function free(b){return (b.qtd||1)-(b.emp||[]).length}
function setFilt(f){filt=f;render()}
function render(){
  const q=$('q').value.trim().toLowerCase(),qIsbn=normIsbn(q),qVars=isbnVariants(qIsbn);
  const nTit=books.length,nEx=books.reduce((s,b)=>s+(b.qtd||0),0),nOut=books.reduce((s,b)=>s+(b.emp||[]).length,0),nLate=books.reduce((s,b)=>s+(b.emp||[]).filter(p=>loanInfo(p).atraso>0).length,0);
  $('stats').textContent=nTit?nTit+' títulos · '+nEx+' exemplares · '+nOut+' emprestado(s)'+(nLate?' ('+nLate+' atrasado'+(nLate>1?'s':'')+')':''):'Nenhum livro cadastrado ainda';
  $('navN').textContent=nTit;
  const locs=[...new Set(books.map(b=>(b.local||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'pt-BR'));
  const cats=[...new Set(books.map(b=>(b.categoria||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'pt-BR'));
  const DEF=['Bíblia e Teologia','Espiritualidade','Vida dos Santos','História da Igreja','Liturgia','Filosofia','Literatura','Infantil','Outros'];
  $('cats').innerHTML=[...new Set([...cats,...DEF])].map(c=>'<option value="'+esc(c)+'">').join('');
  const cs=$('catSel'),cur=cs.value||'';
  cs.innerHTML='<option value="">Todas as categorias</option>'+cats.map(c=>'<option value="'+esc(c)+'"'+(c===cur?' selected':'')+'>'+esc(c)+'</option>').join('');
  const ls=$('locSel'),curLoc=ls?ls.value||'':'';
  if(ls)ls.innerHTML='<option value="">Todas as localizações</option>'+locs.map(lc=>'<option value="'+esc(lc)+'"'+(lc===curLoc?' selected':'')+'>'+esc(lc)+'</option>').join('');
  $('locais').innerHTML=locs.map(l=>'<option value="'+esc(l)+'">').join('');
  const chipDefs=[['all','Todos',nTit],['in','Disponíveis',books.filter(b=>free(b)>0).length],['out','Emprestados',books.filter(b=>(b.emp||[]).length).length]];
  const nLateBooks=books.filter(b=>(b.emp||[]).some(p=>loanInfo(p).atraso>0)).length;
  const nResBooks=books.filter(b=>(b.reservas||[]).length>0).length;
  if(nLateBooks)chipDefs.push(['late','Atrasados',nLateBooks]);
  if(nResBooks)chipDefs.push(['res','Reservados',nResBooks]);
  const nPdfBooks=books.filter(b=>b.pdf&&b.pdf.id).length;
  if(nPdfBooks)chipDefs.push(['pdf','Com PDF',nPdfBooks]);
  if((filt==='late'&&!nLateBooks)||(filt==='res'&&!nResBooks)||(filt==='pdf'&&!nPdfBooks))filt='all';
  $('chips').innerHTML=chipDefs.map(([k,n,c])=>`<button class="chip ${filt===k?'on':''}" onclick="setFilt('${k}')">${n} (${c})</button>`).join('');
  let l=books.filter(b=>{
    if(filt==='in'&&free(b)<=0)return false;
    if(filt==='out'&&!(b.emp||[]).length)return false;
    if(filt==='late'&&!(b.emp||[]).some(p=>loanInfo(p).atraso>0))return false;
    if(filt==='res'&&!(b.reservas||[]).length)return false;
    if(filt==='pdf'&&!(b.pdf&&b.pdf.id))return false;
    if(cs.value&&(b.categoria||'')!==cs.value)return false;
    if(ls&&ls.value&&(b.local||'')!==ls.value)return false;
    if(!q)return true;
    if(((b.titulo||'')+' '+(b.autor||'')+' '+(b.categoria||'')+' '+(b.local||'')+' '+(b.isbn||'')).toLowerCase().includes(q))return true;
    const bi=normIsbn(b.isbn);
    return qIsbn.length>=3&&bi&&(bi.includes(qIsbn)||qVars.includes(bi));
  });
  const so=$('sort').value,cmp=(k)=>(a,b)=>(a[k]||'').localeCompare(b[k]||'','pt-BR',{sensitivity:'base'});
  if(so==='tit')l.sort(cmp('titulo'));else if(so==='aut')l.sort(cmp('autor'));else if(so==='loc')l.sort(cmp('local'));
  $('list').className=view==='grid'?'grid':'';$('viewBtn').textContent=view==='grid'?'Lista':'Estante';
  say('count',l.length===nTit?'':l.length+' de '+nTit+' títulos');
  $('list').innerHTML=l.length?l.map(b=>{
    const emp=b.emp||[],resv=b.reservas||[],f=free(b),qt=b.qtd||1;
    const meta=[b.categoria?`<span class="cat">${esc(b.categoria)}</span>`:'',esc(b.local||'Sem localização'),b.isbn?'ISBN '+esc(b.isbn):'',b.pdf&&b.pdf.id?'<span class="pdf-badge">PDF</span>':''].filter(Boolean).join(' · ');
    return `<article class="bk" tabindex="0" onclick="openBook('${b.id}')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openBook('${b.id}')}">${bookCover(b)}<div class="info"><h3>${esc(b.titulo)}</h3><div class="by">${esc(b.autor||'Autor não informado')}</div>
    <div class="meta">${meta}</div>
    <span class="tag ${f>0?'in':'out'}">${f} de ${qt} disponível(is)${resv.length?' · '+resv.length+' reserva(s)':''}</span>
    ${emp.map((n,i)=>`<div class="loan${loanInfo(n).atraso>0?' late':''}"><span>Emprestado para ${loanTagHtml(n)}</span><span class="loan-acts"><button type="button" class="btn alt sm" onclick="event.stopPropagation();renewLoan('${b.id}',${i})">+15d</button><button type="button" class="btn alt sm" onclick="event.stopPropagation();ret('${b.id}',${i})">Devolvido</button></span></div>`).join('')}
    <div class="acts">${f>0?`<button class="btn sm" onclick="event.stopPropagation();lend('${b.id}')">Emprestar</button>`:`<button class="btn sm" onclick="event.stopPropagation();reserve('${b.id}')">Reservar</button>`}<button class="btn alt sm" onclick="event.stopPropagation();editBook('${b.id}')">Editar</button></div></div></article>`}).join('')
    :`<div class="empty">${nTit?'Nenhum livro encontrado com esses filtros.':'O acervo está vazio. Cadastre o primeiro livro na aba Cadastrar.'}</div>`;
  if(openBookId&&!editMode&&!lendMode&&!reserveMode&&!delMode)renderModal(openBookId);
  renderHome();
  if($('p4')&&!$('p4').hidden)renderProfile();
}
function renderHome(){
  if(!$('homeKpis'))return;
  const nTit=books.length,nEx=books.reduce((s,b)=>s+(b.qtd||0),0),nOut=books.reduce((s,b)=>s+(b.emp||[]).length,0),nDisp=Math.max(0,nEx-nOut);
  $('homeHello').textContent=currentUser?'Olá, '+currentUser:'Bem-vindo';
  const dt=new Date().toLocaleDateString('pt-BR',{weekday:'long',day:'numeric',month:'long'});
  $('homeDate').textContent=dt?dt.charAt(0).toUpperCase()+dt.slice(1):'';
  const loans=[];
  books.forEach(b=>(b.emp||[]).forEach((p,i)=>loans.push({b,p,i,inf:loanInfo(p)})));
  loans.sort((a,b)=>b.inf.atraso-a.inf.atraso||(a.inf.retiradoEm||0)-(b.inf.retiradoEm||0));
  const nLate=loans.filter(x=>x.inf.atraso>0).length;
  $('homeKpis').innerHTML=[
    ['Títulos',nTit,'all',''],
    ['Exemplares',nEx,'all',''],
    ['Disponíveis',nDisp,'in',''],
    ['Emprestados',nOut,'out',nLate?'warn':'']
  ].map(([k,v,f,cls])=>`<button type="button" class="kpi${cls?' '+cls:''}" onclick="goCatalog('${f}')"><b>${v}</b><span>${k}</span></button>`).join('');
  if($('homeLoansTitle'))$('homeLoansTitle').textContent=loans.length?`Emprestados agora (${loans.length}${nLate?' · '+nLate+' atrasado'+(nLate>1?'s':''):''})`:'Emprestados agora';
  const topLoans=loans.slice(0,6);
  $('homeLoans').innerHTML=topLoans.length?topLoans.map(({b,p,i,inf})=>`<div class="loan${inf.atraso>0?' late':''}"><span class="loan-main"><button type="button" class="loan-link" onclick="openBook('${b.id}')">${esc(b.titulo)}</button> — com ${loanTagHtml(p)}</span><span class="loan-acts"><button type="button" class="btn alt sm" onclick="renewLoan('${b.id}',${i})">+15d</button><button type="button" class="btn alt sm" onclick="ret('${b.id}',${i})">Devolvido</button></span></div>`).join(''):'<p class="msg">Nenhum livro emprestado no momento.</p>';
  if($('homeLoansMore'))$('homeLoansMore').hidden=loans.length<=6;
  const rec=logs.slice(0,5);
  $('homeLogs').innerHTML=rec.length?rec.map(l=>`<div class="log-row"><div class="log-top"><span class="log-act">${esc(l.acao)}</span><span class="log-time">${new Date(l.criado).toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'})}</span></div><div class="log-det">${l.livro?'<b>'+esc(l.livro)+'</b> — ':''}${esc(l.detalhes)}</div><div class="log-who">Por ${esc(l.usuario||'Sistema')}</div></div>`).join(''):'<p class="msg">Nenhuma atividade registrada ainda.</p>';
}
function renderLogs(){
  if(!$('logList'))return;
  const q=($('logQ').value||'').trim().toLowerCase(),tp=$('logType').value||'';
  const l=logs.filter(x=>(!tp||x.acao===tp)&&(!q||((x.usuario||'')+' '+(x.livro||'')+' '+(x.detalhes||'')+' '+(x.acao||'')).toLowerCase().includes(q)));
  $('logList').innerHTML=l.length?l.map(x=>`<div class="log-row"><div class="log-top"><span class="log-act">${esc(x.acao)}</span><span class="log-time">${new Date(x.criado).toLocaleString('pt-BR')}</span></div><div class="log-det">${x.livro?'<b>'+esc(x.livro)+'</b> — ':''}${esc(x.detalhes)}</div><div class="log-who">Por ${esc(x.usuario||'Sistema')}</div></div>`).join(''):'<p class="msg" style="padding:12px 0">Nenhum registro encontrado.</p>';
}
function bookCover(b){
  const init=esc((b.titulo||'?').trim().charAt(0).toUpperCase()),bg=hue(b.titulo);
  if(!b.foto)return `<div class="cover ph" style="background-color:${bg}" aria-hidden="true">${init}</div>`;
  return `<div class="cover"><img src="${esc(b.foto)}" alt="Capa de ${esc(b.titulo)}" loading="lazy" onerror="const p=this.parentNode;p.className='cover ph';p.style.backgroundColor='${bg}';p.setAttribute('aria-hidden','true');p.textContent='${init}'"></div>`;
}
function openBook(id){
  if(!books.some(b=>b.id===id))return;
  openBookId=id;editMode=false;lendMode=false;reserveMode=false;delMode=false;modalOrigin='detail';lendPrefill='';renderModal(id);$('bookModal').hidden=false;
}
function editBook(id,fromDetail=false){
  const b=books.find(x=>x.id===id);if(!b)return;
  openBookId=id;editMode=true;lendMode=false;reserveMode=false;delMode=false;modalOrigin=fromDetail?'detail':'list';editPhoto=b.foto||'';editPdf=null;renderModal(id);$('bookModal').hidden=false;
  const t=$('eTitulo');if(t)t.focus();
}
function clearEditCover(){
  editPhoto='';const p=$('ePrev');if(p){p.src='';p.hidden=true}
  const rm=$('eRmCov');if(rm)rm.hidden=true;
  const f=$('eFoto');if(f)f.value='';
}
function closeBook(){openBookId='';editMode=false;lendMode=false;reserveMode=false;delMode=false;modalOrigin='list';lendPrefill='';editPhoto='';editPdf=null;$('bookModal').hidden=true}
function cancelSubModal(id){
  if(modalOrigin==='detail')openBook(id);
  else closeBook();
}
function knownBorrowers(){
  const s=new Set(Object.keys(getUsers()));
  if(currentUser)s.add(currentUser);
  books.forEach(b=>{(b.emp||[]).forEach(p=>{const n=normLoan(p).nome;if(n)s.add(n)});(b.reservas||[]).forEach(r=>{if(r&&r.nome)s.add(r.nome)})});
  logs.forEach(l=>{if(l.acao==='Empréstimo'&&l.detalhes){const m=String(l.detalhes).match(/^Emprestado para (.+?) \(/);if(m&&m[1])s.add(m[1].trim())}});
  return [...s].filter(Boolean).sort((a,b)=>a.localeCompare(b,'pt-BR'));
}
function updateLendDueHint(){
  const h=$('lendDueHint');if(!h)return;
  const d=Math.max(1,parseInt($('lendPrazo')?$('lendPrazo').value:'15',10)||15);
  const due=new Date(Date.now()+d*86400000);
  h.textContent='Devolução prevista: '+due.toLocaleDateString('pt-BR',{weekday:'short',day:'2-digit',month:'2-digit',year:'numeric'});
}
function setLendPrazo(d){
  if($('lendPrazo'))$('lendPrazo').value=String(d);
  [7,15,30].forEach(x=>{const el=$('pz'+x);if(el)el.classList.toggle('on',x===d)});
  updateLendDueHint();
}
function pickLendReader(name){
  if($('lendNome'))$('lendNome').value=name;
  if($('lendSelfBtn'))$('lendSelfBtn').classList.toggle('on',!!currentUser&&name===currentUser);
  if($('lendQuickChips'))Array.from($('lendQuickChips').children||[]).forEach(ch=>{if(ch.dataset&&ch.dataset.name!==undefined)ch.classList.toggle('on',ch.dataset.name===name)});
}
function setLendSelf(){pickLendReader(currentUser)}
function setReserveSelf(){if($('resNome')&&currentUser)$('resNome').value=currentUser}
function modalHeaderHtml(id,title){
  const back=modalOrigin==='detail'?`<button type="button" class="modal-back" onclick="openBook('${id}')">← Voltar</button>`:'';
  return `<div class="sheet-hd">${back}<span id="dlgTitle">${title}</span><button type="button" class="xbtn" onclick="closeBook()" aria-label="Fechar">✕</button></div>`;
}
function renderModal(id){
  const b=books.find(x=>x.id===id);
  if(!b){closeBook();return}
  const emp=b.emp||[],resv=b.reservas||[],f=free(b),qt=b.qtd||1;
  if(delMode){
    $('bookSheet').innerHTML=`${modalHeaderHtml(b.id,'Remover obra')}
    <div style="margin-bottom:12px"><h2 style="margin:0;font-size:1.12rem">${esc(b.titulo)}</h2><div class="by" style="margin:2px 0 0">${esc(b.autor||'Autor não informado')}</div></div>
    <p class="msg warn" style="margin:0 0 14px">Tem certeza que deseja remover esta obra do acervo? Esta ação não pode ser desfeita.</p>
    <div class="acts"><button type="button" class="btn sm danger" id="confirmDelBtn" onclick="confirmDel('${b.id}')">Confirmar remoção</button><button type="button" class="btn alt sm" onclick="cancelSubModal('${b.id}')">Cancelar</button></div>`;
    return;
  }
  if(reserveMode){
    const ppl=knownBorrowers();
    $('bookSheet').innerHTML=`${modalHeaderHtml(b.id,'Reservar exemplar')}
    <div style="margin-bottom:12px"><h2 style="margin:0;font-size:1.12rem">${esc(b.titulo)}</h2><div class="by" style="margin:2px 0 0">${esc(b.autor||'Autor não informado')} · ${resv.length} na fila de espera</div></div>
    <form onsubmit="event.preventDefault();saveReserve('${b.id}')">
    <label for="resNome">Quem deseja reservar?</label>
    <input id="resNome" list="borrowersList" placeholder="Ex.: Irmã Maria" autocomplete="off" required>
    <datalist id="borrowersList">${ppl.map(n=>`<option value="${esc(n)}">`).join('')}</datalist>
    ${currentUser?`<div class="prazo-chips" style="margin-top:6px"><button type="button" class="chip" id="resSelfBtn" onclick="setReserveSelf()">Para mim (${esc(currentUser)})</button></div>`:''}
    <p class="msg warn" id="resMsg"></p>
    <div class="acts"><button type="submit" class="btn sm">Confirmar reserva</button><button type="button" class="btn alt sm" onclick="cancelSubModal('${b.id}')">Cancelar</button></div>
    </form>`;
    return;
  }
  if(lendMode){
    const ppl=knownBorrowers();
    const quickPpl=ppl.filter(n=>n!==currentUser).slice(0,4);
    const firstRes=resv[0]&&resv[0].nome;
    const initVal=lendPrefill||firstRes||'';
    const dueStr=new Date(Date.now()+15*86400000).toLocaleDateString('pt-BR',{weekday:'short',day:'2-digit',month:'2-digit',year:'numeric'});
    $('bookSheet').innerHTML=`${modalHeaderHtml(b.id,'Registrar empréstimo')}
    <div style="margin-bottom:12px"><h2 style="margin:0;font-size:1.12rem">${esc(b.titulo)}</h2><div class="by" style="margin:2px 0 0">${esc(b.autor||'Autor não informado')} · ${f} de ${qt} disponível(is)</div></div>
    ${firstRes?`<div class="lend-note"><span>Fila de espera: <b>${esc(firstRes)}</b> é o 1º da fila</span><button type="button" class="chip" onclick="pickLendReader('${esc(firstRes).replace(/'/g,"&#39;")}')">Usar nome</button></div>`:''}
    <form onsubmit="event.preventDefault();saveLend('${b.id}')">
    <label for="lendNome">Quem está levando?</label>
    <input id="lendNome" list="borrowersList" value="${esc(initVal)}" placeholder="Digite ou toque em um nome abaixo" autocomplete="off" oninput="pickLendReader(this.value)" required>
    <datalist id="borrowersList">${ppl.map(n=>`<option value="${esc(n)}">`).join('')}</datalist>
    ${(currentUser||quickPpl.length)?`<div class="prazo-chips" id="lendQuickChips" style="margin-top:8px">${currentUser?`<button type="button" class="chip${initVal===currentUser?' on':''}" id="lendSelfBtn" data-name="${esc(currentUser)}" onclick="setLendSelf()">Para mim (${esc(currentUser)})</button>`:''}${quickPpl.map(n=>`<button type="button" class="chip${initVal===n?' on':''}" data-name="${esc(n)}" onclick="pickLendReader('${esc(n).replace(/'/g,"&#39;")}')">${esc(n)}</button>`).join('')}</div>`:''}
    <label for="lendPrazo">Prazo de devolução (em dias)</label>
    <div class="prazo-chips">
    <button type="button" class="chip" id="pz7" onclick="setLendPrazo(7)">7 dias</button>
    <button type="button" class="chip on" id="pz15" onclick="setLendPrazo(15)">15 dias</button>
    <button type="button" class="chip" id="pz30" onclick="setLendPrazo(30)">30 dias</button>
    </div>
    <input id="lendPrazo" type="number" min="1" max="365" value="15" inputmode="numeric" oninput="setLendPrazo(+this.value)">
    <p class="msg" id="lendDueHint" style="margin-top:6px">Devolução prevista: ${esc(dueStr)}</p>
    <p class="msg warn" id="lendMsg"></p>
    <div class="acts"><button type="submit" class="btn sm">Confirmar empréstimo</button><button type="button" class="btn alt sm" onclick="cancelSubModal('${b.id}')">Cancelar</button></div>
    </form>`;
    return;
  }
  if(editMode){
    $('bookSheet').innerHTML=`${modalHeaderHtml(b.id,'Editar obra')}
    <form onsubmit="event.preventDefault();saveEdit('${b.id}')">
    <label for="eTitulo">Título</label><input id="eTitulo" value="${esc(b.titulo||'')}" required>
    <label for="eAutor">Autor</label><input id="eAutor" value="${esc(b.autor||'')}">
    <div class="grid2">
    <div><label for="eCat">Categoria</label><input id="eCat" value="${esc(b.categoria||'')}" list="cats" autocomplete="off"></div>
    <div><label for="eLocal">Onde fica</label><input id="eLocal" value="${esc(b.local||'')}" list="locais"></div>
    </div>
    <div class="grid2">
    <div style="display:flex;gap:6px;align-items:flex-end"><div style="flex:1"><label for="eIsbn">ISBN</label><input id="eIsbn" value="${esc(b.isbn||'')}" autocomplete="off" autocapitalize="characters"></div><button type="button" class="btn alt sm" id="eLookupBtn" onclick="lookupEdit()">Buscar</button></div>
    <div><label for="eQtd">Exemplares${emp.length?` (mín. ${emp.length})`:''}</label><input id="eQtd" type="number" min="${Math.max(1,emp.length)}" value="${qt}" inputmode="numeric"></div>
    </div>
    <div class="grid2">
    <div><label for="eEditora">Editora</label><input id="eEditora" value="${esc(b.editora||'')}"></div>
    <div><label for="eAno">Publicação</label><input id="eAno" value="${esc(b.ano||'')}"></div>
    </div>
    <div class="grid2">
    <div><label for="ePag">Páginas</label><input id="ePag" value="${esc(b.paginas||'')}" inputmode="numeric"></div>
    <div><label for="eFoto">Trocar capa</label><input id="eFoto" type="file" accept="image/*" capture="environment" onchange="pickEditPhoto(this)"></div>
    </div>
    <img id="ePrev" src="${esc(editPhoto)}" alt="Capa" ${editPhoto?'':'hidden'} style="width:76px;height:112px;object-fit:contain;background:var(--soft);border:1px solid var(--bd);margin-top:8px;display:block">
    <button type="button" class="btn alt sm danger" id="eRmCov" onclick="clearEditCover()" ${editPhoto?'':'hidden'} style="margin-top:6px">Remover capa</button>
    <label for="eSinopse">Sinopse</label><textarea id="eSinopse" rows="3">${esc(b.sinopse||'')}</textarea>
    <label for="ePdf">Arquivo PDF</label>
    <input id="ePdf" type="file" accept="application/pdf,.pdf" onchange="pickEditPdf(this)">
    <div class="pdf-state"><span class="msg" id="ePdfState" style="margin:0"></span><button type="button" class="btn alt sm danger" id="ePdfRm" onclick="removeEditPdf()" hidden>Remover PDF</button></div>
    <p class="msg warn" id="editMsg"></p>
    <div class="acts"><button type="submit" class="btn sm">Salvar alterações</button><button type="button" class="btn alt sm" onclick="openBook('${b.id}')">Cancelar</button></div>
    </form>`;
    renderEditPdfState();
    return;
  }
  const info=[
    ['Localização',b.local||'Não informada'],
    ['Disponibilidade',`${f} de ${qt} exemplar(es)`],
    b.isbn&&['ISBN',b.isbn],
    b.editora&&['Editora',b.editora],
    b.ano&&['Publicação',b.ano],
    b.paginas&&['Páginas',b.paginas],
    b.criadoPor&&['Cadastrado por',b.criadoPor],
    b.criado&&['Cadastrado em',new Date(b.criado).toLocaleDateString('pt-BR')]
  ].filter(Boolean);
  $('bookSheet').innerHTML=`<div class="sheet-hd"><span>Detalhes da obra</span><button class="xbtn" onclick="closeBook()" aria-label="Fechar">✕</button></div>
  <div class="hero">${bookCover(b)}<div class="info"><h2 id="dlgTitle">${esc(b.titulo)}</h2><div class="by">${esc(b.autor||'Autor não informado')}</div>
  ${b.categoria?`<div class="meta"><span class="cat">${esc(b.categoria)}</span></div>`:''}
  <span class="tag ${f>0?'in':'out'}">${f>0?'Disponível':'Todos emprestados'}</span></div></div>
  <dl class="kv">${info.map(([k,v])=>`<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
  ${b.pdf&&b.pdf.id?`<div class="pdf-box"><div class="pdf-ic" aria-hidden="true">PDF</div><div class="pdf-info"><b>${esc(b.pdf.nome||'documento.pdf')}</b><span>${fmtBytes(b.pdf.tamanho)}${b.pdf.remoto?'':' · envio à nuvem pendente'}</span></div><div class="pdf-acts"><button type="button" class="btn sm" onclick="openPdf('${b.id}')">Abrir</button><button type="button" class="btn alt sm" onclick="openPdf('${b.id}',true)">Baixar</button></div></div>`:''}
  ${b.sinopse?`<div class="syn"><b>Sinopse</b><p>${esc(b.sinopse)}</p></div>`:`<button class="btn alt sm" id="synBtn" onclick="fetchSynopsis('${b.id}')">Buscar sinopse</button>`}
  ${emp.map((n,i)=>`<div class="loan${loanInfo(n).atraso>0?' late':''}"><span>Emprestado para ${loanTagHtml(n)}</span><span class="loan-acts"><button type="button" class="btn alt sm" onclick="renewLoan('${b.id}',${i})">Renovar +15d</button><button type="button" class="btn alt sm" onclick="ret('${b.id}',${i})">Devolvido</button></span></div>`).join('')}
  ${resv.map((r,ri)=>`<div class="loan"><span>Reserva ${ri+1}º: <b>${esc(r.nome)}</b></span><span class="loan-acts">${f>0&&ri===0?`<button type="button" class="btn sm" onclick="lend('${b.id}',true,'${esc(r.nome).replace(/'/g,"&#39;")}')">Emprestar</button>`:''}<button type="button" class="btn alt sm" onclick="cancelReserve('${b.id}',${ri})">Cancelar</button></span></div>`).join('')}
  <div class="acts">${f>0?`<button class="btn sm" onclick="lend('${b.id}',true)">Emprestar</button>`:`<button class="btn sm" onclick="reserve('${b.id}',true)">Reservar</button>`}<button class="btn alt sm" onclick="editBook('${b.id}',true)">Editar</button><button class="btn alt sm danger" onclick="del('${b.id}',true)">Remover</button><button class="btn alt sm" onclick="closeBook()">Fechar</button></div>`;
}
async function lookupEdit(){
  const rawIsbn=$('eIsbn')?$('eIsbn').value.trim():'';
  const parsed=parseIsbn(rawIsbn);
  const t=$('eTitulo')?$('eTitulo').value.trim():'',a=$('eAutor')?$('eAutor').value.trim():'';
  if(rawIsbn&&!parsed.valid){say('editMsg','Informe um ISBN válido (10 ou 13 dígitos) ou deixe vazio para buscar pelo título.','warn');return}
  if(!parsed.valid&&!t){say('editMsg','Informe um ISBN válido ou preencha o título para buscar.','warn');return}
  if(parsed.valid)$('eIsbn').value=parsed.code;
  const btn=$('eLookupBtn');if(btn){btn.disabled=true;btn.textContent='…'}
  say('editMsg',parsed.valid?'Buscando dados pelo ISBN…':'Buscando dados pelo título…');
  try{
    let bk=null,vars=parsed.variants||[];
    if(parsed.valid){
      const res=await resolveBookByVariants(vars);
      bk=res.book;
    }else{
      bk=await queryByTitleAuthor(t,a);
      if(bk)bk.source=bk.source||'Busca por título';
    }
    if(!bk){say('editMsg','Nenhum dado encontrado.','warn');return}
    if(!$('eTitulo').value.trim()&&bk.title)$('eTitulo').value=bk.title;
    if(!$('eAutor').value.trim()&&bk.author)$('eAutor').value=bk.author;
    if(!$('eCat').value.trim()&&bk.category)$('eCat').value=bk.category;
    if(!$('eEditora').value.trim()&&bk.editora)$('eEditora').value=bk.editora;
    if(!$('eAno').value.trim()&&bk.ano)$('eAno').value=bk.ano;
    if(!$('ePag').value.trim()&&bk.paginas)$('ePag').value=bk.paginas;
    if(!$('eSinopse').value.trim()&&bk.sinopse)$('eSinopse').value=bk.sinopse;
    if(!editPhoto){
      const cv=await findCover(bk,vars);
      if(cv){editPhoto=cv;if($('ePrev')){$('ePrev').src=cv;$('ePrev').hidden=false}if($('eRmCov'))$('eRmCov').hidden=false}
    }
    say('editMsg','Dados preenchidos'+(bk.source?' ('+bk.source+')':'')+'. Revise e clique em Salvar alterações.','ok');
  }finally{if(btn){btn.disabled=false;btn.textContent='Buscar'}}
}
async function saveEdit(id){
  const b=books.find(x=>x.id===id);if(!b)return;
  const titulo=$('eTitulo').value.trim();
  if(!titulo){say('editMsg','Informe ao menos o título.','warn');return}
  const minQ=Math.max(1,(b.emp||[]).length),qtd=Math.max(1,+$('eQtd').value||1);
  if(qtd<minQ){say('editMsg','Há '+minQ+' exemplar(es) emprestado(s); a quantidade não pode ser menor.','warn');return}
  const patch={
    titulo,
    autor:$('eAutor').value.trim(),
    categoria:$('eCat').value.trim(),
    local:$('eLocal').value.trim(),
    isbn:normIsbn($('eIsbn').value),
    qtd,
    editora:$('eEditora').value.trim(),
    ano:$('eAno').value.trim(),
    paginas:$('ePag').value.trim(),
    sinopse:$('eSinopse').value.trim(),
    foto:editPhoto
  };
  const oldPdf=b.pdf&&b.pdf.id?b.pdf:null,pdfAct=editPdf&&editPdf.action;
  let pdfDiff='';
  if(pdfAct==='new'){
    say('editMsg','Armazenando PDF…');
    try{patch.pdf=await storePdf(editPdf.file)}
    catch(e){say('editMsg',(e&&e.message)||'Não foi possível armazenar o PDF.','warn');return}
    pdfDiff=(oldPdf?'PDF substituído: ':'PDF anexado: ')+patch.pdf.nome;
  }else if(pdfAct==='remove'&&oldPdf){patch.pdf=null;pdfDiff='PDF removido'}
  const labels={titulo:'Título',autor:'Autor',categoria:'Categoria',local:'Localização',isbn:'ISBN',qtd:'Exemplares',editora:'Editora',ano:'Publicação',paginas:'Páginas',sinopse:'Sinopse',foto:'Capa'};
  const diffs=[];
  for(const k of Object.keys(labels)){
    const oldV=k==='qtd'?String(b.qtd||1):String(b[k]||'');
    const newV=String(patch[k]||'');
    if(oldV!==newV){
      if(k==='foto')diffs.push('Capa '+(newV?'atualizada':'removida'));
      else if(k==='sinopse')diffs.push('Sinopse atualizada');
      else diffs.push(labels[k]+': '+(oldV||'vazio')+' → '+(newV||'vazio'));
    }
  }
  if(pdfDiff)diffs.push(pdfDiff);
  editMode=false;editPdf=null;
  await mut(id,()=>col.doc(id).update(patch));
  if(oldPdf&&'pdf' in patch)removePdfFiles(oldPdf);
  await addLog('Edição',diffs.length?diffs.join('; '):'Cadastro revisado sem alterações',titulo);
  renderModal(id);
  toast('Alterações salvas ✔');
}
async function fetchSynopsis(id){
  const b=books.find(x=>x.id===id);if(!b)return;
  const btn=$('synBtn');if(btn){btn.disabled=true;btn.textContent='Buscando sinopse…'}
  const cleanIsbn=normIsbn(b.isbn),vars=cleanIsbn?isbnVariants(cleanIsbn):[];
  let bk=null;
  if(cleanIsbn){
    const res=await resolveBookByVariants(vars.length?vars:[cleanIsbn]);
    bk=res.book;
  }
  if((!bk||!bk.sinopse)&&b.titulo){
    const byTit=await queryByTitleAuthor(b.titulo,b.autor||'');
    if(byTit)bk=bk?mergeBookMeta(bk,byTit):byTit;
  }
  if(bk&&(bk.sinopse||bk.editora||bk.ano||bk.paginas||bk.category)){
    const patch={};
    for(const k of ['sinopse','editora','ano','paginas'])if(!b[k]&&bk[k])patch[k]=bk[k];
    if(!b.categoria&&bk.category)patch.categoria=bk.category;
    if(Object.keys(patch).length){
      await mut(id,()=>col.doc(id).update(patch));
      const fNames={sinopse:'Sinopse',editora:'Editora',ano:'Publicação',paginas:'Páginas',categoria:'Categoria'};
      await addLog('Edição','Dados completados automaticamente: '+Object.keys(patch).map(k=>fNames[k]||k).join(', '),b.titulo);
    }
    toast(bk.sinopse?'Sinopse encontrada ✔':'Sinopse indisponível; dados atualizados');
  }else{
    toast('Sinopse não encontrada para esta obra');
    if(btn){btn.disabled=false;btn.textContent='Buscar sinopse'}
  }
}
if(typeof addEventListener==='function')addEventListener('keydown',e=>{if(e.key==='Escape'){if($('newsModal')&&!$('newsModal').hidden)closeWhatsNew();else if(openBookId)closeBook()}});
async function mut(id,fn){const b=books.find(x=>x.id===id);try{await fn(b)}catch(e){alert('Sem permissão para alterar o acervo.')}}
function lend(id,fromDetail=false,prefill=''){
  const b=books.find(x=>x.id===id);
  if(!b||free(b)<=0){toast('Nenhum exemplar disponível');return}
  openBookId=id;editMode=false;lendMode=true;reserveMode=false;delMode=false;
  modalOrigin=fromDetail?'detail':'list';lendPrefill=String(prefill||'').trim();
  renderModal(id);$('bookModal').hidden=false;
  const inp=$('lendNome');if(inp)inp.focus();
}
async function saveLend(id){
  const n=$('lendNome')?$('lendNome').value.trim():'';
  if(!n){if($('lendMsg'))say('lendMsg','Informe quem está levando o livro.','warn');if($('lendNome'))$('lendNome').focus();return}
  const prazo=Math.max(1,parseInt($('lendPrazo')?$('lendPrazo').value:'15',10)||15);
  const entry={nome:n,retiradoEm:Date.now(),prazo};
  const backToDetail=modalOrigin==='detail';
  lendMode=false;lendPrefill='';
  if(!backToDetail)closeBook();
  await mut(id,async b=>{
    const resv=(b.reservas||[]).filter(r=>String(r&&r.nome||'').toLowerCase()!==n.toLowerCase());
    await col.doc(id).update({emp:[...(b.emp||[]),entry],reservas:resv});
    await addLog('Empréstimo','Emprestado para '+n+' (prazo: '+prazo+' dias)',b.titulo);
  });
  if(backToDetail&&openBookId===id)openBook(id);
  toast('Empréstimo registrado ✔');
}
function reserve(id,fromDetail=false){
  const b=books.find(x=>x.id===id);if(!b)return;
  openBookId=id;editMode=false;lendMode=false;reserveMode=true;delMode=false;
  modalOrigin=fromDetail?'detail':'list';
  renderModal(id);$('bookModal').hidden=false;
  const inp=$('resNome');if(inp)inp.focus();
}
async function saveReserve(id){
  const n=$('resNome')?$('resNome').value.trim():'';
  if(!n){if($('resMsg'))say('resMsg','Informe quem deseja reservar o livro.','warn');if($('resNome'))$('resNome').focus();return}
  const b0=books.find(x=>x.id===id);
  if(b0&&(b0.reservas||[]).some(r=>String(r&&r.nome||'').toLowerCase()===n.toLowerCase())){
    if($('resMsg'))say('resMsg',n+' já está na fila de reserva desta obra.','warn');
    return;
  }
  const backToDetail=modalOrigin==='detail';
  reserveMode=false;
  if(!backToDetail)closeBook();
  await mut(id,async b=>{
    const next=[...(b.reservas||[]),{nome:n,criadoEm:Date.now()}];
    await col.doc(id).update({reservas:next});
    await addLog('Reserva','Reservado para '+n+' ('+next.length+'º na fila)',b.titulo);
  });
  if(backToDetail&&openBookId===id)openBook(id);
  toast('Reserva registrada ✔');
}
async function cancelReserve(id,ri){
  await mut(id,async b=>{
    const next=[...(b.reservas||[])],rem=next.splice(ri,1)[0];
    if(!rem)return;
    await col.doc(id).update({reservas:next});
    await addLog('Reserva','Reserva cancelada de '+(rem.nome||'leitor'),b.titulo);
    toast('Reserva cancelada');
  });
}
async function fulfillReserve(id,ri=0){
  const b0=books.find(x=>x.id===id);
  if(!b0||free(b0)<=0){toast('Nenhum exemplar disponível');return}
  await mut(id,async b=>{
    const resv=[...(b.reservas||[])],r=resv.splice(ri,1)[0];
    if(!r||!r.nome)return;
    const entry={nome:r.nome,retiradoEm:Date.now(),prazo:15};
    await col.doc(id).update({emp:[...(b.emp||[]),entry],reservas:resv});
    await addLog('Empréstimo','Emprestado para '+r.nome+' (via fila de reserva · 15 dias)',b.titulo);
    toast('Emprestado para '+r.nome+' ✔');
  });
}
async function renewLoan(id,i,extra=15){
  await mut(id,async b=>{
    const a=[...(b.emp||[])];
    if(!a[i])return;
    const l=normLoan(a[i]),inf=loanInfo(a[i]);
    const nextPrazo=l.retiradoEm?Math.max(l.prazo+extra,inf.dias+extra):extra;
    a[i]={nome:l.nome,retiradoEm:l.retiradoEm||Date.now(),prazo:nextPrazo};
    await col.doc(id).update({emp:a});
    await addLog('Empréstimo','Renovou empréstimo de '+(l.nome||'leitor')+' (+'+extra+' dias)',b.titulo);
    toast('Prazo renovado (+'+extra+' dias) ✔');
  });
}
function ret(id,i){
  mut(id,async b=>{
    const a=[...(b.emp||[])],who=a.splice(i,1)[0],inf=loanInfo(who);
    if(!who)return;
    lastReturned={id,loan:who,titulo:b.titulo};
    await col.doc(id).update({emp:a});
    await addLog('Devolução','Devolvido'+(inf.nome?' por '+inf.nome:'')+(inf.retiradoEm?' ('+inf.dias+' dia(s))':''),b.titulo);
    const resv=b.reservas||[];
    if(resv.length&&resv[0]&&resv[0].nome){
      toast('Devolvido · Reserva: '+resv[0].nome,'Emprestar',`fulfillReserve('${b.id}',0)`,6500);
    }else{
      toast('Devolução registrada','Desfazer','undoRet()',5200);
    }
  });
}
async function undoRet(){
  if(!lastReturned)return;
  const lr=lastReturned;lastReturned=null;
  const b0=books.find(x=>x.id===lr.id);if(!b0)return;
  await mut(lr.id,async b=>{
    await col.doc(lr.id).update({emp:[...(b.emp||[]),lr.loan]});
    await addLog('Empréstimo','Desfez devolução de '+(normLoan(lr.loan).nome||'leitor'),b.titulo);
  });
  toast('Devolução desfeita ✔');
}
function del(id,fromDetail=false){
  const b=books.find(x=>x.id===id);if(!b)return;
  openBookId=id;editMode=false;lendMode=false;reserveMode=false;delMode=true;modalOrigin=fromDetail?'detail':'list';renderModal(id);$('bookModal').hidden=false;
}
async function confirmDel(id){
  const b=books.find(x=>x.id===id);if(!b)return;
  delMode=false;closeBook();
  await mut(id,async()=>{await col.doc(id).delete();if(b.pdf)removePdfFiles(b.pdf);await addLog('Remoção','Livro removido do acervo',b.titulo||'')});
  toast('Livro removido ✔');
}
function dlFile(name,content,type){
  const a=document.createElement('a'),u=URL.createObjectURL(new Blob([content],{type}));
  a.href=u;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(u),1000);
}
function exportJson(){
  if(!books.length){toast('Nenhum livro para exportar');return}
  const day=new Date().toISOString().slice(0,10);
  dlFile('biblioteca-convento-'+day+'.json',JSON.stringify({version:2,exportedAt:new Date().toISOString(),books,logs},null,2),'application/json');
  addLog('Backup','Exportou backup JSON ('+books.length+' obra(s))');
  toast('Backup JSON exportado ✔');
}
function exportCsv(){
  if(!books.length){toast('Nenhum livro para exportar');return}
  const day=new Date().toISOString().slice(0,10);
  const cell=v=>'"'+String(v||'').replace(/"/g,'""')+'"';
  const cols=['titulo','autor','categoria','local','isbn','qtd','editora','ano','paginas','sinopse'];
  const head=['Título','Autor','Categoria','Localização','ISBN','Exemplares','Editora','Publicação','Páginas','Sinopse','Emprestado para'];
  const rows=[head.map(cell).join(';')];
  for(const b of books)rows.push([...cols.map(k=>cell(b[k])),cell((b.emp||[]).map(e=>normLoan(e).nome).join(', '))].join(';'));
  dlFile('biblioteca-convento-'+day+'.csv','\uFEFF'+rows.join('\r\n'),'text/csv;charset=utf-8');
  addLog('Backup','Exportou planilha CSV ('+books.length+' obra(s))');
  toast('Planilha CSV exportada ✔');
}
async function importBackup(inp){
  const f=inp.files&&inp.files[0];inp.value='';
  if(!f||!col)return;
  try{
    const parsed=JSON.parse(await f.text());
    const arr=Array.isArray(parsed)?parsed:(Array.isArray(parsed&&parsed.books)?parsed.books:null);
    if(!arr){toast('Arquivo de backup inválido');return}
    let n=0;
    for(const raw of arr){
      if(!raw||!String(raw.titulo||'').trim())continue;
      const isbn=normIsbn(raw.isbn),vars=isbnVariants(isbn);
      const ex=books.find(b=>b.id===raw.id||(isbn&&vars.includes(normIsbn(b.isbn))));
      const id=ex?ex.id:(raw.id||(isbn?'isbn'+isbn:'b'+Date.now()+'_'+n));
      const doc={
        isbn,titulo:String(raw.titulo).trim(),autor:String(raw.autor||'').trim(),
        local:String(raw.local||'').trim(),categoria:String(raw.categoria||'').trim(),
        sinopse:String(raw.sinopse||'').trim(),editora:String(raw.editora||'').trim(),
        ano:String(raw.ano||'').trim(),paginas:String(raw.paginas||'').trim(),
        qtd:Math.max(1,+raw.qtd||1),emp:Array.isArray(raw.emp)?raw.emp:[],reservas:Array.isArray(raw.reservas)?raw.reservas:[],
        foto:String(raw.foto||''),pdf:(raw.pdf&&raw.pdf.id)?raw.pdf:((ex&&ex.pdf)||null),criado:+raw.criado||Date.now(),criadoPor:String(raw.criadoPor||'')
      };
      await col.doc(id).set(doc);
      n++;
    }
    if(logsCol&&Array.isArray(parsed&&parsed.logs)){
      for(const lg of parsed.logs)if(lg&&lg.id&&lg.acao)await logsCol.doc(lg.id).set(lg);
    }
    if(n)await addLog('Importação',n+' livro(s) importado(s) via backup');
    toast(n?n+' livro(s) importado(s) ✔':'Nenhum livro válido encontrado');
  }catch(e){toast('Erro ao ler o arquivo JSON')}
}
if(typeof navigator!=='undefined'&&'serviceWorker' in navigator&&typeof location!=='undefined'&&/^https?:/.test(location.protocol)){
  navigator.serviceWorker.register('./sw.js').catch(()=>{});
}
function initRevealEffects(){
  if(typeof document==='undefined')return;
  const reduced=typeof window!=='undefined'&&window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const sections=document.querySelectorAll('.reveal-section');
  const tagline=document.querySelector('[data-tagline]');
  if(tagline){
    const words=tagline.textContent.trim().split(/\s+/);
    tagline.innerHTML=words.map(w=>`<span class="reveal-word${reduced?' is-active':''}">${esc(w)}</span>`).join(' ');
    if(!reduced&&'IntersectionObserver' in window){
      const wordEls=Array.from(tagline.querySelectorAll('.reveal-word'));
      const wordObs=new IntersectionObserver(entries=>{
        entries.forEach(en=>{
          if(!en.isIntersecting)return;
          const idx=wordEls.indexOf(en.target);
          setTimeout(()=>en.target.classList.add('is-active'),Math.max(0,idx)*35);
          wordObs.unobserve(en.target);
        });
      },{threshold:0.2,rootMargin:'0px 0px -8% 0px'});
      wordEls.forEach(el=>wordObs.observe(el));
    }else{
      tagline.querySelectorAll('.reveal-word').forEach(el=>el.classList.add('is-active'));
    }
  }
  if(reduced||!('IntersectionObserver' in window)){
    sections.forEach(s=>s.classList.add('is-visible'));
    return;
  }
  const secObs=new IntersectionObserver(entries=>{
    entries.forEach(en=>{
      if(!en.isIntersecting)return;
      en.target.classList.add('is-visible');
      secObs.unobserve(en.target);
    });
  },{threshold:0.12});
  sections.forEach(s=>secObs.observe(s));
}
if(typeof document!=='undefined'){
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',initRevealEffects);
  else initRevealEffects();
}
