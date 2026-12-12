import {expect,it,vi} from 'vitest'
import {checkMorningFx} from './check-morning-fx.js'

const context={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'erleri/congenial-octo-garbanzo',GITHUB_REF:'refs/heads/main',
 VITE_SUPABASE_URL:'https://amzvxggdomxerdffbfdt.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'mock',GITHUB_TOKEN:'mock',
 GITHUB_RUN_ID:'100',FX_RECOVERY_ENABLED:'true'}
const response=(body:unknown)=>new Response(JSON.stringify(body),{status:200})

it('keeps weekend, carry-forward, early observations and disabled recovery read-only',async()=>{
 for(const status of ['ready','weekend','waiting','carried_only']){
  const fetchImpl=vi.fn(async()=>response({status}))
  await expect(checkMorningFx(context,fetchImpl)).resolves.toMatchObject({status,recovery:'not_requested'})
  expect(fetchImpl).toHaveBeenCalledTimes(1)
 }
 const fetchImpl=vi.fn(async()=>response({status:'late'}))
 await expect(checkMorningFx({...context,FX_RECOVERY_ENABLED:'false'},fetchImpl)).resolves.toMatchObject({recovery:'not_requested'})
 expect(fetchImpl).toHaveBeenCalledTimes(1)
})

it('does not enqueue recovery while the existing daily workflow is in flight',async()=>{
 const fetchImpl=vi.fn().mockResolvedValueOnce(response({status:'late'})).mockResolvedValueOnce(response({workflow_runs:[{status:'in_progress'}]}))
 await expect(checkMorningFx(context,fetchImpl)).resolves.toMatchObject({recovery:'existing_run_or_queue'})
 expect(fetchImpl).toHaveBeenCalledTimes(2)
})

it('claims one data-only dispatch without a report or recipient setting',async()=>{
 const fetchImpl=vi.fn().mockResolvedValueOnce(response({status:'late'})).mockResolvedValueOnce(response({workflow_runs:[]}))
  .mockResolvedValueOnce(response({status:'late',recoveryClaimed:true})).mockResolvedValueOnce(new Response(null,{status:204}))
 await expect(checkMorningFx(context,fetchImpl)).resolves.toMatchObject({recovery:'data_only_dispatched'})
 expect(JSON.parse(fetchImpl.mock.calls[3][1].body)).toEqual({ref:'main',inputs:{run_scope:'data-check',recovery_refresh_only:'true'}})
 expect(fetchImpl.mock.calls[3][0]).toMatch(/\/generate-data\.yml\/dispatches$/)
})

it('does not dispatch after a duplicate claim or when delayed past the window',async()=>{
 const fetchImpl=vi.fn().mockResolvedValueOnce(response({status:'late'})).mockResolvedValueOnce(response({workflow_runs:[]}))
  .mockResolvedValueOnce(response({status:'late',recoveryClaimed:false}))
 await expect(checkMorningFx(context,fetchImpl)).resolves.toMatchObject({recovery:'not_claimed'})
 expect(fetchImpl).toHaveBeenCalledTimes(3)
})
