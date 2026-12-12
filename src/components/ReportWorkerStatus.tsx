import {useEffect,useState} from 'react'
import {getReportClient} from '../lib/reports/client'
import {withConnectionDeadline} from '../lib/reports/connection-deadline'

type WorkerState={
 lane:'daily'|'followup'|'saved_review';runId:string;status:'running'|'finished'|'waiting'|'attention'|'failed';
 stage:string;code:string|null;startedAt:string;updatedAt:string;lastFinishedAt:string|null
}
type Freshness={status:string;date:string;baseDate:string|null;syncedAt:string|null;observed:number;carried:number}
const freshnessLabels:Record<string,string>={ready:'오전 자료 확인',weekend:'주말 · 최근 고시 유지',before_check:'오전 확인 전',
 waiting:'오전 갱신 대기',late:'오전 갱신 확인 필요',partial_data:'일부 통화 자료 확인 필요',
 carried_only:'신규 고시 확인 필요 · 전부 이월',partial_carry:'일부 최초 고시 확인 필요 · 이월값 포함'}
const statusLabels={running:'실행 시작',finished:'정상 종료',waiting:'처리 대기',attention:'확인 필요',failed:'기술 장애'}
const laneLabels={daily:'정기 실행',followup:'리포트 전용',saved_review:'저장 원고 검토'}
const stages:Record<string,string>={startup:'시작',configuration:'설정 읽기',connect:'저장소 연결',load_fx:'환율 읽기',
 load_policy:'운영 정책',reconcile:'비용 복구',collect:'자료 수집',restore:'저장 입력 복원',freeze:'입력 저장',process:'원문·원고 처리',saved_review:'저장 원고 검토'}
const codes:Record<string,string>={failure:'처리 확인 필요',action_required:'운영 조치 필요',unexpected_error:'예상하지 못한 오류',
 database_unavailable:'저장소 연결 일시 장애',database_operation_failed:'저장소 요청 실패',input_file_unavailable:'입력 파일 읽기 실패',
 missing_service_key:'서버 설정 누락',invalid_store_destination:'저장소 주소 설정 불일치',input_invalid:'입력 형식 오류',setup_failed:'실행 환경 준비 실패'}
const kst=(value:string|null)=>value&&Number.isFinite(Date.parse(value))
 ?new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',dateStyle:'medium',timeStyle:'short'}).format(new Date(value))+' KST'
 :'기록 없음'

export default function ReportWorkerStatus(){
 const [runs,setRuns]=useState<WorkerState[]|null>(null)
 const [failed,setFailed]=useState(false)
 const [freshness,setFreshness]=useState<Freshness|null>(null)
 useEffect(()=>{
  let active=true
  const refresh=()=>withConnectionDeadline(async signal=>{
   const client=await getReportClient()
   const [result,fx]=await Promise.all([
    client.rpc('currency_report_worker_status').abortSignal(signal),
    client.rpc('fx_morning_refresh_admin').abortSignal(signal),
   ])
   if(active)setFreshness(fx.error?null:fx.data as Freshness|null)
   if(result.error||!Array.isArray(result.data))throw Error('worker_status_unavailable')
   if(active){setRuns(result.data);setFailed(false)}
  },3000).catch(()=>{if(active)setFailed(true)})
  void refresh()
  const timer=setInterval(()=>void refresh(),30000)
  return()=>{active=false;clearInterval(timer)}
 },[])
 return <section aria-label="최근 리포트 작업" role="status">
  {freshness&&<div className="runtime-status">
   <p><strong>환율 · {freshnessLabels[freshness.status]??'확인 필요'}</strong> · {freshness.date}</p>
   <p>저장 기준일 {freshness.baseDate??'미확인'} · 마지막 동기화 {kst(freshness.syncedAt)}</p>
   {freshness.baseDate===freshness.date&&<p>신규 관측 {freshness.observed}통화 · 이월 {freshness.carried}통화</p>}
  </div>}
  <h3>최근 리포트 작업</h3>
  {failed&&<p>현재 작업 상태를 확인할 수 없습니다. <a href="https://github.com/erleri/congenial-octo-garbanzo/actions">실행 기록 확인 ↗</a></p>}
  {!failed&&!runs?.length&&<p>{runs?'새 작업 기록 수신 전입니다.':'작업 상태를 확인하는 중입니다.'}</p>}
  {runs?.map(run=><div key={run.lane} className="runtime-status">
   <p><strong>{laneLabels[run.lane]} · {statusLabels[run.status]}</strong>
    {run.code&&<> · {stages[run.stage]??'실행 중'} · {codes[run.code]??'확인 필요'}</>}
    {/^[0-9]{1,15}$/.test(run.runId)&&<> · <a href={`https://github.com/erleri/congenial-octo-garbanzo/actions/runs/${run.runId}`}>실행 #{run.runId} ↗</a></>}</p>
   <p>마지막 시도 {kst(run.startedAt)} · 마지막 정상 종료 {kst(run.lastFinishedAt)}</p>
   {run.status==='running'&&<small>마지막 관측 {kst(run.updatedAt)} · 종료 시각이 오래 비어 있으면 실행 기록을 확인하세요.</small>}
  </div>)}
 </section>
}
