import { useEffect, useState, type FormEvent } from 'react'
import { getReportClient } from '../lib/reports/client'
import { withConnectionDeadline } from '../lib/reports/connection-deadline'
import type { ExchangeRateDataset } from '../types/exchangeRate'
import { formatCellValue } from '../lib/formatters'
import { REPORT_CURRENCIES, reportLink } from '../lib/currencyReportAccess'
import type { CurrencyReport, ReportCurrency } from '../types/currencyReport'
import CurrencyReportDetail from './CurrencyReportDetail'
import '../local-report/report.css'
import './published-currency-report.css'

type Paragraph = { text: string; sources: string[] }
type Manuscript = { title: string; summary: string; paragraphs: Paragraph[] }
type Draft = {
  id: string
  currency: ReportCurrency
  base_date: string
  manuscript: Manuscript
}
type Preview = {
  action: 'publish' | 'correct' | 'blocked' | 'published'
  version: string
  report: CurrencyReport
  state: 'active' | 'superseded' | 'withdrawn' | null
}
export type ManualDraftBuffer = Manuscript & {
  owner: string
  currency: ReportCurrency
  date: string
  draftId: string | null
  expanded: boolean
}

const emptyParagraph = (): Paragraph => ({ text: '', sources: [''] })

export default function ManualCurrencyReportDraft({ dataset, owner, buffer, onChange, onPublished }: {
  dataset: ExchangeRateDataset | null
  owner: string
  buffer: ManualDraftBuffer | null
  onChange: (draft: ManualDraftBuffer) => void
  onPublished: () => void
}) {
  const initial: ManualDraftBuffer = {
    owner, currency: 'BRL', date: dataset?.baseDate ?? '', title: '', summary: '',
    paragraphs: [emptyParagraph()], draftId: null, expanded: false,
  }
  const draft = buffer?.owner === owner ? buffer : initial
  const { currency, date, title, summary, paragraphs, draftId, expanded } = draft
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [preview, setPreview] = useState<Preview | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const update = (fields: Partial<ManualDraftBuffer>) => {
    setPreview(null)
    setReason('')
    setNotice('')
    onChange({ ...draft, ...fields })
  }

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
    const showPreview = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'preview'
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
    setPreview(null)
    setReason('')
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
      onChange({ ...draft, ...manuscript, draftId: row.id })
      if (!showPreview) {
        setNotice('원고를 비공개 초안으로 저장했습니다.')
        return
      }
      const result = await withConnectionDeadline(async signal => {
        const client = await getReportClient()
        return client.rpc('preview_manual_currency_report', { p_draft_id: row.id }).abortSignal(signal)
      }, 5000).catch(() => null)
      if (result?.error?.code === '22023') {
        setNotice('원고를 저장했습니다. 본문에 남은 치환 표시나 공개할 수 없는 정보가 있는지 확인해 주세요.')
      } else if (!result || result.error || !result.data?.version) {
        setNotice('원고를 저장했습니다. 공개 화면을 불러오지 못했으니 미리보기를 다시 실행해 주세요.')
      } else setPreview(result.data)
    } catch {
      setNotice('저장 결과를 확인하지 못했습니다. 같은 원고를 다시 저장해도 판본이 중복되지 않습니다.')
    } finally { setBusy(false) }
  }

  const publish = async () => {
    if (busy || !draftId || !preview || !['publish', 'correct'].includes(preview.action)) return
    setBusy(true)
    setNotice('')
    try {
      const { data, error } = await withConnectionDeadline(async signal => {
        const client = await getReportClient()
        return client.rpc('publish_manual_currency_report', {
          p_draft_id: draftId, p_version: preview.version, p_reason: reason.trim() || null,
        }).abortSignal(signal)
      }, 5000)
      if (error || !data?.id) {
        setPreview(null)
        setNotice(error?.code === '55000' ? '공개본이나 기준환율이 바뀌었습니다. 미리보기에서 다시 확인해 주세요.'
          : error?.code === '22023' ? '원고의 공개 가능 정보와 정정 사유를 확인해 주세요.'
          : '발행 결과를 확인하지 못했습니다. 공개 화면 미리보기에서 현재 발행 상태를 다시 확인해 주세요.')
        return
      }
      setPreview({ ...preview, action: 'published', state: data.state })
      setNotice(data.state === 'active' ? '스페셜 리포트를 공식 발행했습니다.' : '이 판본의 공개 이력이 확인됐습니다.')
      onPublished()
    } catch {
      setPreview(null)
      setNotice('발행 응답을 확인하지 못했습니다. 미리보기에서 현재 발행 상태를 다시 확인해 주세요.')
    } finally { setBusy(false) }
  }

  return (
    <details className="review-operations manual-report-draft" open={expanded} onToggle={event => {
      if (expanded !== event.currentTarget.open) onChange({ ...draft, expanded: event.currentTarget.open })
    }}>
      <summary>스페셜 리포트 발행</summary>
      <p>완성한 원고를 붙여넣고, 독자 화면을 확인한 뒤 공식 발행하세요.</p>
      <form onSubmit={save}>
        <fieldset disabled={busy}>
          <label>저장한 초안
            <select value={draftId ?? ''} onChange={event => {
              if (event.target.value) loadDraft(event.target.value)
              else update({ ...initial, currency, expanded: true })
            }}>
              <option value="">새 초안</option>
              {drafts.map(row => <option key={row.id} value={row.id}>{row.currency} · {row.base_date} · {row.manuscript.title}</option>)}
            </select>
          </label>
          <div className="review-toolbar">
            <label>통화
              <select value={currency} disabled={!!draftId} onChange={event => update({ currency: event.target.value as ReportCurrency })}>
                {REPORT_CURRENCIES.map(code => <option key={code}>{code}</option>)}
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
            <button type="submit">비공개 초안 저장</button>
            <button type="submit" value="preview" className="review-primary">공개 화면 미리보기</button>
          </div>
        </fieldset>
      </form>
      {notice && <p role="status">{notice}</p>}
      {preview && <section className="report-experience design-a manual-report-preview" aria-label="공개 화면 미리보기">
        <CurrencyReportDetail report={preview.report} onBack={() => setPreview(null)} backLabel="미리보기 닫기" preview/>
        {preview.action === 'blocked' && <p className="review-hold">이 통화와 기준일에 일반 리포트 이력이 있어 스페셜 리포트를 발행할 수 없습니다.</p>}
        {preview.action === 'published' && <p role="status">
          {preview.state === 'active' ? '공식 발행 완료' : preview.state === 'withdrawn' ? '철회된 판본' : '정정으로 교체된 판본'}
          {' · '}<a href={`?run=${encodeURIComponent(preview.report.id)}${reportLink(currency, date)}`}>공개 주소 열기 →</a>
        </p>}
        {['publish', 'correct'].includes(preview.action) && <div className="review-toolbar">
          {preview.action === 'correct' && <label>정정 사유
            <input maxLength={500} value={reason} disabled={busy} onChange={event => setReason(event.target.value)}/>
          </label>}
          <button type="button" className="review-primary" disabled={busy || (preview.action === 'correct' && !reason.trim())}
            onClick={() => void publish()}>{preview.action === 'correct' ? '스페셜 리포트 정정 발행' : '스페셜 리포트 공식 발행'}</button>
        </div>}
      </section>}
    </details>
  )
}
