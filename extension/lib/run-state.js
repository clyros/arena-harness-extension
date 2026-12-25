(function(root){
  'use strict';
  function initialRun(){ return {phase:'running',generationSettled:false,pendingApprovalIds:[],activeCallIds:[],pendingResultIds:[]}; }
  function reduceRun(state,event){
    const fail=()=>({state,error:'Invalid run event'});
    if(!state || !event) return fail();
    if(['canceled','interrupted'].includes(state.phase)) return {state,error:null};
    const next={...state,pendingApprovalIds:[...state.pendingApprovalIds],activeCallIds:[...state.activeCallIds],pendingResultIds:[...state.pendingResultIds]};
    const changes={'approval-added':['pendingApprovalIds',true],'approval-resolved':['pendingApprovalIds',false],'call-started':['activeCallIds',true],'call-finished':['activeCallIds',false],'result-queued':['pendingResultIds',true],'result-accepted':['pendingResultIds',false]};
    if(Object.prototype.hasOwnProperty.call(changes,event.type)){
      if(typeof event.id!=='string' || !event.id.trim()) return fail();
      const [key,add]=changes[event.type];
      next[key]=add ? [...new Set([...next[key],event.id])] : next[key].filter(id=>id!==event.id);
    } else if(event.type==='generation-started') next.generationSettled=false;
    else if(event.type==='generation-settled') next.generationSettled=true;
    else if(['canceled','interrupted'].includes(event.type)) return {state:{...next,phase:event.type},error:null};
    else return fail();
    next.phase=next.pendingApprovalIds.length ? 'awaiting-approval' : next.activeCallIds.length ? 'executing' : next.pendingResultIds.length ? 'delivering' : next.generationSettled ? 'completed' : 'running';
    return {state:next,error:null};
  }
  const api={initialRun,reduceRun};
  if(typeof module!=='undefined' && module.exports) module.exports=api;
  else root.DSXRunState=api;
})(typeof globalThis!=='undefined' ? globalThis : this);