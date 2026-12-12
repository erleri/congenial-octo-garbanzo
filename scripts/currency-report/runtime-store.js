// Node-only service adapter. No credentials are read at import or returned.
import {createClient} from '@supabase/supabase-js'
import {assertLocalApi} from './local-db.js'
import {fingerprint} from './research-harness.js'
import {randomUUID} from 'node:crypto'
import {requiresRuntimeArchive,encodeRuntimeDocument,persistRuntimeDocument,restoreRuntimeDocument} from './runtime-document.js'

const canonical=value=>JSON.stringify(sort(value))
function sort(value){return Array.isArray(value)?value.map(sort):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,sort(value[k])])):value}
function ordered(value,field) {
 if(!value||typeof value[field]!=='string')throw Error('runtime_exact_bytes_missing')
 const copy={...value};delete copy[field]
 let parsed
 try{parsed=JSON.parse(value[field])}catch{throw Error('runtime_exact_json_invalid')}
 if(canonical(copy)!==canonical(parsed))throw Error('runtime_stored_projection_changed')
 return parsed
}
const preserveOrder=(value,field)=>({...value,[field]:JSON.stringify(value)})

// Only confirmed availability errors on these reads may pause exact work.
// SQL permissions/schema errors and unknown exceptions require repair. Keep
// provider messages/details out of execution records and never retry here.
const validityReads=new Set(['currency_report_operating_source_cache','load_currency_report_runtime_input'])
const temporaryCodes=new Set(['PGRST001','PGRST002','PGRST003','08000','08001','08003','08006','53300','57P01','57P02','57P03'])
export class RuntimeStoreError extends Error {
 constructor(operation,error,status){
  super(`runtime_store_${operation}_failed`)
  this.operation=operation
  this.code=error?.code??null
  this.temporary=temporaryCodes.has(error?.code)||!error?.code&&(
   [502,503,504].includes(status)||status===0&&/^(?:TypeError: fetch failed|AbortError:|TimeoutError:)/.test(error?.message??''))
 }
}
export const isTemporaryRuntimeReadError=error=>error instanceof RuntimeStoreError&&error.temporary&&validityReads.has(error.operation)
export const isFatalRuntimeStoreError=error=>error instanceof RuntimeStoreError&&!error.temporary
export const isTemporaryRuntimeStoreError=error=>error instanceof RuntimeStoreError&&error.temporary

