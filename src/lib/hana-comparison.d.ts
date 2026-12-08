import type {ExchangeRateDataset,HanaComparisonQuote,CurrencyCode} from '../types/exchangeRate'
export const HANA_EFFECTIVE_FROM: '2026-11-19'
export const HANA_KRW_EFFECTIVE_FROM:'2026-12-08'
export const HANA_KRW_HISTORY_FROM:'2026-11-19'
export const HANA_KRW_HISTORY_THROUGH:'2026-12-07'
export const HANA_KRW_CURRENCIES:readonly CurrencyCode[]
export function validHanaQuote(currency:CurrencyCode,date:string,value:number,source:unknown):boolean
export function hanaComparison(data:Pick<ExchangeRateDataset,'hanaTransition'|'fetchedAt'>,currency:CurrencyCode,date:string,kind?:'krw_cross'):HanaComparisonQuote|null
