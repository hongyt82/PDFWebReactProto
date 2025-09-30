// PDFViewerCanvas.tsx (patched)
// - BASE 좌표(720x1020) 고정: 뷰어/JSON/저장 모두 동일 기준
// - 저장 시 pct만 신뢰해 PDF 좌표로 변환 (px fallback 제거)
// - 체크마크는 선 2개로 그려 폰트 의존 제거(옵션으로 NotoSansKR 사용)
// - 디버그 프레임/그리드 토글 제공

import { useEffect, useRef, useState } from 'react'
import * as pdfjsLib from 'pdfjs-dist'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/pdf'
import workerSrc from 'pdfjs-dist/build/pdf.worker.mjs?url'
import { saveAs } from 'file-saver'
import { PDFDocument, rgb } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'

// ===== Types =====
type RenderTaskType = { promise: Promise<unknown>; cancel: () => void }
type OverlayType = 'circleslash' | 'textbox' | 'checkbox' | 'calendar' | 'signature'
interface OverlayItem {
  uid: string
  id: string
  type: OverlayType
  xPct: number
  yPct: number
  wPct: number
  hPct: number
  page: number // 1-based
  value: string
}

// 화면(렌더) 기준 크기 — 저장 시에도 동일한 기준을 사용하도록 통일
const BASE_W = 720
const BASE_H = 1020

const isSquareType = (t: OverlayType) => t === 'checkbox' || t === 'circleslash'

