import fs from 'node:fs/promises'
import {pathToFileURL} from 'node:url'

const repo='erleri/congenial-octo-garbanzo'
const githubOrigin='https://api.github.com'
const workflow='generate-data.yml'

export async function checkMorningFx(env=process.env,fetchImpl=fetch){
 if(env.GITHUB_ACTIONS!=='true'||env.GITHUB_REPOSITORY!==repo||env.GITHUB_REF!=='refs/heads/main')throw Error('main_workflow_required')
 const database=new URL(env.VITE_SUPABASE_URL)
 if(database.href!=='https://amzvxggdomxerdffbfdt.supabase.co/'||!env.SUPABASE_SERVICE_ROLE_KEY)throw Error('verified_fx_store_required')
 const observe=async(run=null)=>{
  const response=await fetchImpl(new URL('/rest/v1/rpc/inspect_fx_morning_refresh',database),{
   method:'POST',headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,Authorization:`Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,'Content-Type':'application/json'},
   body:JSON.stringify({p_claim_run:run}),signal:AbortSignal.timeout(12000),
  })
  if(!response.ok)throw Error('fx_observation_unavailable')
  const record=await response.json()
  if(!['ready','late','waiting','before_check','partial_data','carried_only','partial_carry','weekend'].includes(record?.status))throw Error('invalid_fx_observation')
  return record
 }
 const github=async(subpath,options={})=>{
  const response=await fetchImpl(`${githubOrigin}/repos/${repo}/actions/workflows/${workflow}/${subpath}`,{
   ...options,headers:{Authorization:`Bearer ${env.GITHUB_TOKEN}`,Accept:'application/vnd.github+json','Content-Type':'application/json'},
   signal:AbortSignal.timeout(12000),
  })
  if(!response.ok)throw Error('fx_workflow_check_failed')
  return response
 }
 const result=await observe()
 if(result.status!=='late'||env.FX_RECOVERY_ENABLED!=='true')return {...result,recovery:'not_requested'}
 if(!env.GITHUB_TOKEN||!/^\d{1,15}$/.test(env.GITHUB_RUN_ID??''))throw Error('recovery_workflow_credentials_missing')
 const response=await github('runs?branch=main&per_page=20')
 const runs=(await response.json()).workflow_runs
 if(!Array.isArray(runs)||runs.some(run=>run.status!=='completed'))return {...result,recovery:'existing_run_or_queue'}
 const claim=await observe(Number(env.GITHUB_RUN_ID))
 if(claim.recoveryClaimed!==true)return {...claim,recovery:'not_claimed'}
 await github('dispatches',{method:'POST',body:JSON.stringify({
  ref:'main',inputs:{run_scope:'data-check',recovery_refresh_only:'true'},
 })})
 return {...claim,recovery:'data_only_dispatched'}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  const result=await checkMorningFx()
  const line=`FX morning observation: ${JSON.stringify(result)}`
  console.log(line)
  if(process.env.GITHUB_STEP_SUMMARY)await fs.appendFile(process.env.GITHUB_STEP_SUMMARY,`\n${line}\n`)
  if(['late','partial_data','carried_only','partial_carry'].includes(result.status))process.exitCode=2
 }catch{
  console.error('fx_morning_observation_failed: check the workflow connection and dispatch status')
  process.exitCode=1
 }
}
