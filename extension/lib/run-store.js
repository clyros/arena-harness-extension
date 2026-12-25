(function(root){
 'use strict';
 const delivery=typeof module!=='undefined' && module.exports ? require('./delivery-state.js') : root.DSXDeliveryState;
 const KEY='dsx-reliable-runs-v1';
 function scopeKey(s){return JSON.stringify(['provider','workspace','conversationId','runId'].map(k=>{if(typeof s?.[k]!=='string' || !s[k].trim())throw Error('Invalid scope');return s[k];}));}
 const clone=v=>JSON.parse(JSON.stringify(v));
 function createRunStore({storage}){
  let tail=Promise.resolve();
  async function read(){const stored=(await storage.get(KEY))[KEY];if(stored===undefined)return {version:1,runs:{},results:{}};if(stored.version!==1 || !stored.runs || !stored.results)throw Error('Corrupt run store');return clone(stored);}
  function transaction(fn){const p=tail.then(async()=>{const db=await read();const result=fn(db);await storage.set({[KEY]:db});return clone(result);});tail=p.catch(()=>{});return p;}
  return {
   async load(scope){await tail;const db=await read(),key=scopeKey(scope);return {run:db.runs[key] || null,results:Object.values(db.results).filter(r=>scopeKey(r.scope)===key)};},
   saveRun(scope,state){return transaction(db=>{db.runs[scopeKey(scope)]=clone(state);return state;});},
   putResult(record){return transaction(db=>{scopeKey(record.scope);if(typeof record.resultId!=='string' || !record.resultId)throw Error('Invalid result ID');const key=JSON.stringify(record.resultId),old=db.results[key];if(old){if(scopeKey(old.scope)!==scopeKey(record.scope) || old.callId!==record.callId || old.body!==record.body)throw Error('Result identity conflict');return old;}db.results[key]=clone(record);return record;});},
   updateResult(id,event){return transaction(db=>{const key=JSON.stringify(id),old=db.results[key];if(!old)throw Error('Unknown result');const next=delivery.reduceDelivery(old,event);if(next.error)throw Error(next.error);db.results[key]=next.state;return next.state;});}
  };
 }
 const api={createRunStore,scopeKey};if(typeof module!=='undefined' && module.exports)module.exports=api;else root.DSXRunStore=api;
})(typeof globalThis!=='undefined' ? globalThis : this);