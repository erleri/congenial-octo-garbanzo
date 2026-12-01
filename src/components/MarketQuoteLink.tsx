import type { CurrencyCode } from '../types/exchangeRate'

const quotes: Partial<Record<CurrencyCode, string>> = {
  BRL: 'usd-brl',
  MXN: 'usd-mxn',
  COP: 'usd-cop',
  PEN: 'usd-pen',
  CLP: 'usd-clp',
  ARS: 'usd-ars',
}

export default function MarketQuoteLink({ currency }: { currency: CurrencyCode }) {
  const pair = quotes[currency]
  if (!pair) return null

  return (
    <a
      className="market-quote-link"
      href={`https://kr.investing.com/currencies/${pair}`}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`${currency} Investing.com 시장 시세 (새 탭)`}
      title="Investing.com 시장 시세 · 거래 시각과 지연 여부는 현지 페이지에서 확인"
    >
      시장 시세 ↗
    </a>
  )
}
