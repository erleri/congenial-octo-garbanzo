import type { DailyRate, ExchangeRateDataset, FxPriceSource } from '../types/exchangeRate'
import {getDashboardDaily,getDashboardPreviousDaily} from './dashboard-price.js'
import {DEFAULT_FRESHNESS_CALENDAR,elapsedBusinessDays,freshnessReferenceDate} from './reference-freshness.js'
export {DEFAULT_FRESHNESS_CALENDAR,elapsedBusinessDays} from './reference-freshness.js'
export type {FreshnessCalendar} from './reference-freshness.js'

const currencies = ['BRL','MXN','CLP','COP','PEN','ARS'] as const
const providers: Record<FxPriceSource['provider'], string> = {
  frankfurter_v1:'Frankfurter', exchange_rate_api:'ExchangeRate-API', open_er_api:'Open ER',
  currency_api:'Currency API', alpha_vantage:'Alpha Vantage', hana_bank:'하나은행', unverified_supplemental:'기존 보조 자료', manual_backfill:'수동 보완',
}
function carryOrigin(data:ExchangeRateDataset,row:DailyRate|undefined) {
  if(row?.imputationMethod!=='FFILL')return row
  const previous=data.dailyRates.reduce<DailyRate|undefined>((latest,candidate)=>
    candidate.currency===row.currency&&candidate.rateType===row.rateType&&candidate.date<row.date
    &&candidate.imputationMethod!=='FFILL'&&(!latest||candidate.date>latest.date)?candidate:latest,undefined)
  return previous?.imputationMethod==='NONE'&&previous.value!==null&&previous.value===row.value?previous:undefined
}

export function datasetStatus(data: ExchangeRateDataset | null, now=Date.now(), calendar=DEFAULT_FRESHNESS_CALENDAR) {
  if(!data)return {state:'unknown' as const,label:'자료 확인 중',quotes:[]}
  const date=freshnessReferenceDate(now,calendar)
  const quotes=currencies.map(currency=>{
    const row=getDashboardDaily(data.dailyRates,currency,data.baseDate)
    const carried=row?.imputationMethod==='FFILL'
    const appliedDate=carryOrigin(data,row)?.date
    const carriedFrom=carried?appliedDate??null:null
    const binding=appliedDate?data.priceProvenance?.quotesByDate[appliedDate]?.[currency]:undefined
    const source=binding&&binding.value===row?.value?data.priceProvenance?.sources[binding.sourceId]:undefined
    const previous=currency==='COP'&&source?.bankQuote?.kind==='krw_cross'&&!carried
      ?carryOrigin(data,getDashboardPreviousDaily(data.dailyRates,currency,data.baseDate)):undefined
    const priorBinding=previous?data.priceProvenance?.quotesByDate[previous.date]?.COP:undefined
    const priorBank=priorBinding&&priorBinding.value===previous?.value
      &&data.priceProvenance?.sources[priorBinding.sourceId]?.bankQuote?.kind==='krw_cross'
    const trm=data.hanaTransition?.krw?.copTrm
    const reference=(basis:string)=>{
      if(!trm||!Number.isFinite(Date.parse(trm.capturedAt))||!(Date.parse(trm.capturedAt)<=Date.parse(data.fetchedAt)))return null
      const matches=trm.observations.filter(p=>p.validFrom<=basis&&basis<=p.validThrough&&Number.isFinite(p.value)&&p.value>0)
      return matches.length===1?matches[0].value:null
    }
    const copComparison=priorBank&&previous?.imputationMethod==='NONE'&&previous.value&&typeof row?.value==='number'
      &&previous.date>=(data.hanaTransition?.krw?.effectiveFrom??'9999-12-31')&&Math.abs(row.value/previous.value-1)>=0.02
      ?{from:previous.date,to:data.baseDate,bankChange:row.value/previous.value-1,trmFrom:reference(previous.date),trmTo:reference(data.baseDate)}:null
    return {currency,source:source?providers[source.provider]:'출처 상세 미기록',providerDate:source?.providerDate??null,
      providerUpdatedAt:source?.providerUpdatedAt??null,price:source?.bankQuote?.kind==='krw_cross'?'최초 고시 매매기준율 환산'
        :source?.bankQuote?.kind==='cross'?'Cross Rate'
        :source?.priceKind==='conversion_reference'?'환산 기준':source?.priceKind==='provider_daily_close'?'공급자 일별 종가':'가격 정의 미확인',
      observed:!!row&&row.value!==null&&row.imputationMethod==='NONE'&&row.source!=='IMPUTED',
      verified:!!source&&source.priceKind!=='unverified',carried,carriedFrom,copComparison}
  })
  // A scheduled release is a minimum expected date, not a ceiling on valid data.
  // Early same-day data must not become unknown merely because releaseHour is pending.
  const today=freshnessReferenceDate(now,{...calendar,releaseHour:0})
  const future=data.baseDate>today
  const age=elapsedBusinessDays(data.baseDate,data.baseDate>date&&!future?data.baseDate:date,calendar.closedDates)
  const state=future||age===null?'unknown':age>calendar.maxBusinessDays?'late':'unverified'
  return {state,label:state==='late'?'갱신 확인 필요':state==='unknown'?'기준일 확인 필요':'기준시각 미확인',quotes}
}
