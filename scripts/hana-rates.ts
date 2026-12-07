import { recordPriceResponse } from '../src/lib/price-provenance'
import type { FxPriceSource, CurrencyCode } from '../src/types/exchangeRate'

export const HANA_CURRENCIES = ['BRL', 'MXN', 'CLP', 'COP', 'PEN', 'ARS'] as const
const published = 'https://www.kebhana.com/cms/rate/wpfxd651_01i_01.do'
const cross = 'https://www.kebhana.com/cms/rate/wpfxd651_10i_01.do'
export interface HanaQuote {
  currency: CurrencyCode
  date: string
  value: number
  source: FxPriceSource
}
const clean = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/\s+/g, ' ').trim()
const validDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) && new Date(date).toISOString().slice(0, 10) === date
const number = (s: string) => {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s)) throw Error('hana_invalid_number')
  const value = Number(s.replaceAll(',', ''))
  if (!Number.isFinite(value) || value <= 0) throw Error('hana_nonpositive_number')
  return value
}

// The HTML response is parsed as data, with bounded size and a checked layout.
export async function parseHanaRates(html: string, kind: 'initial' | 'cross', requestedDate: string, capturedAt: string,
  initialBasis: 'initial' | 'krw_cross' = 'initial'): Promise<HanaQuote[]> {
  if (!validDate(requestedDate) || html.length > 1_000_000) throw Error('hana_invalid_input')
  const header = html.match(/<p\b[^>]*class="txtRateBox"[^>]*>([\s\S]*?)<\/p>/)?.[1]
  const days = header && clean(header).match(/기준일\s*:\s*(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일/)
  if (!days) throw Error('hana_reference_date_missing')
  const date = `${days[1]}-${days[2].padStart(2, '0')}-${days[3].padStart(2, '0')}`
  if (!validDate(date) || date > requestedDate) throw Error('hana_reference_date_invalid')
  const display = clean(header!)
  const clock = kind === 'initial' ? display.match(/고시일시\s*:\s*\d{4}년\s*\d{1,2}월\s*\d{1,2}일\s*(\d{2})시(\d{2})분(\d{2})초\s*\(1회차\)/) : null
  if (kind === 'initial' && !clock) throw Error('hana_initial_bulletin_required')
  const localTime = clock ? `${date} ${clock[1]}:${clock[2]}:${clock[3]}` : null
  const updatedAt = localTime ? new Date(localTime.replace(' ', 'T') + '+09:00').toISOString() : null
  if (!Number.isFinite(Date.parse(capturedAt)) || updatedAt && Date.parse(updatedAt) > Date.parse(capturedAt)) throw Error('hana_capture_clock_invalid')
  const table = html.match(/<table\b[^>]*>[\s\S]*?<\/table>/)?.[0]
  const head = table?.match(/<thead>[\s\S]*?<\/thead>/)?.[0]
  if (!head || !(kind === 'initial' ? /미화\s*환산율/.test(clean(head)) : /Cross Rate/.test(clean(head)))) throw Error('hana_columns_changed')
  const body = table?.match(/<tbody>[\s\S]*?<\/tbody>/)?.[0]
  const rows = Array.from((body ?? '').matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g), row =>
    Array.from(row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g), cell => clean(cell[1])))
  const currencies = kind === 'initial' ? HANA_CURRENCIES.slice(0, 4) : HANA_CURRENCIES.slice(4)
  const useKrw = kind === 'initial' && initialBasis === 'krw_cross'
  const usdRows = useKrw ? rows.filter(row => /\bUSD$/.test(row[0])) : []
  if (useKrw) {
    const firstRow = head.match(/<tr\b[^>]*>([\s\S]*?)<\/tr>/)?.[1] ?? ''
    const groups = Array.from(firstRow.matchAll(/<th\b([^>]*)>([\s\S]*?)<\/th>/g), m =>
      ({label:clean(m[2]),width:Number(m[1].match(/\bcolspan="(\d+)"/)?.[1] ?? '1')}))
    const position = groups.findIndex(group => /^매매\s*기준율$/.test(group.label))
    const preceding = groups.slice(0,position).reduce((count,group)=>count+group.width,0)
    if(position<0||groups[position].width!==1||preceding!==8||usdRows.length!==1||usdRows[0].length!==11) {
      throw Error('hana_krw_basis_missing')
    }
  }
  const usdKrw = useKrw ? usdRows[0][8] : null
  const numerator = usdKrw === null ? null : number(usdKrw)
  const quotes: HanaQuote[] = []
  for (const currency of currencies) {
    const matches = rows.filter(row => kind === 'initial' ? new RegExp(`\\b${currency}\\b`).test(row[0]) : row[2] === currency)
    if (matches.length !== 1 || matches[0].length !== (kind === 'initial' ? 11 : 5)) throw Error('hana_currency_row_changed_' + currency)
    const row = matches[0]
    if (kind === 'initial' && !row[0].endsWith(currency)) throw Error('hana_currency_unit_changed')
    const raw = useKrw ? row[8] : row.at(-1)!
    const rawValue = number(raw)
    const value = numerator !== null ? numerator / rawValue : kind === 'initial' ? 1 / rawValue : rawValue
    const bankQuote: NonNullable<FxPriceSource['bankQuote']> = usdKrw !== null
      ? {kind:'krw_cross',rawValue:raw,unit:'KRW_per_local',bulletin:1,usdKrw}
      : kind === 'initial' ? {kind,rawValue:raw,unit:'USD_per_local',bulletin:1}
        : {kind,rawValue:raw,unit:'local_per_USD',bulletin:null}
    const source = await recordPriceResponse('hana_bank', kind === 'initial' ? published : cross,
      {date,kind:bankQuote.kind,currency,raw,value,localTime,...(usdKrw !== null ? {usdKrw} : {})}, {providerDate:date,providerUpdatedAt:updatedAt,
        providerTimestampLocal:localTime,providerTimeZone:'Asia/Seoul',dateMeaning:'provider_payload_date',priceKind:'conversion_reference'})
    source.capturedAt = capturedAt
    source.transport = 'direct'
    source.bankQuote = bankQuote
    quotes.push({currency,date,value,source})
  }
  return quotes
}

async function fetchTable(date:string,kind:'initial'|'cross',initialBasis:'initial'|'krw_cross',fetchImpl:typeof fetch) {
  if (!validDate(date)) throw Error('hana_request_date_invalid')
  const day=date.replaceAll('-','')
  const body=new URLSearchParams({inqStrDt:day,inqEndDt:day,pbldDvCd:'1',
    inqKindCd:kind==='initial'?'1':'2',inqDvCd:'az',requestTarget:'searchContentDiv'})
  const response=await fetchImpl(kind==='initial'?published:cross,{method:'POST',body,
    signal:AbortSignal.timeout(20000),redirect:'error'})
  if(!response.ok)throw Error('hana_http_'+response.status)
  return parseHanaRates(await response.text(),kind,date,new Date().toISOString(),initialBasis)
}
export async function fetchHanaRates(date:string,fetchImpl=fetch,initialBasis:'initial'|'krw_cross'='initial'):Promise<HanaQuote[]> {
  return [...await fetchTable(date,'initial',initialBasis,fetchImpl),...await fetchTable(date,'cross',initialBasis,fetchImpl)]
}
export function fetchHanaKrwComparisons(date:string,fetchImpl=fetch) {
  return fetchTable(date,'initial','krw_cross',fetchImpl)
}
