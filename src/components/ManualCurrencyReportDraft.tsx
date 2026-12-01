import { useEffect, useState, type FormEvent } from 'react'
import { getReportClient } from '../lib/reports/client'
import { withConnectionDeadline } from '../lib/reports/connection-deadline'
import type { CurrencyCode, ExchangeRateDataset } from '../types/exchangeRate'
import { formatCellValue } from '../lib/formatters'

const currencies = ['BRL', 'MXN', 'COP', 'PEN', 'CLP', 'ARS'] as const
type Currency = Extract<CurrencyCode, typeof currencies[number]>
type Paragraph = { text: string; sources: string[] }
type Manuscript = { title: string; summary: string; paragraphs: Paragraph[] }
type Draft = {
  id: string
  currency: Currency
  base_date: string
  manuscript: Manuscript
}
export type ManualDraftBuffer = Manuscript & {
  owner: string
  currency: Currency
  date: string
  draftId: string | null
  expanded: boolean
}

const emptyParagraph = (): Paragraph => ({ text: '', sources: [''] })

export default function ManualCurrencyReportDraft({ dataset, owner, buffer, onChange }: {
  dataset: ExchangeRateDataset | null
  owner: string
  buffer: ManualDraftBuffer | null
  onChange: (draft: ManualDraftBuffer) => void
}) {
  const initial: ManualDraftBuffer = {
    owner, currency: 'BRL', date: dataset?.baseDate ?? '', title: '', summary: '',
    paragraphs: [emptyParagraph()], draftId: null, expanded: false,
  }
  const draft = buffer?.owner === owner ? buffer : initial
  const { currency, date, title, summary, paragraphs, draftId, expanded } = draft
  const update = (fields: Partial<ManualDraftBuffer>) => onChange({ ...draft, ...fields })
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [preview, setPreview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [publication, setPublication] = useState<{ currency: Currency; date: string; exists: boolean } | null>(null)

  useEffect(() => {
    let current = true
    void withConnectionDeadline(async signal => {
      const client = await getReportClient()
      return client.rpc('list_manual_currency_report_drafts').abortSignal(signal)
    }, 5000).then(({ data, error }) => {
      if (!current) return
      if (error) setNotice('저장된 개인 AI 원고를 불러오지 못했습니다.')
      else setDrafts(data ?? [])
    }).catch(() => {
      if (current) setNotice('저장된 개인 AI 원고를 불러오지 못했습니다.')
    })
    return () => { current = false }
  }, [])

  useEffect(() => {
    if (!preview || !date) return
    let current = true
    void withConnectionDeadline(async signal => {
      const client = await getReportClient()
      return client.rpc('resolve_currency_report', { p_currency: currency, p_date: date }).abortSignal(signal)
    }, 5000).then(({ data, error }) => {
      if (current && !error) setPublication({ currency, date, exists: !!data?.id })
    }).catch(() => undefined)
    return () => { current = false }
  }, [currency, date, preview])

  const reference = dataset?.dailyRates.find(row => row.currency === currency
    && row.rateType === 'LOCAL_PER_USD' && row.date === date && row.value != null)

  const updateParagraph = (index: number, fields: Partial<Paragraph>) => {
    update({ paragraphs: paragraphs.map((row, position) => position === index ? { ...row, ...fields } : row) })
  }

  const loadDraft = (id: string) => {
    const draft = drafts.find(row => row.id === id)
    if (!draft) return
    update({ draftId: id, currency: draft.currency, date: draft.base_date, ...draft.manuscript })
    setNotice('')
  }

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    const manuscript = { title: title.trim(), summary: summary.trim(), paragraphs: paragraphs.map(row => ({
      text: row.text.trim(),
      sources: [...new Set(row.sources.map(url => url.trim()).filter(Boolean))],
    })) }
    if (!manuscript.title || !manuscript.summary || manuscript.paragraphs.some(row => !row.text || row.sources.length < 1
      || row.sources.length > 4 || row.sources.some(url => !/^https:\/\/[a-zA-Z0-9.-]+([/?#]|$)/.test(url) || /\s/.test(url)))) {
      setNotice('제목·요약과 문단별 본문·HTTPS 출처 주소를 확인해 주세요.')
      return
    }
    setBusy(true)
    setNotice('')
    try {
      const { data, error } = await withConnectionDeadline(async signal => {
        const client = await getReportClient()
        return client.rpc('save_manual_currency_report_draft', {
          p_currency: currency, p_base_date: date, p_manuscript: manuscript, p_parent_id: draftId,
        }).abortSignal(signal)
      }, 5000)
      if (error || !data?.id) throw Error('manual_draft_save_failed')
      const row = { id: data.id, currency, base_date: date, manuscript }
      setDrafts(current => [row, ...current.filter(item => item.id !== row.id)].slice(0, 20))
      update({ draftId: row.id })
      setNotice('개인 AI 원고를 비공개 초안으로 저장했습니다.')
    } catch {
      setNotice('저장 결과를 확인하지 못했습니다. 같은 원고를 다시 저장해도 판본이 중복되지 않습니다.')
    } finally { setBusy(false) }
  }

  return (
    <details className="review-operations manual-report-draft" open={expanded} onToggle={event => {
      if (expanded !== event.currentTarget.open) update({ expanded: event.currentTarget.open })
    }}>
      <summary>개인 AI 원고 등록</summary>
      <form onSubmit={save}>
        <fieldset disabled={busy}>
          <label>저장한 초안
            <select value={draftId ?? ''} onChange={event => {
              if (event.target.value) loadDraft(event.target.value)
              else { onChange({ ...initial, currency, expanded: true }); setNotice('') }
            }}>
              <option value="">새 초안</option>
              {drafts.map(row => <option key={row.id} value={row.id}>{row.currency} · {row.base_date} · {row.manuscript.title}</option>)}
            </select>
          </label>
          <div className="review-toolbar">
            <label>통화
              <select value={currency} disabled={!!draftId} onChange={event => update({ currency: event.target.value as Currency })}>
                {currencies.map(code => <option key={code}>{code}</option>)}
              </select>
            </label>
            <label>기준일 <input required type="date" value={date} disabled={!!draftId} onChange={event => update({ date: event.target.value })} /></label>
          </div>
          <p className="table-help">{reference ? `앱 기준환율 ${formatCellValue(reference.value, reference.status, currency)} ${currency} / USD · ${reference.date}` : '선택한 날짜의 기준환율을 확인할 수 없습니다.'}</p>
          <label>제목 <input required maxLength={160} value={title} onChange={event => update({ title: event.target.value })} /></label>
          <label>요약 <textarea required maxLength={1000} rows={2} value={summary} onChange={event => update({ summary: event.target.value })} /></label>
          {paragraphs.map((row, index) => (
            <fieldset key={index}>
              <legend>문단 {index + 1}</legend>
              <label>본문 <textarea required maxLength={2400} rows={3} value={row.text} onChange={event => updateParagraph(index, { text: event.target.value })} /></label>
              <label>출처 URL (한 줄에 하나) <textarea required maxLength={6100} rows={2} value={row.sources.join('\n')}
                onChange={event => updateParagraph(index, { sources: event.target.value.split('\n') })} /></label>
              {paragraphs.length > 1 && <button type="button" onClick={() => update({ paragraphs: paragraphs.filter((_, i) => i !== index) })}>문단 삭제</button>}
            </fieldset>
          ))}
          <div className="review-toolbar">
            <button type="button" disabled={paragraphs.length >= 6} onClick={() => update({ paragraphs: [...paragraphs, emptyParagraph()] })}>문단 추가</button>
            <button type="button" aria-expanded={preview} onClick={() => setPreview(value => !value)}>미리보기</button>
            <button type="submit" className="review-primary">비공개 초안 저장</button>
          </div>
        </fieldset>
      </form>
      {notice && <p role="status">{notice}</p>}
      {preview && <article className="report-review-item">
        <p>{currency} · {date} · 개인 AI 원고</p>
        {publication?.currency === currency && publication.date === date && publication.exists
          && <p className="review-hold">같은 기준일의 공개본이 있습니다. 내용 변경은 기존 공개본 정정으로 검토합니다.</p>}
        <h3>{title}</h3><p>{summary}</p>
        {paragraphs.map((row, i) => <div key={i}><p>{row.text}</p>
          <ul>{row.sources.filter(Boolean).map((source, index) => <li key={index}>{source}</li>)}</ul>
        </div>)}
      </article>}
    </details>
  )
}
