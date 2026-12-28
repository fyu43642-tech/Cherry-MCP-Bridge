// Accounting only. Legacy plan fields are read in place and never migrated.
export function hasFeeLimit(p){
 const b=p.budget
 return p.maxCostUSD!=null||b?.absoluteUSD!=null||[b?.total,b?.review,b?.correction,...Object.values(b?.perModel??{}),...Object.values(b?.perStep??{})].some(c=>c?.usd!=null)
}
export function usageTotals(p){
 const counts=['inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens','noCacheTokens','reasoningTokens','durationMs','toolDurationMs']
 const out={tokens:0,requests:0,unknown:0,unknownRequests:0,unknownTokens:0,executions:0,measured:0,usd:0,reportedRequests:0,estimatedRequests:0}
 const valid=n=>Number.isFinite(n)&&n>=0
 for(const s of p.steps)for(const a of s.attempts??[]){
  const u=a.result?.usage??a.terminalUsage
  if(!u&&!a.executionId&&!a.submitted)continue
  out.executions++
  if(!u){out.unknown++;out.unknownTokens++;out.unknownRequests++;continue}
  out.measured++
  for(const k of counts)if(valid(u[k]))out[k]=(out[k]??0)+u[k]
  if(valid(u.totalTokens))out.tokens+=u.totalTokens
  else if(valid(u.inputTokens)&&valid(u.outputTokens))out.tokens+=u.inputTokens+u.outputTokens
  else out.unknownTokens++
  if(Number.isInteger(u.requestCount)&&u.requestCount>0)out.requests+=u.requestCount
  else out.unknownRequests++
  if(u.hasUnpricedRecords||!Array.isArray(u.costs)||!u.costs.length||u.costs.some(c=>c.currency!=='USD'||!valid(c.amount)))out.unknown++
  else for(const c of u.costs){
   out.usd+=c.amount
   out.reportedRequests+=c.providerReportedRequestCount??0
   out.estimatedRequests+=c.computedRequestCount??0
  }
 }
 if(out.unknown)out.usd=null
 for(const k of counts)out[k]??=null
 return out
}
export function usageSummary(p){
 return {used:usageTotals(p),billing:'message statistics; not a provider invoice'}
}
