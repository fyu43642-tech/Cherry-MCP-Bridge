// A system workspace is bound to an existing native session, never a path supplied by the caller.
export function classifyWorkspace(registered,session,agentId,workspaceId){
 if(session&&(session.agentId!==agentId||session.workspaceId!==workspaceId))throw Error('SCHEDULE_PROJECT_SESSION_MISMATCH')
 if(session?.workspaceKind==='system')return 'system_session'
 if(registered)return 'registered'
 return session?.workspaceKind==='registered'?'registration_missing':'workspace_unverified'
}
export function requireWorkspace(kind){
 if(kind==='registration_missing')throw Error('SCHEDULE_WORKSPACE_REFRESH_REGISTRATION')
 if(kind!=='registered'&&kind!=='system_session')throw Error('SCHEDULE_WORKSPACE_CHECK_NATIVE_SESSION')
}
export function modelEvidence(agent,session,latest,visible){
 return {currentConfiguration:'unknown',lastExecution:latest?.model?{model:latest.model,messageId:latest.messageId,revision:latest.revision}:null,
 agentDefault:agent.model??null,catalogVisible:visible??null,exactModelGuaranteed:false,
 historyRevision:session?.historyRevision,checkedAt:new Date().toISOString()}
}
export function requireNativeConsent(args,session){
 if(!session)return
 if(args.model||!args.allowNativeSessionModel||args.maxTurns!==1)throw Error('SESSION_MODEL_UNVERIFIED')
}
