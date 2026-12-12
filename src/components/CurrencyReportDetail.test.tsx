import {renderToStaticMarkup} from 'react-dom/server'
import {expect,it} from 'vitest'
import CurrencyReportDetail from './CurrencyReportDetail'
import {syntheticDbReport} from '../../scripts/currency-report/local-db.js'
import {REPORT_CURRENCIES,approvedSelection,reportRoute} from '../lib/currencyReportAccess'
import {REPORT_COUNTRIES} from '../local-report/countries'
import type {CurrencyReport, CurrencyReportSummary} from '../types/currencyReport'

it('reads the approved publication basis separately from the daily change and omits a missing basis',()=>{
  const report={...syntheticDbReport('COP','2026-12-08',1),testOnly:false,status:'approved',purpose:'fx_explanation'} as CurrencyReport
  report.facts=[...report.facts.filter(f=>f.id!=='day'),{id:'day',label:'일간',value:-0.16}]
  const markup=renderToStaticMarkup(<CurrencyReportDetail report={report} publication={{generationReason:{
    purpose:'market',anchorBaseDate:'2026-11-13',periodicDueDate:'2026-11-30',cumulativePct:3.90431,thresholdPct:2,cumulativeTrigger:true,
  }}} onBack={()=>{}}/>)
  expect(markup).toContain('2026-11-13 비교 기준 대비 페소 3.90% 약세 · 정기 점검 도래')
  expect(markup).toContain('-0.16%')
  const regular=renderToStaticMarkup(<CurrencyReportDetail report={report} publication={{generationReason:{
    purpose:'periodic',anchorBaseDate:'2026-11-13',periodicDueDate:'2026-11-30',cumulativePct:3.90431,thresholdPct:2,cumulativeTrigger:false,
  }}} onBack={()=>{}}/>)
  expect(regular).toContain('정기 점검');expect(regular).not.toContain('3.90%')
  expect(renderToStaticMarkup(<CurrencyReportDetail report={report} onBack={()=>{}}/>)).not.toContain('발행 배경')
})

it('shows a special report as the finalized manuscript in preview and on its public page',()=>{
  const report={...syntheticDbReport('BRL','2026-12-01',1),testOnly:false,status:'approved',
    generationMode:'manual_special',observedDate:null} as CurrencyReport
  report.content.summary='원고에 작성한 BRL_per_USD 설명'
  report.content.change={...report.content.change,text:'승인할 최종 본문\n두 번째 줄'}
  report.facts=[{id:'spot',value:5.51,label:'앱 기준환율 · 보정값'}]
  report.series=[
    {date:'2026-11-26',value:5.82},{date:'2026-11-27',value:5.65},
    {date:'2026-11-30',value:5.56},{date:'2026-12-01',value:5.57},
  ]
  const preview=renderToStaticMarkup(<CurrencyReportDetail report={report} onBack={()=>{}} preview/>)
  const published=renderToStaticMarkup(<CurrencyReportDetail report={report} onBack={()=>{}}/>)
  for(const html of [preview,published]){
    expect(html).toContain('스페셜 리포트 · 편집 발행')
    expect(html).toContain(report.content.summary)
    expect(html).toContain(report.content.change.text)
    expect(html).toContain('앱 기준환율 · 보정값')
    expect(html).not.toContain('관측일')
    expect(html).toContain('기준환율 추이')
    expect(html.indexOf('기준환율 추이')).toBeLessThan(html.indexOf('승인할 최종 본문'))
    expect(html).toMatch(/<path d="M[^"]+M[^"]+"/)
    expect(html).not.toContain('차트 기간')
  }
  expect(preview).not.toContain('링크 복사')
  expect(published).toContain('링크 복사')
})

it('does not present an empty or causal headline for a periodic check supported only by business context',()=>{
  const report={...syntheticDbReport('PEN','2098-11-28',1),purpose:'periodic_check'} as CurrencyReport
  report.content.implications=[{...report.content.drivers[0],title:'확인한 소비 여건'}]
  report.content.drivers=[]
  const html=renderToStaticMarkup(<CurrencyReportDetail report={report} onBack={()=>{}}/>)
  expect(html).not.toContain('왜 움직였나')
  expect(html).not.toContain('why-column')
  expect(html).toContain('확인한 소비 여건')
  report.content.drivers=[{...report.content.implications[0]}]
  expect(renderToStaticMarkup(<CurrencyReportDetail report={report} onBack={()=>{}}/>)).toContain('이번 점검 배경')
})

it('labels a current report-only verified price separately from the legacy dashboard collection note',()=>{
  const report={...syntheticDbReport('BRL','2098-11-28',1),testOnly:false,observedDate:'2098-11-27',
    marketData:{fetchedAt:'2098-11-28T05:00:00Z',source:'UNKNOWN',rateType:'LOCAL_PER_USD',reportPriceBasis:{sourceAdapter:'brl-publisher-close/1',provider:'CNN Brasil (com informações da Reuters)',priceKind:'reported_spot_close',dateBasis:'publisher_stated_local_session_day',observations:[{localSessionDate:'2098-11-27'}]}},
    comparison:{inputHash:'synthetic',label:'Synthetic current draft',model:'Synthetic model',costUsd:0,average:null,preferred:false,provisional:true,publicationBlocked:true,historicalReview:false}} as unknown as CurrencyReport
  const html=renderToStaticMarkup(<CurrencyReportDetail report={report} onBack={()=>{}}/>)
  expect(html).toContain('리포트용 검증 가격 자료 수집')
  expect(html).toContain('현물시장 종가 보도값')
  expect(html).not.toContain('과거 사례 사후 검토')
  expect(html).not.toContain('운영 환율 수집')
})

it('renders all six approved currency routes while rejecting draft substitution and unsupported currencies',()=>{
  for(const currency of REPORT_CURRENCIES){
    const report={...syntheticDbReport(currency,'2098-11-28',1),status:'approved',publishedAt:'2098-11-28T12:00:00Z'} as CurrencyReport
    report.series=[{date:'2098-11-01',value:100},{date:'2098-11-27',value:102},{date:'2098-11-28',value:101}]
    const summary={...report,title:report.content.title,summary:report.content.summary} as CurrencyReportSummary
    expect(reportRoute(`#report/${currency}/2098-11-28`)?.currency).toBe(currency)
    expect(approvedSelection([summary],`#report/${currency}`)?.id).toBe(report.id)
    expect(approvedSelection([{...summary,status:'pending_review'}],`#report/${currency}`)).toBeUndefined()
    const html=renderToStaticMarkup(<CurrencyReportDetail report={report} onBack={()=>{}}/>)
    expect(html).toContain(REPORT_COUNTRIES[currency].name)
    expect(html).toContain('점 사이의 경로는 추정하지 않습니다')
    expect(html).not.toContain('<path d=')
  }
  expect(reportRoute('#report/ARP')).toBeNull()
  expect(reportRoute('#report/USD')).toBeNull()
})
