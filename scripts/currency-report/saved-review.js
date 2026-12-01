import {prepareSavedRuntimeReview,runCurrencyRuntime,runtimeMode,runtimeNano} from './runtime.js'
import {restoreOperatingPayload} from './runtime-store.js'
import {restoreFrozenInput} from './operating-storage.js'
import {assertOperatingPolicy,operatingConfigurationHolds,operatingPolicyDraft} from './operating-policy.js'
import {currentSourceAdmissionHold} from './source-admission-catalog.js'
import {frozenSourceReviewHolds} from './operating-refresh.js'
import {writerEndpointFailure,endpointError} from './endpoint-metadata.js'
import {BASE_CALL_USD,recurringFinalReviewUsd} from './writer-policy.js'

export async function runSavedReview({id,execute,store,env,asOf,sourcePlan,sourceRegister,processingRules,preflight,send,reconcile}){
 const result=(status,fields={})=>({status,runId:id,modelCalls:0,publicationApproved:false,...fields})
 if(runtimeMode(env)!=='currency')return result('runtime_disabled')
 const [saved,control,policyRecord]=await Promise.all([store.savedReview(id),store.control(),store.operatingPolicy()])
 if(!saved)return result('saved_review_not_eligible')
 if(!policyRecord?.policy)return result('saved_review_policy_hold')
 const policy=assertOperatingPolicy(policyRecord.policy)
 const current=operatingPolicyDraft({sourcePlan,sourceRegister,processingRules})
 if(policy.state!=='operator_configured'||operatingConfigurationHolds(policy,control).length||
   policy.processingRulesBinding!==current.processingRulesBinding||
   policy.sourceCatalogBinding!==current.sourceCatalogBinding)return result('saved_review_policy_hold')
 const finalReviewUsd=recurringFinalReviewUsd(control,policy.state)
 const {task,selected}=prepareSavedRuntimeReview(saved.run,saved.writer,finalReviewUsd)
 const reservationLimitNano=finalReviewUsd>BASE_CALL_USD?control.final_review_limit_nano:
  Math.min(control.per_call_limit_nano,runtimeNano(policy.limits.perCallUsd))
 if(task.writer!==policy.writer||task.sourceUseReview?.externalModel!=='pass'||selected.body.model!==policy.destination.model||
   selected.profile.route!==(policy.destination.reviewProvider??policy.destination.provider)||
   runtimeNano(selected.maximumUsd)>Math.min(reservationLimitNano,runtimeNano(policy.limits.batchUsd))||
   policy.limits.maxCalls<1)return result('saved_review_policy_hold')
 const batchKey=saved.writer.context.operatingBatchKey
 if(!batchKey)return result('saved_review_source_input_missing')
 const batch=await store.operatingBatch(batchKey)
 if(!batch?.payload)return result('saved_review_source_input_missing')
 const frozen=await restoreFrozenInput(batch.payload,store,restoreOperatingPayload)
 const original=frozen.prepared?.privateCountries?.find(c=>c.currency===task.currency)
 if(!original||!task.materialEditions?.length)return result('saved_review_source_input_missing')
 const used=new Set(task.materialEditions.map(item=>item.url))
 const country={...original,collection:{...original.collection,originals:original.collection.originals.filter(o=>used.has(o.url))}}
 if(!country.collection.originals.length)return result('saved_review_source_input_missing')
 const checkSources=async()=>{
  const flags=await currentSourceAdmissionHold({country,store,sourcePlan,sourceRegister,asOf})
  if(flags)return flags
  const cache=await store.sourceCache(task.currency,policy.processingRulesBinding)
  return frozenSourceReviewHolds(original,cache,policy.processingRulesBinding,{materialEditions:task.materialEditions})[0]
 }
 const hold=await checkSources()
 if(hold)return result(hold)
 if(!execute){
  try{
   const verified=await preflight(selected.body,selected.profile)
   if(verified.model!==selected.body.model||verified.route!==selected.profile.route||verified.zdr!==true||verified.dataCollection!=='deny')
    throw endpointError('request_configuration')
  }catch(error){
   const {reason,diagnostic}=writerEndpointFailure(error,selected.profile,'reviewer')
   return result('runtime_endpoint_preflight_wait',{reason,endpointDiagnostic:diagnostic})
  }
  return result('saved_review_ready',{currency:task.currency,baseDate:task.baseDate,maximumUsd:selected.maximumUsd})
 }
 const scoped={...store,
  reserve:async request=>{
   const sourceHold=await checkSources()
   return sourceHold?{reserved:false,reason:sourceHold}:store.reserveSavedReview(id,saved.seal,request)
  },
  begin:(job,hash)=>store.beginSavedReview(id,saved.seal,job,hash),
  finish:(job,_candidate,validation,cost)=>store.finishSavedReview(id,saved.seal,job,validation,cost),
 }
 return runCurrencyRuntime({task,asOf,env,store:scoped,savedReview:{...saved,finalReviewUsd},preflight,send,reconcile})
}