export default function PDFViewerCanvas() {
  // ===== PDF state =====
  const [file, setFile] = useState<File | null>(null)
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null)
  const [numPages, setNumPages] = useState(0)
  const [currentPage, setCurrentPage] = useState(1)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const renderTaskRef = useRef<RenderTaskType | null>(null)

  // JSON meta
  const [meta, setMeta] = useState<{ creationDate: string; user: string; department: string }>(
    { creationDate: '', user: '', department: '' }
  )
  const [overlays, setOverlays] = useState<OverlayItem[]>([])

  // UI scale(보여주기용)
  const toolbarRef = useRef<HTMLDivElement | null>(null)
  const footerRef = useRef<HTMLDivElement | null>(null)
  const [pageScale, setPageScale] = useState(1)

  // 디버그 프레임/그리드
  const [debugFrame, setDebugFrame] = useState(false)

  // worker
  useEffect(() => { ;(pdfjsLib as any).GlobalWorkerOptions.workerSrc = workerSrc }, [])

  // load pdf
  useEffect(() => {
    if (!file) { setPdfDoc(null); setNumPages(0); setCurrentPage(1); return }
    const reader = new FileReader()
    reader.onload = async () => {
      const arrayBuffer = reader.result as ArrayBuffer
      const tryLoad = async (withCMap: boolean) => {
        const loadingTask = (pdfjsLib as any).getDocument(
          withCMap ? { data: arrayBuffer, cMapUrl: '/pdfjs/cmaps/', cMapPacked: true } : { data: arrayBuffer }
        )
        const doc: PDFDocumentProxy = await loadingTask.promise
        setPdfDoc(doc)
        setNumPages(doc.numPages)
        setCurrentPage(1)
      }
      try { await tryLoad(true) } catch { await tryLoad(false) }
    }
    reader.readAsArrayBuffer(file)
  }, [file])

  // render current page => 캔버스 실제 픽셀 = BASE_W x BASE_H 고정, pdf.js는 transform으로 맞춤
  useEffect(() => {
    if (!pdfDoc) return
    const render = async () => {
      if (renderTaskRef.current) { try { renderTaskRef.current.cancel() } catch {} renderTaskRef.current = null }
      const pageNum = Math.min(Math.max(currentPage, 1), pdfDoc.numPages)
      const page: PDFPageProxy = await pdfDoc.getPage(pageNum)
      const canvas = canvasRef.current; if (!canvas) return
      const ctx = canvas.getContext('2d'); if (!ctx) return

      const viewport = page.getViewport({ scale: 1 })
      canvas.style.width = `${BASE_W}px`
      canvas.style.height = `${BASE_H}px`
      canvas.width = BASE_W
      canvas.height = BASE_H
      const sx = BASE_W / viewport.width
      const sy = BASE_H / viewport.height
      const task = (page as any).render({ canvasContext: ctx as any, viewport, transform: [sx, 0, 0, sy, 0, 0] }) as any
      renderTaskRef.current = task as RenderTaskType
      try { await task.promise } catch {} finally { renderTaskRef.current = null }
    }
    void render()
    const onResize = () => void render()
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize); if (renderTaskRef.current) { try { renderTaskRef.current.cancel() } catch {} renderTaskRef.current = null } }
  }, [pdfDoc, currentPage])

  // ===== JSON load =====
  const jsonFileInputRef = useRef<HTMLInputElement | null>(null)
  const pdfFileInputRef = useRef<HTMLInputElement | null>(null)
  const triggerOpenPdf = () => pdfFileInputRef.current?.click()
  const triggerOpenJson = () => jsonFileInputRef.current?.click()

  const onPickJson: React.ChangeEventHandler<HTMLInputElement> = async (e) => {
    const jf = e.currentTarget.files?.[0]
    e.currentTarget.value = ''
    if (!jf) return
    try {
      const txt = await jf.text()
      const obj = JSON.parse(txt)
      if (!Array.isArray(obj?.pages)) { alert('올바른 JSON 포맷이 아닙니다.'); return }
      const creationDate = String(obj.creationDate || '')
      const user = String(obj.user || '')
      const department = String(obj.department || '')
      setMeta({ creationDate, user, department })

      const restored: OverlayItem[] = []
      obj.pages.forEach((pg: any) => {
        const W: number = Number(pg.width) || BASE_W
        const H: number = Number(pg.height) || BASE_H
        ;(pg.components || []).forEach((c: any) => {
          const xPct = (typeof c.xPct === 'number') ? c.xPct : (c.x / W)
          const yPct = (typeof c.yPct === 'number') ? c.yPct : (c.y / H)
          const wPct = (typeof c.wPct === 'number') ? c.wPct : (c.width / W)
          const hPct = (typeof c.hPct === 'number') ? c.hPct : (c.height / H)
          restored.push({
            uid: `${c.type}-${Date.now()}-${Math.random()}`,
            id: String(c.id ?? '') || `${c.type}`,
            type: (c.type as OverlayType) || 'textbox',
            xPct: Math.max(0, Math.min(1, xPct)),
            yPct: Math.max(0, Math.min(1, yPct)),
            wPct: Math.max(0.01, Math.min(1, wPct)),
            hPct: Math.max(0.01, Math.min(1, hPct)),
            page: Number(pg.page) || 1,
            value: typeof c.value === 'string' ? c.value : '',
          })
        })
      })
      setOverlays(restored)
      setCurrentPage(1)
    } catch (err) { console.error(err); alert('JSON 로드 중 오류가 발생했습니다.') }
  }

  // ===== value handlers =====
  const setCheckbox = (uid: string, checked: boolean) => {
    const v = checked ? 'y' : 'n'
    setOverlays(prev => prev.map(o => o.uid === uid ? { ...o, value: v } : o))
  }
  const cycleCircle = (uid: string) => {
    setOverlays(prev => prev.map(o => {
      if (o.uid !== uid) return o
      const order = ['', '◯', '⌀', 'N/A']
      const idx = order.indexOf(o.value)
      const next = order[(idx + 1 + order.length) % order.length]
      return { ...o, value: next }
    }))
  }
  const setText = (uid: string, text: string) => setOverlays(prev => prev.map(o => o.uid === uid ? { ...o, value: text } : o))
  const setDate = (uid: string, date: string) => setOverlays(prev => prev.map(o => o.uid === uid ? { ...o, value: date } : o))
  const setSignature = (uid: string) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/*'
    input.onchange = (e) => {
      const f = (e.currentTarget as HTMLInputElement).files?.[0]; if (!f) return
      const reader = new FileReader()
      reader.onload = () => {
        const dataUrl = String(reader.result || '')
        setOverlays(prev => prev.map(o => o.uid === uid ? { ...o, value: dataUrl } : o))
      }
      reader.readAsDataURL(f)
    }
    input.click()
  }

  // ===== JSON 저장 (BASE 고정) =====
  const buildFilledJson = () => {
    if (!pdfDoc) return null
    const now = new Date()
    const creationDate = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')} ${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}:${String(now.getSeconds()).padStart(2,'0')}`

    const out: any = {
      creationDate,
      user: meta.user,
      department: meta.department,
      pdfInfo: { totalPages: numPages, canvasWidth: BASE_W, canvasHeight: BASE_H }, // ★ BASE 고정
      pages: [] as any[],
    }

    for (let p = 1; p <= numPages; p++) {
      const items = overlays.filter(o => o.page === p)
      out.pages.push({
        page: p,
        width: BASE_W,   // ★ BASE 고정
        height: BASE_H,  // ★ BASE 고정
        isChange: items.length > 0 ? 'Y' : 'N',
        components: items.map(o => ({
          id: o.id,
          type: o.type,
          x: Math.round(o.xPct * BASE_W),
          y: Math.round(o.yPct * BASE_H),
          width: Math.round(o.wPct * BASE_W),
          height: Math.round(o.hPct * BASE_H),
          xPct: o.xPct, yPct: o.yPct, wPct: o.wPct, hPct: o.hPct, // ★ pct 함께 저장
          value: String(o.value || ''),
        })),
      })
    }
    return out
  }

  const saveJsonWithValues = () => {
    const data = buildFilledJson(); if (!data) return
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    saveAs(blob, `filled_${new Date().toISOString().slice(0, 10)}.json`)
  }

  // ===== (에디터와 동일) JSON 뼈대 생성 (BASE 고정 + pct 필수) =====
  const generateAllPagesJsonFormat = () => {
    if (!pdfDoc) return null
    const complete = {
      creationDate: meta.creationDate,
      user: meta.user,
      department: meta.department,
      pageTotal: numPages,
      pdfInfo: { totalPages: numPages, canvasWidth: BASE_W, canvasHeight: BASE_H },
      pages: [] as any[],
    }
    for (let p = 1; p <= numPages; p++) {
      const comps = overlays.filter(ov => ov.page === p).map(ov => ({
        type: ov.type,
        x: Math.round(ov.xPct * BASE_W),
        y: Math.round(ov.yPct * BASE_H),
        width: Math.round(ov.wPct * BASE_W),
        height: Math.round(ov.hPct * BASE_H),
        xPct: ov.xPct, yPct: ov.yPct, wPct: ov.wPct, hPct: ov.hPct,
        value: ov.value, id: ov.id,
      }))
      complete.pages.push({ page: p, width: BASE_W, height: BASE_H, isChange: comps.length>0?'Y':'N', components: comps })
    }
    return complete
  }

  // 텍스트 안전 변환(옵션)
  const convertToSafeText = (text: string): string => {
    if (!text) return ''
    const map: Record<string, string> = {
      '텍스트': 'Text', '버튼': 'Button', '체크 박스': 'Checkbox', '라디오 버튼': 'Radio', '서클슬래시': 'Circle Slash',
    }
    let safe = text
    Object.keys(map).forEach(k => { safe = safe.replace(new RegExp(k, 'g'), map[k]) })
    if (/[가-힣]/.test(safe)) return 'Text'
    return safe
  }

  // ===== PDF 서식화(저장) — pct→PDF 1:1 매핑 (px fallback 제거) =====
  const saveFormattedPDF = async () => {
    if (!pdfDoc || !file) { alert('PDF 파일이 로드되지 않았습니다.'); return }

    const defaultFileName = `formatted_${file.name.replace(/\.pdf$/i, '')}_${new Date().toISOString().split('T')[0]}`
    const fileName = prompt('서식화된 PDF 파일명을 입력하세요 (확장자 제외):', defaultFileName)
    if (!fileName) return

    try {
      const arrayBuffer = await file.arrayBuffer()
      const pdfDocLib = await PDFDocument.load(arrayBuffer)

      // 유니코드 폰트(있으면 사용)
      pdfDocLib.registerFontkit(fontkit)
      let unicodeFont: any | undefined
      try {
        const fontRes = await fetch('/fonts/NotoSansKR-Regular.ttf')
        if (!fontRes.ok) throw new Error('font 404')
        const fontBytes = new Uint8Array(await fontRes.arrayBuffer())
        unicodeFont = await pdfDocLib.embedFont(fontBytes, { subset: true })
      } catch (e) {
        console.warn('유니코드 폰트 임베드 실패. 폰트 의존 없는 도형으로 대체합니다.', e)
      }

      const data = generateAllPagesJsonFormat()
      if (!data) return

      data.pages.forEach((pageData: any) => {
        const page = pdfDocLib.getPage((pageData.page as number) - 1)
        const pageW = page.getWidth()
        const pageH = page.getHeight()

        if (debugFrame) {
          page.drawRectangle({ x:0, y:0, width:pageW, height:pageH, borderColor: rgb(1,0,0), borderWidth: 1 })
          for (let i=1;i<10;i++){
            const gx = (pageW*i)/10, gy = (pageH*i)/10
            page.drawLine({ start:{x:gx,y:0}, end:{x:gx,y:pageH}, thickness:0.5, color: rgb(0.9,0.9,0.9) })
            page.drawLine({ start:{x:0,y:gy}, end:{x:pageW,y:gy}, thickness:0.5, color: rgb(0.9,0.9,0.9) })
          }
        }

        pageData.components.forEach((c: any) => {
          // ★ pct만 신뢰하여 변환 (fallback 제거)
          const w = (c.wPct) * pageW
          const h = (c.hPct) * pageH
          const x = (c.xPct) * pageW
          const y = pageH - ((c.yPct) * pageH + h)

          switch (c.type) {
            case 'textbox':
            case 'text': {
              page.drawRectangle({ x, y, width:w, height:h, borderColor: rgb(1,0,0), borderWidth: 2 })
              const txt = convertToSafeText(c.text ?? c.content ?? String(c.value ?? 'Text'))
              const size = Math.min(14, h * 0.6)
              page.drawText(txt, {
                x: x + w * 0.1,
                y: y + (h - size) / 2,
                size,
                font: unicodeFont,
                color: rgb(0,0,0),
                maxWidth: Math.max(4, w * 0.8),
              })
              break
            }
            case 'checkbox': {
              const s = Math.min(w, h) * 0.8
              const ix = x + (w - s) / 2; const iy = y + (h - s) / 2
              page.drawRectangle({ x: ix, y: iy, width: s, height: s, borderColor: rgb(1,0,0), borderWidth: 2 })
              const checked = (c.checked ?? (String(c.value||'').toLowerCase()==='y'))
              if (checked) {
                const t = Math.max(1, s * 0.12)
                const x1 = ix + s * 0.18, y1 = iy + s * 0.50
                const x2 = ix + s * 0.42, y2 = iy + s * 0.24
                const x3 = ix + s * 0.82, y3 = iy + s * 0.78
                page.drawLine({ start:{x:x1,y:y1}, end:{x:x2,y:y2}, thickness:t, color: rgb(0,0,0) })
                page.drawLine({ start:{x:x2,y:y2}, end:{x:x3,y:y3}, thickness:t, color: rgb(0,0,0) })
              }
              break
            }
            case 'circleslash': {
              const s = Math.min(w, h) * 0.8
              const cx = x + w/2; const cy = y + h/2; const r = s/2
              page.drawCircle({ x: cx, y: cy, size: r, borderColor: rgb(1,0,0), borderWidth: Math.max(2, s * 0.08) })
              const pad = r * 0.6
              page.drawLine({ start:{x: cx-pad, y: cy+pad}, end:{x: cx+pad, y: cy-pad}, thickness: Math.max(2, s*0.12), color: rgb(1,0,0) })
              break
            }
            case 'calendar': {
              page.drawRectangle({ x, y, width:w, height:h, borderColor: rgb(0.6,0.6,0.6), borderWidth: 0.5 })
              const txt = String(c.value || '')
              if (txt) {
                const size = Math.min(12, h * 0.6)
                page.drawText(txt, { x: x+2, y: y + (h - size) / 2, size, font: unicodeFont, color: rgb(0,0,0), maxWidth: Math.max(4, w-4) })
              }
              break
            }
            case 'signature': {
              page.drawRectangle({ x, y, width:w, height:h, borderColor: rgb(0.6,0.6,0.6), borderWidth: 0.5 })
              const txt = String(c.value || '')
              if (!txt) {
                const size = Math.min(12, h * 0.5)
                page.drawText('서명 없음', { x: x+2, y: y + (h - size)/2, size, font: unicodeFont, color: rgb(0.2,0.2,0.2) })
              }
              break
            }
          }
        })
      })

      const bytes = await pdfDocLib.save()
      saveAs(new Blob([bytes], { type: 'application/pdf' }), `${fileName}.pdf`)

      const json = generateAllPagesJsonFormat()
      if (json) saveAs(new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' }), `${fileName}_overlays.json`)

      alert(`서식화된 PDF와 JSON이 저장되었습니다:\n- ${fileName}.pdf\n- ${fileName}_overlays.json`)
    } catch (error) {
      console.error('PDF 서식화 중 오류:', error)
      alert('PDF 서식화 중 오류가 발생했습니다.')
    }
  }

  // ===== toolbar styles =====
  const tb = {
    root: { display: 'flex', alignItems: 'center', gap: 8, padding: 8, borderBottom: '1px solid #e0e0e0', background: '#fafafa' },
    group: { display: 'flex', alignItems: 'center', gap: 6 } as React.CSSProperties,
    sep: { width: 1, height: 24, background: '#e0e0e0' },
    btn: { padding: '6px 10px', border: '1px solid #ddd', background: '#fff', borderRadius: 6, cursor: 'pointer', fontSize: 13 } as React.CSSProperties,
    primary: { background: '#2563eb', color: '#fff', border: '1px solid #1d4ed8' },
    label: { fontSize: 12, color: '#666', marginRight: 4 },
    filler: { marginLeft: 'auto', fontSize: 12, color: '#666' },
  } as const

  const pdfInputAccept = 'application/pdf,.pdf'
  const jsonInputAccept = '.json,application/json'

  const getOverlayBox = (ov: OverlayItem) => {
    const w = ov.wPct * BASE_W; const h = ov.hPct * BASE_H
    if (isSquareType(ov.type)) { const s = Math.min(w, h); return { width: s, height: s } }
    return { width: w, height: h }
  }

  const renderOverlay = (ov: OverlayItem) => {
    switch (ov.type) {
      case 'textbox':
        return (
          <input type="text" value={ov.value} onChange={(e) => setText(ov.uid, (e.currentTarget as HTMLInputElement).value)}
                 style={{ width: '96%', height: '80%', border: '1px solid #aaa', borderRadius: 4, padding: '0 6px' }} />
        )
      case 'checkbox': {
        const checked = (ov.value || '').toLowerCase() === 'y'
        return (
          <input type="checkbox" checked={checked} onChange={(e) => setCheckbox(ov.uid, (e.currentTarget as HTMLInputElement).checked)}
                 style={{ width: '80%', height: '80%', cursor: 'pointer' }} />
        )
      }
      case 'circleslash':
        return (
          <button onClick={() => cycleCircle(ov.uid)} title="클릭할 때마다 '', ◯, ⌀, N/A 순환" style={{ padding: '2px 6px' }}>
            {ov.value || '공란'}
          </button>
        )
      case 'calendar':
        return (
          <input type="date" value={ov.value} onChange={(e) => setDate(ov.uid, (e.currentTarget as HTMLInputElement).value)}
                 style={{ width: '96%', height: '80%' }} />
        )
      case 'signature':
        return (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {ov.value?.startsWith('data:image/') ? (
              <img src={ov.value} alt="서명 이미지" aria-hidden="true" style={{ maxWidth: '70%', maxHeight: '70%' }} />
            ) : (
              <span style={{ fontSize: 12, color: '#666' }}>서명 없음</span>
            )}
            <button onClick={() => setSignature(ov.uid)} style={{ fontSize: 12 }}>업로드</button>
          </div>
        )
      default:
        return <div />
    }
  }

  // ===== scale to fit viewport (visual only) =====
  useEffect(() => {
    const calc = () => {
      const tbH = toolbarRef.current?.offsetHeight ?? 0
      const ftH = footerRef.current?.offsetHeight ?? 0
      const verticalPadding = 16 * 2
      const availableH = window.innerHeight - tbH - ftH - verticalPadding - 2
      const availableW = window.innerWidth - 16 * 2
      const sH = availableH / BASE_H
      const sW = availableW / BASE_W
      const s = Math.min(sH, sW, 1)
      setPageScale(Math.max(0.1, s))
    }
    calc()
    window.addEventListener('resize', calc)
    return () => window.removeEventListener('resize', calc)
  }, [])

  return (
    <div style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column' }}>
      {/* ===== Toolbar ===== */}
      <div ref={toolbarRef} style={tb.root as React.CSSProperties}>
        {/* 파일 그룹 */}
        <div style={tb.group as React.CSSProperties}>
          <span style={tb.label}>파일</span>
          <button style={tb.btn} onClick={triggerOpenPdf}>PDF 열기</button>
          <input ref={pdfFileInputRef} type="file" accept={pdfInputAccept} style={{ display: 'none' }}
                 onChange={(e) => { const f = e.currentTarget.files?.[0] ?? null; (e.currentTarget as HTMLInputElement).value=''; setFile(f); setOverlays([]) }} />
        </div>
        <div style={tb.sep} />

        {/* 서식 그룹 */}
        <div style={tb.group as React.CSSProperties}>
          <span style={tb.label}>서식</span>
          <button style={tb.btn} onClick={triggerOpenJson} disabled={!pdfDoc}>서식 가져오기(JSON)</button>
          <input ref={jsonFileInputRef} type="file" accept={jsonInputAccept} style={{ display: 'none' }} onChange={onPickJson} />
        </div>
        <div style={tb.sep} />

        {/* 저장 그룹 */}
        <div style={tb.group as React.CSSProperties}>
          <span style={tb.label}>저장</span>
          <button style={{ ...tb.btn, ...tb.primary }} onClick={saveJsonWithValues} disabled={!pdfDoc || overlays.length === 0}>값 포함 JSON</button>
          <button style={tb.btn} onClick={saveFormattedPDF} disabled={!file || overlays.length === 0}>PDF 저장</button>
        </div>

        {/* 디버그 토글 */}
        <div style={tb.sep} />
        <button style={tb.btn} onClick={() => setDebugFrame(v => !v)} disabled={!pdfDoc}>
          {debugFrame ? '디버그: ON' : '디버그: OFF'}
        </button>

        <div style={tb.filler}>기준 좌표: {BASE_W}×{BASE_H} · 체크박스 y/n · 서클앤슬래시: '', ◯, ⌀, N/A</div>
      </div>

      {/* ===== Main (no internal scroll) ===== */}
      <div style={{ flex: 1, display: 'flex', justifyContent: 'center', alignItems: 'flex-start', background: '#f5f5f5', padding: 16, overflow: 'hidden' }}>
        {pdfDoc && (
          <div style={{ width: BASE_W * pageScale, height: BASE_H * pageScale, display: 'flex', justifyContent: 'center', alignItems: 'flex-start' }}>
            <div style={{ position: 'relative', width: BASE_W, height: BASE_H, background: '#fff', boxShadow: '0 4px 12px rgba(0,0,0,0.1)', borderRadius: 8, border: '1px solid #e0e0e0', transform: `scale(${pageScale})`, transformOrigin: 'top left' }}>
              <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block', borderRadius: 8 }} />
              <div style={{ position: 'absolute', inset: 0 }}>
                {overlays.filter(o => o.page === currentPage).map(ov => {
                  const size = getOverlayBox(ov)
                  return (
                    <div key={ov.uid}
                         style={{ position: 'absolute', left: ov.xPct * BASE_W, top: ov.yPct * BASE_H, width: size.width, height: size.height, display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px dashed #888', background: 'rgba(255,255,255,0.3)' }}>
                      {renderOverlay(ov)}
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ===== Footer / Pager ===== */}
      {pdfDoc && (
        <div ref={footerRef} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 8, borderTop: '1px solid #e0e0e0', background: '#fafafa' }}>
          <button onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage <= 1}>이전 페이지</button>
          <span style={{ minWidth: 60, textAlign: 'center' }}>{currentPage} / {numPages}</span>
          <button onClick={() => setCurrentPage(p => Math.min(numPages, p + 1))} disabled={currentPage >= numPages}>다음 페이지</button>
          <input type="range" min={1} max={numPages} value={currentPage} onChange={(e) => setCurrentPage(Number((e.currentTarget as HTMLInputElement).value))} style={{ flexGrow: 1 }} />
        </div>
      )}
    </div>
  )
}
