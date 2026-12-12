import {it,expect,vi} from 'vitest'
import {loadOperationalFxDataset} from '../load-fx-dataset.js'
import {operatingEntry,runObservedOperatingEntry} from './operating-entry.js'
import {operatingFixture} from './operating-fixture.js'
import {referenceReadiness,operatingResultState} from './operating-result.js'

it('records a workflow failure before a batch exists and masks external messages even if the status store is down',async()=>{
 const secret='untrusted private body or credential'
 vi.mocked(loadOperationalFxDataset).mockRejectedValueOnce(new Error(secret))
 const observation=vi.fn().mockImplementation(async state=>{
  if(state.status==='failed')throw new Error(secret)
 })
 const log=vi.fn()
 await expect(runObservedOperatingEntry({action:'execute',workspace:process.cwd(),store:{},env:{
  GITHUB_ACTIONS:'true',GITHUB_RUN_ID:'48810441907',GITHUB_RUN_ATTEMPT:'1'},observe:observation,log})).rejects.toThrow('report_worker_failed')
 expect(observation.mock.calls.map(([state])=>[state.status,state.stage,state.code])).toEqual([
  ['running','startup',null],['failed','load_fx','unexpected_error']
 ])
 expect(JSON.stringify(log.mock.calls)).toContain('status_write_failed')
 expect(JSON.stringify(log.mock.calls)).not.toContain(secret)
})

it('does not report a missing operating policy as a confirmed recovery',async()=>{
 const f=await operatingFixture()
 vi.mocked(loadOperationalFxDataset).mockResolvedValueOnce(f.dataset)
 const observe=vi.fn()
 await runObservedOperatingEntry({action:'execute',workspace:process.cwd(),store:{operatingPolicy:async()=>null},env:{
  GITHUB_ACTIONS:'true',GITHUB_RUN_ID:'48810441907',GITHUB_RUN_ATTEMPT:'2'},observe,log:vi.fn()})
 expect(observe.mock.calls.at(-1)?.[0]).toMatchObject({status:'waiting',stage:'load_policy'})
})

vi.mock('../load-fx-dataset.js',()=>({loadOperationalFxDataset:vi.fn()}))

it('continues the six-currency workflow after Seoul midnight without model dispatch',async()=>{
 const f=await operatingFixture()
 const asOf='2026-12-11T15:15:17Z',baseDate='2026-12-12'
 const offset=Date.parse(baseDate)-Date.parse(f.dataset.baseDate)
 const dataset={...f.dataset,baseDate,fetchedAt:'2026-12-11T15:12:14Z',
  dailyRates:f.dataset.dailyRates.map(row=>({...row,date:new Date(Date.parse(row.date)+offset).toISOString().slice(0,10)}))}
 vi.mocked(loadOperationalFxDataset).mockResolvedValueOnce(dataset)
 const acquire=vi.fn(async()=>({collection:null,reason:'no_enabled_country_news_route',networkCalls:0,completedAt:asOf}))
 const transport=vi.fn(()=>{throw Error('paid_dispatch_forbidden')})
 const result=await operatingEntry({action:'plan',workspace:process.cwd(),store:f.store,asOf,acquire,transport,
  fetchImpl:()=>{throw Error('offline_network_forbidden')},
  env:{GITHUB_ACTIONS:'true',FX_REPORT_GENERATOR:'currency',FX_REPORT_ENABLED:'true',FX_REPORT_DATA_REFRESH:'committed'}})
 expect(acquire).toHaveBeenCalledTimes(6)
 expect(result.collectionResults.map(row=>[row.currency,row.referenceStatus])).toEqual(
  ['BRL','MXN','COP','PEN','CLP','ARS'].map(currency=>[currency,'usable_reference']))
 expect(result.modelCalls).toBe(0)
 expect(transport).not.toHaveBeenCalled()
})

