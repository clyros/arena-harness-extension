// Read-only journal discovery. Only a trusted recovery action can import an outcome into
// the outbox, where the normal review and confirmation still precede any actual send.
(function(root){
  'use strict';
  async function discover({scope,provider,ask,request,current}) {
    const known=new Set(await request('known-outcomes',scope,null)), rows=[];
    let cursor='', partial=false;
    do {
      if(!current()) return {rows:[],partial:false};
      const page=await ask('journal-query',{review:'list',scope:{provider,workspace:scope.workspace,conversationId:scope.conversationId},cursor});
      if(page?.type!=='journal-page') throw Error('Host recovery unavailable');
      partial ||= page.partial;
      for(const item of page.items) if(item.scope?.provider===provider && item.scope.workspace===scope.workspace && item.scope.conversationId===scope.conversationId && !known.has(item.resultId)) rows.push(item);
      if(page.next && page.next<=cursor) throw Error('Invalid journal page');
      cursor=page.next;
    } while(cursor);
    return current()?{rows,partial}:{rows:[],partial:false};
  }
  async function importOutcome({item,scope,ask,request,current}) {
    if(!current() || item.interrupted || !item.resultId) return false;
    const ref={scope:item.scope,callId:item.callId,resultId:item.resultId};
    const value=await ask('journal-query',{review:'outcome',...ref});
    if(value?.type!=='journal-outcome' || !current()) throw Error('Outcome unavailable or conversation changed');
    const body=`Saved ${item.kind} for call ${item.callId} (${value.status}):\n${value.output}${value.truncated?'\n[Output shortened for delivery]':''}`;
    return request('import-outcome',scope,item.resultId,{batch:{ids:[item.resultId],body,documentId:'journal:'+item.resultId,sessionId:scope.conversationId,hasFiles:value.hasFiles,journalResults:[ref]}});
  }
  const api={discover,importOutcome};
  if(typeof module!=='undefined' && module.exports) module.exports=api;else root.DsxJournalReview=api;
})(globalThis);