export function assertRuntimeDestination(url,mode,env={}) {
 if(mode==='local')return assertLocalApi(url)
 const u=new URL(url)
 if(mode!=='workflow'||env.GITHUB_ACTIONS!=='true'||env.GITHUB_REPOSITORY!=='erleri/congenial-octo-garbanzo'
  ||u.protocol!=='https:'||!/^\w+\.supabase\.co$/.test(u.hostname)||u.port||u.pathname!=='/'||u.username||u.password||u.search||u.hash)
  throw Error('explicit_runtime_destination_required')
 return u.origin
}
export function createRuntimeStore({url,key,mode,env={},client}) {
 if(!key)throw Error('runtime_service_key_required')
 const endpoint=assertRuntimeDestination(url,mode,env)
 const recoveryExecutionId=randomUUID()
 const db=client??createClient(endpoint,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}})
 const rpc=async(name,args,signal)=>{
  const {data,error,status}=await db.rpc(name,args).abortSignal(signal?AbortSignal.any([signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000))
  if(error)throw new RuntimeStoreError(name,error,status)
  return data
 }
 const archive={
  storagePrepare:metadata=>rpc('prepare_currency_report_storage_object',{p_meta:metadata}),
  storageChunk:(id,index,data)=>rpc('put_currency_report_storage_chunk',{p_id:id,p_index:index,p_data:data}),
  storageSeal:id=>rpc('seal_currency_report_storage_object',{p_id:id}),
  storageReadChunk:(id,index)=>rpc('read_currency_report_storage_chunk',{p_id:id,p_index:index}),
  registerRuntimeDocument:(projection,packetText)=>rpc('register_currency_report_runtime_document',{p_projection:projection,p_packet_text:packetText})
 }
 const pack=async(value,kind,field)=>requiresRuntimeArchive(value)
  ?persistRuntimeDocument(encodeRuntimeDocument(value,kind),archive):preserveOrder(value,field)
 const unpack=async(value,field)=>value?.runtimeDocument
  ?restoreRuntimeDocument(value,(m,i)=>archive.storageReadChunk(m.id,i).then(b=>Buffer.from(b,'base64'))):ordered(value,field)
 return {
  recoveryExecutionId,
  workerState:event=>rpc('record_currency_report_worker_state',{p_event:event}),
  recoveryPolicy:()=>rpc('currency_report_recovery_policy'),
  recoveryCandidates:cursor=>rpc('currency_report_recovery_candidates',{p_after:cursor}),
  recordRecoveryLookup:r=>rpc('record_currency_report_recovery_lookup',{p_id:r.id,p_execution:r.executionId,p_diagnostic:r.diagnostic,p_receipt:r.receipt}),
  decideRecovery:r=>rpc('decide_currency_report_recovery',{p_id:r.id,p_execution:r.executionId}),
  recoveryAttempt:r=>rpc('currency_report_recovery_attempt',{p_task_key:r.taskKey,p_request_hash:r.requestHash,p_execution:recoveryExecutionId}),
  recoverTerminalCases:()=>rpc('recover_currency_report_terminal_cases',{p_execution:recoveryExecutionId}),
  environment:mode,
  runtimeDocumentCapability:()=>rpc('currency_report_runtime_document_capability'),
  recoverTechnicalHolds:revision=>rpc('recover_currency_report_operating_technical_holds',{p_revision:revision}),
  inspectTechnicalHolds:revision=>rpc('inspect_currency_report_operating_technical_holds',{p_revision:revision}),
  storageInspect:ids=>rpc('currency_report_storage_inspect',{p_ids:ids}),
  storagePrepare:metadata=>rpc('prepare_currency_report_storage_object',{p_meta:metadata}),
  storageChunk:(id,index,data)=>rpc('put_currency_report_storage_chunk',{p_id:id,p_index:index,p_data:data}),
  storageSeal:id=>rpc('seal_currency_report_storage_object',{p_id:id}),
  storageReadChunk:(id,index)=>rpc('read_currency_report_storage_chunk',{p_id:id,p_index:index}),
  storageIncident:r=>rpc('record_currency_report_storage_incident',{p_stage:r.stage,p_reason:r.reason??'verified',p_healthy:r.healthy,p_stats:r.stats??{}}),
  writerEndpointObservation:r=>rpc('observe_currency_report_writer_endpoint',{p_reason:r.reason,p_stage:r.stage??null,
   p_model:r.model??null,p_route:r.route??null,p_scheduled_run:r.scheduledRun??null}),
  control:()=>rpc('currency_report_runtime_control'),
  operatingPolicy:async()=>{
   const value=await rpc('currency_report_operating_policy')
   return value?.policy?.serializedOperatingPolicy?{...value,policy:ordered(value.policy,'serializedOperatingPolicy')}:value
  },
  sourceCache:async(currency,rules)=>{
   const rows=await rpc('currency_report_operating_source_cache',{p_currency:currency,p_rules:rules})
   return rows.map(r=>ordered(r,'serializedSourceReview'))
  },
  saveSourceReview:record=>rpc('save_currency_report_operating_source_review',{p_record:preserveOrder(record,'serializedSourceReview')}),
  officialInput:async(currency,definitions,asOf)=>{
   const text=await rpc('load_currency_report_official_input',{p_currency:currency,p_definitions:definitions,p_as_of:asOf})
   return text?JSON.parse(text):null
  },
  saveOfficialInput:record=>rpc('save_currency_report_official_input',{p_record_json:JSON.stringify(record)}),
  recordCorrections:r=>rpc('record_currency_report_corrections',{p_currency:r.currency,p_checked_at:r.checkedAt,p_candidates:r.candidates,p_coverage:r.coverage}),
  configureOperatingPolicy:(policy,revision)=>rpc('configure_currency_report_operating_policy',{p_policy:preserveOrder(policy,'serializedOperatingPolicy'),p_expected_revision:revision}),
  operatingBatch:key=>rpc('load_currency_report_operating_batch',{p_batch_key:key}),
  pendingBatches:revision=>rpc('pending_currency_report_operating_batches',{p_revision:revision}),
  supersedeBatch:r=>rpc('supersede_currency_report_operating_batch',{p_batch_key:r.key,p_revision:r.revision,p_reason:r.reason}),
  recoverableCalls:()=>rpc('currency_report_operating_recoverable_calls'),
  costEscrow:id=>rpc('currency_report_terminal_cost_escrow',{p_id:id}),
  escrowTerminalCost:(id,authorization)=>rpc('escrow_currency_report_terminal_failure',{p_id:id,p_authorization:authorization}),
  releaseUnsent:id=>rpc('release_currency_report_operating_unsent',{p_id:id}),
  supplyCheck:r=>rpc('record_currency_report_supply_check',{p_key:r.key,p_currency:r.currency,p_checked_at:r.checkedAt,p_result:r.result}),
  sourceMonitor:currency=>rpc('load_currency_report_source_monitor',{p_currency:currency}),
    sourceAdmissions:({signal}={})=>rpc('load_currency_report_source_admissions',{},signal),
    saveSourceProof:proof=>rpc('save_currency_report_source_proof',{p_proof:proof}),
    saveSourceTerms:(check,{signal}={})=>rpc('save_currency_report_source_terms',{p_check:check},signal),
  saveSourceMonitor:(state,previousBinding)=>rpc('save_currency_report_source_monitor',{p_state:state,p_previous_binding:previousBinding}),
  claimBatch:r=>rpc('claim_currency_report_operating_batch',{p_batch_key:r.key,p_owner:r.owner,p_revision:r.revision,
   p_payload:preserveOrder(r.payload,'serializedOperatingPayload'),p_budget_nano:r.budgetNano,p_max_calls:r.maxCalls}),
  batchCheckpoint:r=>rpc('checkpoint_currency_report_operating_batch',{p_batch_key:r.key,p_owner:r.owner,p_state:r.state,p_result:r.result}),
  claimCase:r=>rpc('claim_currency_report_operating_case',{p_batch_key:r.batchKey,p_owner:r.owner,p_case_key:r.key,
   p_case_id:r.caseId,p_currency:r.currency,p_material_hash:r.materialHash}),
  finishCase:r=>rpc('finish_currency_report_operating_case',{p_batch_key:r.batchKey,p_owner:r.owner,p_case_key:r.key,p_state:r.state,p_result:r.result}),
  job:async key=>{
   const j=await rpc('load_currency_report_runtime_job',{p_task_key:key})
   return j?{...j,context:await unpack(j.context,'serializedRuntimeContext'),
    response:j.response?ordered(j.response,'serializedRuntimeResponse'):null}:null
  },
  savedReview:async id=>{
   const row=await rpc('load_currency_report_saved_review',{p_run_id:id})
   if(!row)return null
   const {writer,run}=row
   return {run,seal:row.seal,writer:{...writer,context:await unpack(writer.context,'serializedRuntimeContext'),
    response:ordered(writer.response,'serializedRuntimeResponse')}}
  },
  reserveSavedReview:async (id,seal,r)=>rpc('reserve_currency_report_saved_review',{
   p_run_id:id,p_seal:seal,p_task_key:r.taskKey,p_request_hash:r.requestHash,
   p_context:await pack({...r.context,savedReviewRunId:id,savedReviewSeal:seal},'context','serializedRuntimeContext'),
   p_reserved_nano:r.reservedNano,p_revision:r.revision}),
  beginSavedReview:(run,seal,id,hash)=>rpc('begin_currency_report_saved_review',{p_run_id:run,p_seal:seal,p_id:id,p_hash:hash}),
  finishSavedReview:(run,seal,id,validation,cost)=>rpc('finish_currency_report_saved_review',{
   p_run_id:run,p_seal:seal,p_id:id,p_validation:validation,p_cost:cost}),
  stage:async task=>rpc('stage_currency_report_runtime_input',{p_task:await pack(task,'task','serializedRuntimeInput')}),
  input:async(currency,snapshotId)=>{const value=await rpc('load_currency_report_runtime_input',{p_currency:currency,p_snapshot_id:snapshotId});return value?unpack(value,'serializedRuntimeInput'):null},
  history:async currency=>Promise.all((await rpc('currency_report_runtime_history',{p_currency:currency})).map(async row=>({...row,
   ...(row.runtimeContext?.runtimeDocument?{runtimeContext:preserveOrder(await unpack(row.runtimeContext,'serializedRuntimeContext'),'serializedRuntimeContext')}:{})}))),
  check:r=>rpc('record_currency_report_runtime_check',{p_check_key:r.key,p_currency:r.currency,p_checked_at:r.checkedAt,p_result:r.result}),
  reserve:async r=>rpc('reserve_currency_report_runtime',{p_task_key:r.taskKey,p_currency:r.currency,p_date:r.baseDate,p_stage:r.stage,
   p_request_hash:r.requestHash,p_context:await pack({...r.context,...(r.context.recoveryRevision?{recoveryExecutionId:r.context.recoveryExecutionId??recoveryExecutionId}:{})},'context','serializedRuntimeContext'),p_reserved_nano:r.reservedNano,p_revision:r.revision,p_parent_id:r.parentId}),
  begin:(id,hash)=>rpc('begin_currency_report_runtime',{p_id:id,p_request_hash:hash}),
  checkpoint:(id,checkpoint)=>rpc('checkpoint_currency_report_runtime',{p_id:id,p_checkpoint:checkpoint}),
  receive:(id,response,actual)=>rpc('receive_currency_report_runtime',{p_id:id,p_response:preserveOrder(response,'serializedRuntimeResponse'),p_actual_nano:actual}),
  receiveAccounted:(id,response,actual,owner)=>rpc('receive_currency_report_runtime_accounted',{
   p_id:id,p_response:preserveOrder(response,'serializedRuntimeResponse'),p_actual_nano:actual,p_owner:owner}),
  reconcile:(id,responseId,actual,receipt)=>rpc('reconcile_currency_report_runtime_cost',{p_id:id,p_response_id:responseId,p_actual_nano:actual,p_receipt:receipt}),
  finish:(id,candidate,validation,cost)=>rpc('finish_currency_report_runtime',{p_id:id,p_candidate:candidate,p_validation:validation,p_cost:cost}),
 }
}
export const restoreOperatingPayload=value=>ordered(value,'serializedOperatingPayload')
// Only actual published records can move the anchor. A legacy non-historical
// publication without its fixed snapshot blocks bootstrap instead of guessing.
export function runtimePublications(rows,currency) {
 if(!Array.isArray(rows)||rows.length>1000)throw Error('runtime_history_required')
 return rows.flatMap(row=>{
  const report=row.report
  if(report?.testOnly===true||report?.historicalReview===true)return []
  const task=row.runtimeContext?ordered(row.runtimeContext,'serializedRuntimeContext').task:null
  if(!task?.snapshot||task.currency!==currency||report?.currency!==currency
   ||report.id==null||row.baseDate!==task.baseDate)throw Error('published_anchor_snapshot_unavailable')
  return [{id:report.id,currency,publishedAt:row.publishedAt,kind:['periodic','initial'].includes(task.purpose)?'periodic':task.purpose==='policy'?'policy':'market',
   state:'published',origin:'published_record',stored:true,approved:true,priceReviewed:true,historical:false,editorialOnly:false,withdrawn:false,
   snapshot:structuredClone(task.snapshot),report:structuredClone(report),materialEditions:structuredClone(task.materialEditions??[])}]
 })
}
export function assertStagedRuntimeInput(task) {
 const {binding,...body}=task??{}
 if(!binding||binding!==fingerprint(body)||task.status!=='prepared'||task.publicationApproved!==false)throw Error('runtime_input_binding_required')
 return task
}
