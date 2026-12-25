'use strict';
function createReliableExecution({journal,normalize,send,maxOutput=5242880}){
 const active=new Map();
 const fail=(id,status,error)=>send({type:'exit',id,status,code:null,error,durationMs:0});
 function prepare(request){
  if(!request.reliability)return true;
  if(request.reliability.version!==1){fail(request.id,'spawn_error','Unsupported reliability version');return false;}
  if(active.has(request.id)){fail(request.id,'conflict','Transport ID already active');return false;}
  try{
   const call={scope:request.reliability.scope,callId:request.reliability.callId,payload:normalize(request)};
   const c=journal.claim(call);
   if(c.kind==='conflict'){fail(request.id,'conflict','Call payload conflict');return false;}
   if(c.kind==='existing'){
    const r=c.record.results.find(r=>r.kind==='foreground-result') || c.record.results.find(r=>r.kind==='background-exit');
    if(!r){fail(request.id,'interrupted','Outcome unresolved; rerun blocked');return false;}
    const {output,attachment,jobId,...fields}=r.outcome;
    if(jobId) fields.job=jobId;
    if(request.tool==='poll' && fields.running===undefined) fields.running=fields.status==='running';
    if (attachment) {
      const images = require('./mcp-image.js');
      const image = images.firstImage({content: [{type: 'image', mimeType: attachment.mime, data: attachment.data}]});
      if (!image || image.size !== attachment.size) {
        fail(request.id, 'interrupted', 'Attachment requires explicit recovery');
        return false;
      }
      images.sendImage(send, request.id, image);
    }
    for(let i=0;output.length>i;i+=65536)send({type:'output',id:request.id,data:output.slice(i,i+65536)});
    send({type:'exit',id:request.id,...fields,resultId:r.resultId,replayed:true,durationMs:0});return false;
   }
   active.set(request.id,{call,token:c.ownerToken,output:'',truncated:false,attachment:null,background:Boolean(request.background)});return true;
  }catch(e){fail(request.id,'spawn_error','Journal: '+e.message);return false;}
 }
 function capture(message){
  const e=active.get(message.id);if(!e)return message;
  if(message.type==='output'){e.output+=message.data || '';if(e.output.length>maxOutput){e.output=e.output.slice(0,maxOutput);e.truncated=true;}return message;}
  if(message.type!=='exit')return message;
  if(e.finishedResult && !message.started){active.delete(message.id);return {...message,resultId:e.finishedResult.resultId};}
  if(message.started)e.launched=true;
  const kind=e.background ? (message.started ? 'background-launch' : 'background-exit') : 'foreground-result';
  const text=e.output+(message.output || '');
  const outcome={status:message.status,error:message.error ?? null,code:message.code ?? null,output:text.slice(0,maxOutput),truncated:e.truncated || Boolean(message.truncated) || text.length>maxOutput,attachment:e.attachment,checkpoint:message.checkpoint || null,jobId:message.job || null};
  if(typeof message.running==='boolean') outcome.running=message.running;
  try{const r=journal.finish(e.call,e.token,outcome,kind);const result=r.results.find(r=>r.kind===kind);if(kind!=='background-launch')active.delete(message.id);return {...message,resultId:result.resultId,reliability:{scope:e.call.scope,callId:e.call.callId,kind}};}
  catch(error){active.delete(message.id);return {type:'exit',id:message.id,status:'interrupted',code:null,error:'Completion journal failed: '+error.message};}
 }
 function attachment(id,value){const e=active.get(id);if(e)e.attachment=value ?? null;}
 function backgroundOutput(id,data){const e=active.get(id);if(e){e.backgroundOutput=((e.backgroundOutput || '')+data).slice(0,maxOutput);}}
 function completeBackground(id,fields){const e=active.get(id);if(!e)return;
  const outcome={status:fields.status,error:fields.error ?? null,code:fields.code ?? null,output:e.backgroundOutput || '',truncated:Boolean(fields.truncated),attachment:null,jobId:fields.jobId || null};
  try{const r=journal.finish(e.call,e.token,outcome,'background-exit');e.finishedResult=r.results.find(r=>r.kind==='background-exit');if(e.launched)active.delete(id);}catch(error){e.journalError=error.message;}
 }
 return {prepare,capture,attachment,backgroundOutput,completeBackground};
}
module.exports={createReliableExecution};