it('plans through the workflow entry using the shared FX loader without a local manifest, model key or sender',async()=>{
 const f=await operatingFixture()
 vi.mocked(loadOperationalFxDataset).mockResolvedValueOnce(f.dataset)
 const acquire=vi.fn(f.acquire),fetchImpl=vi.fn(()=>{throw Error('offline_network_forbidden')})
 const result=await operatingEntry({action:'plan',requireReady:true,workspace:process.cwd(),store:f.store,asOf:f.asOf,acquire,fetchImpl,
  env:{GITHUB_ACTIONS:'true',FX_REPORT_GENERATOR:'currency',FX_REPORT_ENABLED:'true',FX_REPORT_DATA_REFRESH:'committed'}})
 expect(result.collectionResults.map(row=>row.currency)).toEqual(['BRL','MXN','COP','PEN','CLP','ARS'])
 expect(acquire).toHaveBeenCalledTimes(6)
 expect(result.modelCalls).toBe(0)
 expect(result.referenceReadiness).toMatchObject({ready:true,failures:[],contentQualityEvaluated:false})
 expect(f.state.posts).toEqual([])
 expect(fetchImpl).toHaveBeenCalled();expect(result).toMatchObject({status:'runtime_endpoint_preflight_wait',reason:'writer_endpoint_metadata_unavailable',modelCalls:0})
 expect(fetchImpl.mock.calls.every(([,options])=>!options?.method||options.method==='GET')).toBe(true)
 expect(acquire.mock.calls.every(([args])=>args.mode==='live')).toBe(true)
})

it('rejects a readiness check used as execution, before accessing any credentials or store',async()=>{
 await expect(operatingEntry({action:'execute',requireReady:true})).rejects.toThrow('reference_readiness_is_plan_only')
})

it('fails readiness for a missing country, a reference comparison hold or a non-free result without grading content',async()=>{
 const f=await operatingFixture()
 vi.mocked(loadOperationalFxDataset).mockResolvedValueOnce(f.dataset)
 const result=await operatingEntry({action:'plan',workspace:process.cwd(),store:f.store,asOf:f.asOf,acquire:f.acquire,
  fetchImpl:async(url)=>{const d=await f.preflightSource();return {ok:true,status:200,json:async()=>url.endsWith('/zdr')?d.zdr:d.catalog}},env:{GITHUB_ACTIONS:'true',FX_REPORT_DATA_REFRESH:'committed'}})
 const missing={...result,collectionResults:result.collectionResults.slice(1)}
 expect(referenceReadiness(missing)).toMatchObject({ready:false})
 const held=structuredClone(result);held.collectionResults[0].publicationDecision.comparisonHolds.push('anchor_value_revised')
 const readiness=referenceReadiness(held)
 expect(readiness.failures).toContain('BRL:reference_not_ready')
 expect(operatingResultState({...held,referenceReadiness:readiness})).toMatchObject({kind:'failure',exitCode:1})
 expect(referenceReadiness({...result,modelCalls:1}).failures).toContain('non_free_readiness_result')
})

it('keeps free workflow research but sends no original or writing request when the FX refresh was not confirmed',async()=>{
 const f=await operatingFixture()
 vi.mocked(loadOperationalFxDataset).mockResolvedValueOnce(f.dataset)
 const acquire=vi.fn(f.acquire),transport=vi.fn(()=>{throw Error('paid_dispatch_forbidden')})
 const result=await operatingEntry({action:'execute',workspace:process.cwd(),store:f.store,asOf:f.asOf,acquire,transport,
  fetchImpl:()=>{throw Error('endpoint_lookup_forbidden')},
  env:{GITHUB_ACTIONS:'true',FX_REPORT_GENERATOR:'currency',FX_REPORT_ENABLED:'true',FX_REPORT_DATA_REFRESH:'not_confirmed'}})
 expect(acquire).toHaveBeenCalledTimes(6)
 expect(result.collectionResults.every(row=>row.referenceStatus==='upstream_fx_refresh_not_confirmed')).toBe(true)
 expect(result.modelCalls).toBe(0)
 expect(transport).not.toHaveBeenCalled()
 expect(f.store.drafts).toHaveLength(0)
})
