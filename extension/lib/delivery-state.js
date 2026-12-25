(function(root){
  'use strict';
  function reduceDelivery(state,event){
    const fail=()=>({state,error:'Invalid delivery transition'});
    if(!state || !event) return fail();
    if(state.state==='accepted') return {state,error:null};
    const next={...state};
    if(event.type==='submitted' && state.state==='queued'){
      if(typeof event.userMessageId!=='string' || !event.userMessageId.trim()) return fail();
      next.state='submitted'; next.userMessageId=event.userMessageId; next.error=null;
    } else if(event.type==='accepted' && ['submitted','uncertain'].includes(state.state)){
      next.state='accepted'; next.error=null;
    } else if(['uncertain','rejected'].includes(event.type) && state.state==='submitted'){
      next.state=event.type; next.error=event.error || event.type;
    } else if(event.type==='retry-requested' && ['uncertain','rejected'].includes(state.state) && event.confirmed===true){
      next.state='queued'; next.error=null;
    } else return fail();
    return {state:next,error:null};
  }
  const api={reduceDelivery};
  if(typeof module!=='undefined' && module.exports) module.exports=api;
  else root.DSXDeliveryState=api;
})(typeof globalThis!=='undefined' ? globalThis : this);