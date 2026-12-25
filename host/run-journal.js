'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const digest=s=>crypto.createHash('sha256').update(s).digest('hex');
function stable(value){
  if(value===null || typeof value==='string' || typeof value==='boolean') return JSON.stringify(value);
  if(typeof value==='number' && Number.isFinite(value)) return JSON.stringify(value);
  if(Array.isArray(value)) return '['+value.map(stable).join(',')+']';
  if(value && typeof value==='object' && Object.getPrototypeOf(value)===Object.prototype) return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+stable(value[k])).join(',')+'}';
  throw Error('Unsupported journal value');
}
const fingerprint=value=>digest(stable(value));
function canonicalScope(scope){
  const result={};
  for(const k of ['provider','workspace','conversationId','runId']){if(typeof scope?.[k]!=='string' || !scope[k].trim()) throw Error('Invalid scope '+k); result[k]=scope[k];}
  result.workspace=path.resolve(result.workspace); if(process.platform==='win32') result.workspace=result.workspace.toLowerCase();
  return result;
}
function createRunJournal({root=path.join(os.homedir(),'.dsx','runs-v1'),fsImpl=fs}={}){
  const io=fsImpl; root=path.resolve(root);
  const ensure=()=>io.mkdirSync(root,{recursive:true,mode:0o700});
  const clone=v=>JSON.parse(JSON.stringify(v));
  function publicRecord(r){const v=clone(r);delete v.ownerToken;return v;}
  function identity(call){if(typeof call?.callId!=='string' || !call.callId.trim()) throw Error('Invalid call ID');return {scope:canonicalScope(call.scope),callId:call.callId};}
  const fileFor=id=>path.join(root,fingerprint(id)+'.json');
  function read(file){const r=JSON.parse(io.readFileSync(file,'utf8'));if(r.version!==1 || !['claimed','completed'].includes(r.state) || !Array.isArray(r.results) || typeof r.ownerToken!=='string' || typeof r.fingerprint!=='string') throw Error('Corrupt journal record'); canonicalScope(r.scope);return r;}
  function writeExclusive(file,value){const fd=io.openSync(file,'wx',0o600);try{io.writeFileSync(fd,JSON.stringify(value));io.fsyncSync(fd);}finally{io.closeSync(fd);}}
  // Keep the existing claim files authoritative across upgrades. The review index contains
  // only pending result metadata, grouped by conversation across all of its runs.
  const indexRoot = path.join(root, 'review-v1');
  const ready = path.join(indexRoot, 'ready');
  const recordName = /^[a-f0-9]{64}\.json$/;
  function reviewDir({provider, workspace, conversationId}) {
    return path.join(indexRoot, fingerprint({provider, workspace, conversationId}));
  }
  function stamp(file) {
    const stat = io.statSync(file, {bigint:true});
    return `${stat.ino}:${stat.size}:${stat.mtimeNs}`;
  }
  function reviewEntry(r, revision) {
    return {
      ...identity(r), revision,
      interrupted: !r.results.length && r.state === 'claimed' && !r.retryCallId,
      results: r.results.filter(x => !x.receipt && !x.manualReceipt).map(x => ({
        resultId:x.resultId, kind:x.kind, hasFiles:Boolean(x.outcome.attachment),
      })),
    };
  }
  function saveReview(file, r, revision) {
    const entry = reviewEntry(r, revision);
    const dir = reviewDir(entry.scope);
    const dest = path.join(dir, path.basename(file));
    if (!entry.results.length && r.state === 'completed') {
      io.rmSync(dest, {force:true});
      return;
    }
    io.mkdirSync(dir, {recursive:true, mode:0o700});
    const temp = dest + '.' + crypto.randomUUID() + '.tmp';
    try {
      writeExclusive(temp, entry);
      io.renameSync(temp, dest);
    } finally {
      io.rmSync(temp, {force:true});
    }
  }
  function rebuildEntry(file) {
    const revision = stamp(file);
    const r = read(file);
    if (file !== fileFor(identity(r))) throw Error('Journal identity mismatch');
    if (revision !== stamp(file)) throw Error('Journal changed during indexing');
    saveReview(file, r, revision);
    return reviewEntry(r, revision);
  }
  // Backfill flat journals once. A damaged record remains blocked and the review stays partial.
  function ensureIndex() {
    if (io.existsSync(ready)) return true;
    let complete = true;
    for (const name of io.readdirSync(root).filter(n => recordName.test(n))) {
      try { rebuildEntry(path.join(root, name)); } catch { complete = false; }
    }
    if (complete) {
      io.mkdirSync(indexRoot, {recursive:true, mode:0o700});
      io.writeFileSync(ready, '1', {mode:0o600});
    }
    return complete;
  }
  function mutate(file,fn){
    const lock=file+'.lock';const fd=io.openSync(lock,'wx',0o600);let temp;
    try {
      const r=read(file), result=fn(r);
      temp=file+'.'+crypto.randomUUID()+'.tmp';
      writeExclusive(temp,r);
      io.renameSync(temp,file);
      // A crash between renames leaves the old stamp. Recovery repairs it from the committed record.
      try { saveReview(file, r, stamp(file)); } catch { /* the primary write already committed */ }
      return result===undefined ? publicRecord(r) : result;
    }
    finally{io.closeSync(fd);io.unlinkSync(lock);} // Abandoned locks fail closed; no timed lock stealing.
  }
  function claim(call){
    ensure();const id=identity(call),file=fileFor(id),fp=fingerprint(call.payload);
    const r={version:1,...id,fingerprint:fp,ownerToken:crypto.randomUUID(),state:'claimed',results:[]};
    const first = !io.existsSync(indexRoot) && !io.readdirSync(root).some(n => recordName.test(n));
    try{writeExclusive(file,r);}
    catch(e){if(e.code!=='EEXIST') throw e;const old=read(file);return {kind:old.fingerprint===fp ? 'existing' : 'conflict',record:publicRecord(old)};}
    try {
      saveReview(file, r, stamp(file));
      if (first) io.writeFileSync(ready, '1', {mode:0o600});
    } catch (error) {
      io.rmSync(ready, {force:true});
      throw error;
    }
    return {kind:'new',ownerToken:r.ownerToken,record:publicRecord(r)};
  }
  function finish(call,ownerToken,outcome,kind){
    if(!['foreground-result','background-launch','background-exit'].includes(kind)) throw Error('Invalid outcome kind');
    stable(outcome);const id=identity(call);
    return mutate(fileFor(id),r=>{
      if(r.ownerToken!==ownerToken || r.fingerprint!==fingerprint(call.payload)) throw Error('Journal ownership conflict');
      const resultId=digest(stable({...id,kind}));const old=r.results.find(x=>x.resultId===resultId);
      if(old){if(stable(old.outcome)!==stable(outcome)) throw Error('Outcome conflict');return;}
      r.results.push({resultId,kind,outcome:clone(outcome),submissions:[],receipt:null});
      if(kind!=='background-launch') r.state='completed';
    });
  }
  function snapshot(scope,{conversationOnly=false}={}){
    ensure();const wanted=canonicalScope(conversationOnly ? {...scope,runId:scope.runId || 'query'} : scope);
    const records=[];let partial=false;
    for(const name of io.readdirSync(root).filter(n=>/^[a-f0-9]{64}[.]json$/.test(n)).sort()) {
      try {
        const r=read(path.join(root,name));
        if(fileFor(identity(r))!==path.join(root,name)) throw Error('Journal identity mismatch');
        if(Object.keys(wanted).every(k=>(conversationOnly && k==='runId') || r.scope[k]===wanted[k])) records.push(publicRecord(r));
      } catch { partial=true; }
    }
    return {records,partial};
  }
  const list=(scope,options)=>snapshot(scope,options).records;
  function recoveryPage(scope, cursor='') {
    ensure();
    const wanted=canonicalScope({...scope,runId:'query'}), items=[];
    let partial = !ensureIndex();
    const dir = reviewDir(wanted);
    const names = io.existsSync(dir) ? io.readdirSync(dir).filter(n => recordName.test(n) && n > cursor).sort() : [];
    for(const name of names.slice(0,64)) {
      try {
        const file = path.join(root,name);
        let r;
        try {
          r = JSON.parse(io.readFileSync(path.join(dir,name), 'utf8'));
          if (file !== fileFor(identity(r)) || r.revision !== stamp(file) || !Array.isArray(r.results)) throw Error('Stale review');
        } catch { r = rebuildEntry(file); }
        if (reviewDir(r.scope) !== dir) throw Error('Journal scope mismatch');
        // The browser uses forward slashes on Windows. Echo its spelling only after the native comparison above.
        const reviewScope={...r.scope,workspace:scope.workspace};
        for (const x of r.results) items.push({scope:reviewScope,callId:r.callId,resultId:x.resultId,kind:x.kind,hasFiles:x.hasFiles});
        if (r.interrupted) items.push({scope:reviewScope,callId:r.callId,interrupted:true});
      } catch {partial=true;}
    }
    return {items,partial,next:names.length>64?names[63]:null};
  }
  function recoveryOutcome(scope,callId,resultId) {
    const r=read(fileFor(identity({scope,callId}))), x=target(r,scope,callId,resultId);
    if(x.receipt || x.manualReceipt) throw Error('Result already accepted');
    const o=x.outcome, text=String(o.output||'')+(o.error?'\n'+o.error:'');
    return {status:o.status,code:o.code,output:text.slice(0,20000),truncated:o.truncated || text.length>20000,hasFiles:Boolean(o.attachment)};
  }
  function receivedManually(scope,callId,resultId) {
    return mutate(fileFor(identity({scope,callId})),r=>{target(r,scope,callId,resultId).manualReceipt=true;return true;});
  }
  function locate(scope,resultId,callId){
    // Older extensions supplied only the outcome. Keep the scoped lookup for them.
    if(callId===undefined)callId=list(scope).find(r=>r.results.some(x=>x.resultId===resultId))?.callId;
    if(!callId)throw Error('Unknown journal result');
    return fileFor(identity({scope,callId}));
  }
  function target(r,scope,callId,id){
    if(stable(r.scope)!==stable(canonicalScope(scope)) || (callId!==undefined && r.callId!==callId))throw Error('Journal scope mismatch');
    const result=r.results.find(x=>x.resultId===id);if(!result)throw Error('Unknown journal result');return result;
  }
  function submissionValid(scope,s){return s && s.conversationId===canonicalScope(scope).conversationId && typeof s.userMessageId==='string' && s.userMessageId.trim();}
  function submit(scope,resultIds,submission,callId){
    if(!submissionValid(scope,submission) || !Array.isArray(resultIds) || !resultIds.length) throw Error('Invalid submission');
    const files=resultIds.map(id=>locate(scope,id,callId));
    return resultIds.map((id,i)=>mutate(files[i],r=>{const result=target(r,scope,callId,id);if(result.receipt) throw Error('Result already accepted');if(!result.submissions.some(s=>stable(s)===stable(submission))) result.submissions.push(clone(submission));}));
  }
  function acknowledge(scope,resultId,receipt,callId){
    if(scope?.provider==='arena' && receipt?.kind==='arena-http'){
      if(receipt.conversationId!==canonicalScope(scope).conversationId || !Number.isInteger(receipt.status) || receipt.status<200 || receipt.status>=300 || typeof receipt.submissionId!=='string' || !receipt.submissionId.trim()) throw Error('Invalid receipt');
      return mutate(locate(scope,resultId,callId),r=>{const result=target(r,scope,callId,resultId);if(result.receipt && stable(result.receipt)!==stable(receipt)) throw Error('Receipt conflict');result.receipt=clone(receipt);});
    }
    if(!submissionValid(scope,receipt) || typeof receipt.assistantMessageId!=='string' || !receipt.assistantMessageId.trim()) throw Error('Invalid receipt');
    return mutate(locate(scope,resultId,callId),r=>{const result=target(r,scope,callId,resultId);if(!result.submissions.some(s=>s.conversationId===receipt.conversationId && s.userMessageId===receipt.userMessageId)) throw Error('Receipt mismatch');if(result.receipt && stable(result.receipt)!==stable(receipt)) throw Error('Receipt conflict');result.receipt=clone(receipt);});
  }
  // Forgets a call that was claimed and never answered, so the same payload may be run again. Only a record still
  // in `claimed` may go: one that holds a result has been answered already, and releasing it would run the call a
  // second time. The user asking for the retry is what makes this safe — it is the only way out of a record a crash
  // left behind, and until now there was none.
  // A `background-launch` result is a receipt, not an answer: the call is answered by the job's exit, and a host
  // that dies between the two leaves the record `claimed` with a result on it. Measured 2026-12-01, `job-2` was
  // launched at 20:43 and the host was restarted before it ended; every later retry of that call answered "Outcome
  // unresolved; rerun blocked" and the release refused it, so the call was poisoned for the life of the chat. Only
  // a launch may be let go — any real result still refuses, because that call has been answered.
  function answered(record){return record.results.some(result=>result.kind!=='background-launch');}
  // Concurrent explicit retries receive the same successor without erasing the old claim.
  function authorizeRetry(scope,callId){
    const id=identity({scope,callId});
    return mutate(fileFor(id),record=>{
      if(record.state!=='claimed'||answered(record)) throw Error('That call already has a result.');
      record.retryCallId ||= 'retry-'+crypto.randomUUID();
      return {scope:id.scope,callId:record.retryCallId};
    });
  }
  function release(scope,callId){
    const id=identity({scope,callId});
    const file=fileFor(id);
    const lock=file+'.lock';const fd=io.openSync(lock,'wx',0o600);
    try { let record;
    try{record=read(file);}catch{throw Error('Nothing is blocked for that call.');}
    if(record.state!=='claimed' || answered(record)) throw Error('That call already has a result; there is nothing to release.');
    io.unlinkSync(file);
    io.rmSync(path.join(reviewDir(id.scope), path.basename(file)), {force:true});
    return {callId:id.callId,scope:id.scope};
    } finally {io.closeSync(fd);io.unlinkSync(lock);}
  }
  return {claim,finish,list,snapshot,recoveryPage,recoveryOutcome,receivedManually,submit,acknowledge,release,authorizeRetry};
}
module.exports={createRunJournal,canonicalScope,fingerprint};
