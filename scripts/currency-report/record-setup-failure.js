import fs from 'node:fs/promises'
import {pathToFileURL} from 'node:url'

// Only the dedicated report job calls this fallback, after checkout but before
// the worker can register an attempt. It has no model or email credentials.
export async function recordReportSetupFailure(env=process.env,fetchImpl=fetch){
 const runId=env.GITHUB_RUN_ID
 const attempt=env.GITHUB_RUN_ATTEMPT
 const lane=env.GITHUB_WORKFLOW==='Daily Dashboard Email'?'daily':'followup'
 if(env.GITHUB_ACTIONS!=='true'||env.GITHUB_REPOSITORY!=='erleri/congenial-octo-garbanzo'
  ||env.GITHUB_REF!=='refs/heads/main'||!/^\d{1,15}$/.test(runId??'')||!/^\d{1,6}$/.test(attempt??''))return false
 const url=new URL(env.VITE_SUPABASE_URL)
 if(!/^https:\/\/\w+\.supabase\.co\/?$/.test(url.href)||!env.SUPABASE_SERVICE_ROLE_KEY)return false
 const response=await fetchImpl(new URL('/rest/v1/rpc/record_currency_report_worker_state',url),{
  method:'POST',signal:AbortSignal.timeout(10000),headers:{
   apikey:env.SUPABASE_SERVICE_ROLE_KEY,Authorization:`Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,'Content-Type':'application/json',
  },body:JSON.stringify({p_event:{lane,runId,attempt:Number(attempt),status:'failed',stage:'startup',code:'setup_failed'}}),
 })
 return response.ok
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const recorded=await recordReportSetupFailure().catch(()=>false)
 const text=recorded?'Report setup failure was forwarded to administrator status.':'Report setup failed and the status endpoint did not confirm receipt.'
 console[recorded?'log':'error'](text)
 if(process.env.GITHUB_STEP_SUMMARY)await fs.appendFile(process.env.GITHUB_STEP_SUMMARY,`\n### Currency report: setup failure\n\n${text}\n`).catch(()=>{})
 if(!recorded)process.exitCode=1
}
