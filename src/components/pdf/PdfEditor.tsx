import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import * as pdfjsLib from 'pdfjs-dist'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/pdf'
import { Rnd } from 'react-rnd'
import workerSrc from 'pdfjs-dist/build/pdf.worker.mjs?url'
import { saveAs } from 'file-saver'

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
  value?: string
}

const FIXED_W = 720
const FIXED_H = 1020
const isSquareType = (t: OverlayType) => t === 'checkbox' || t === 'circleslash'

// 페이지를 720x1020 박스 안에 균일 스케일로 맞춤
function getPageFit(viewportW: number, viewportH: number, BW = FIXED_W, BH = FIXED_H) {
  const s = Math.min(BW / viewportW, BH / viewportH)
  const drawW = viewportW * s
  const drawH = viewportH * s
  const offsetX = (BW - drawW) / 2
  const offsetY = (BH - drawH) / 2
  return { s, drawW, drawH, offsetX, offsetY }
}

// 가로/세로에 맞는 페이지 박스 크기 헬퍼
const BOX_FOR = (isLandscape: boolean) => (isLandscape ? { w: FIXED_H, h: FIXED_W } : { w: FIXED_W, h: FIXED_H })

export default function PdfEditorCanvas() {
  // PDF state
  const [file, setFile] = useState<File | null>(null)
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null)
  const [numPages, setNumPages] = useState(0)
  const [currentPage, setCurrentPage] = useState(1)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const renderTaskRef = useRef<RenderTaskType | null>(null)

  // Aspect-Fit 결과 — state로 관리(렌더 갱신 보장)
  const [fit, setFit] = useState({ drawW: FIXED_W, drawH: FIXED_H, offsetX: 0, offsetY: 0 })

  //  현재 페이지의 카드를 동적으로 가로/세로 전환하기 위한 박스 크기 상태
  const [pageBox, setPageBox] = useState({ w: FIXED_W, h: FIXED_H })
  const [pageBoxByPage, setPageBoxByPage] = useState<Record<number, { w: number; h: number }>>({})

  // overlays / meta / id seq
  const [overlays, setOverlays] = useState<OverlayItem[]>([])
  const [docKey, setDocKey] = useState('2345A')
  const seqRef = useRef({ circleslash: 1000, textbox: 2000, checkbox: 3000, calendar: 4000, signature: 5000 })
  const [meta, setMeta] = useState({ creationDate: '', user: 'admin', department: '경영팀' })

  // selection / marquee
  const innerRef = useRef<HTMLDivElement | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [isMarquee, setIsMarquee] = useState(false)
  const [marquee, setMarquee] = useState({ x: 0, y: 0, w: 0, h: 0 })
  const marqueeStartRef = useRef<{ x: number; y: number } | null>(null)

  // group drag
  const groupDragRef = useRef<{ active: boolean; anchorUid: string | null; startPxByUid: Record<string,{x:number;y:number}>; startAnchorPx: {x:number;y:number}|null }>({ active:false, anchorUid:null, startPxByUid:{}, startAnchorPx:null })
  const clipboardRef = useRef<OverlayItem[] | null>(null)

  // ====== 전역 스크롤 제거 & 초기 스케일 계산을 위한 참조 ======
  const headerRef = useRef<HTMLDivElement | null>(null)
  const footerRef = useRef<HTMLDivElement | null>(null)
  const [pageScale, setPageScale] = useState(1)

  useLayoutEffect(() => {
    const html = document.documentElement
    const body = document.body
    const prevHtmlH = html.style.height
    const prevBodyH = body.style.height
    const prevBodyM = body.style.margin
    const prevBodyOv = body.style.overflow
    html.style.height = '100%'
    body.style.height = '100%'
    body.style.margin = '0'
    body.style.overflow = 'hidden' // 창 전체 스크롤 제거
    return () => { html.style.height = prevHtmlH; body.style.height = prevBodyH; body.style.margin = prevBodyM; body.style.overflow = prevBodyOv }
  }, [])

  // worker
  useEffect(() => {(pdfjsLib as any).GlobalWorkerOptions.workerSrc = workerSrc }, [])

  // load PDF
  useEffect(() => {
    if (!file) { setPdfDoc(null); setNumPages(0); setCurrentPage(1); return }
    const reader = new FileReader()
    reader.onload = async () => {
      const arrayBuffer = reader.result as ArrayBuffer
      const tryLoad = async (withCMap: boolean) => {
        const loadingTask = (pdfjsLib as any).getDocument(withCMap ? { data: arrayBuffer, cMapUrl: '/pdfjs/cmaps/', cMapPacked: true } : { data: arrayBuffer })
        const doc: PDFDocumentProxy = await loadingTask.promise
        setPdfDoc(doc)
        setNumPages(doc.numPages)
        setCurrentPage(1)
        setMeta(genMeta())
      }
      try { await tryLoad(true) } catch { await tryLoad(false) }
    }
    reader.readAsArrayBuffer(file)
  }, [file])

  // ▼▼ PDF 로드 후, 모든 페이지의 방향을 미리 스캔해서 pageBoxByPage 채워두기 (아직 안 연 페이지도 정확 저장)
  useEffect(() => {
    if (!pdfDoc || numPages <= 0) return

    let cancelled = false
    ;(async () => {
      const map: Record<number, { w: number; h: number }> = {}
      for (let p = 1; p <= numPages; p++) {
        try {
          const page = await pdfDoc.getPage(p)
          const vp = page.getViewport({ scale: 1 })
          const isLandscape = vp.width > vp.height
          map[p] = BOX_FOR(isLandscape)
        } catch {
          map[p] = { w: FIXED_W, h: FIXED_H } // 실패 시 세로 기본값
        }
      }
      if (!cancelled) {
        setPageBoxByPage(map)
        const cur = map[currentPage]
        if (cur) setPageBox(cur)
      }
    })()

    return () => { cancelled = true }
  }, [pdfDoc, numPages])

  // render current page (Aspect-Fit + DPR) — 페이지 방향에 따라 가로/세로 자동 전환
  useEffect(() => {
    if (!pdfDoc) return
    const render = async () => {
      if (renderTaskRef.current) { try { renderTaskRef.current.cancel() } catch {} renderTaskRef.current = null }
      const pageNum = Math.min(Math.max(currentPage, 1), pdfDoc.numPages)
      const page: PDFPageProxy = await pdfDoc.getPage(pageNum)
      const canvas = canvasRef.current; if (!canvas) return
      const ctx = canvas.getContext('2d'); if (!ctx) return

      const viewport = page.getViewport({ scale: 1 })

      //  페이지 방향 감지
      const isLandscape = viewport.width > viewport.height
      //  가로면 1020x720, 세로면 720x1020
      const BW = isLandscape ? FIXED_H : FIXED_W
      const BH = isLandscape ? FIXED_W : FIXED_H
      setPageBox({ w: BW, h: BH })
      setPageBoxByPage(prev => ({ ...prev, [pageNum]: { w: BW, h: BH } }))

      //  해당 박스 기준으로 맞춤
      const { s, drawW, drawH, offsetX, offsetY } = getPageFit(viewport.width, viewport.height, BW, BH)
      setFit({ drawW, drawH, offsetX, offsetY })

      const dpr = window.devicePixelRatio || 1
      canvas.style.width = `${BW}px`
      canvas.style.height = `${BH}px`
      canvas.width  = Math.floor(BW * dpr)
      canvas.height = Math.floor(BH * dpr)

      const task = (page as any).render({
        canvasContext: ctx as any,
        viewport,
        transform: [s*dpr, 0, 0, s*dpr, offsetX*dpr, offsetY*dpr]
      }) as any
      renderTaskRef.current = task as RenderTaskType
      try { await task.promise } catch {} finally { renderTaskRef.current = null }
    }
    void render()
    const onResize = () => void render()
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize); if (renderTaskRef.current) { try { renderTaskRef.current.cancel() } catch {} renderTaskRef.current = null } }
  }, [pdfDoc, currentPage])

  // ====== 스케일 재계산 유틸 ======
  const recalcScale = () => {
    const tbH = headerRef.current?.offsetHeight ?? 0
    const ftH = footerRef.current?.offsetHeight ?? 0
    const verticalPadding = 16 * 2 // main padding
    const availableH = window.innerHeight - tbH - ftH - verticalPadding - 2
    const availableW = window.innerWidth - 16 * 2
    const sH = availableH / pageBox.h //  현재 페이지 박스 기준
    const sW = availableW / pageBox.w //  현재 페이지 박스 기준
    setPageScale(Math.max(0.1, Math.min(sH, sW))) // 상한 필요 시 추가 가능
  }

  // 1) 레이아웃 직후 1회 + 다음 프레임 보정(초기 90→100 효과)
  useLayoutEffect(() => {
    recalcScale(); requestAnimationFrame(() => recalcScale())
  }, [])

  // 2) 리사이즈/헤더·푸터 높이 변화/PDF 변경/박스 변경마다 재계산
  useEffect(() => {
    const onResize = () => recalcScale()
    window.addEventListener('resize', onResize)
    const ro = new ResizeObserver(() => recalcScale())
    if (headerRef.current) ro.observe(headerRef.current)
    if (footerRef.current) ro.observe(footerRef.current)
    recalcScale(); requestAnimationFrame(() => recalcScale())
    return () => { window.removeEventListener('resize', onResize); ro.disconnect() }
  }, [pdfDoc, currentPage, pageBox])

  // utils
  const genMeta = () => {
    const now = new Date(); const z=(n:number)=>String(n).padStart(2,'0')
    return { creationDate: `${now.getFullYear()}-${z(now.getMonth()+1)}-${z(now.getDate())} ${z(now.getHours())}:${z(now.getMinutes())}:${z(now.getSeconds())}`, user: meta.user, department: meta.department }
  }
  const nextId = (type: OverlayType, page: number) => {
    const cur = ++(seqRef.current as any)[type]
    const p = String(page).padStart(3,'0'); const c = String(cur).padStart(4,'0')
    return `${docKey}${p}${c}`.slice(0,12)
  }

  // pct↔px (inner layer 기준)
  const toPx = (ov: OverlayItem) => {
    const w = ov.wPct * fit.drawW, h = ov.hPct * fit.drawH
    const x = ov.xPct * fit.drawW, y = ov.yPct * fit.drawH
    if (isSquareType(ov.type)) { const s = Math.min(w,h); return { x, y, w: s, h: s } }
    return { x, y, w, h }
  }
  const clamp01 = (v:number)=> Math.max(0, Math.min(1, v))
  const applyRect = (uid:string, left:number, top:number, width:number, height:number) => {
    const wPct = clamp01(width / fit.drawW)
    const hPct = clamp01(height / fit.drawH)
    const xPct = clamp01(left / fit.drawW)
    const yPct = clamp01(top  / fit.drawH)
    setOverlays(prev => prev.map(o => o.uid===uid ? {
      ...o,
      xPct: Math.max(0, Math.min(1 - wPct, xPct)),
      yPct: Math.max(0, Math.min(1 - hPct, yPct)),
      wPct: isSquareType(o.type) ? Math.min(wPct, hPct) : wPct,
      hPct: isSquareType(o.type) ? Math.min(wPct, hPct) : hPct,
    } : o))
  }

  // ★ 위치만 갱신(정렬/분배용) — 크기 보존
  const applyPos = (uid: string, left: number, top: number) => {
    setOverlays(prev => prev.map(o => {
      if (o.uid !== uid) return o
      const sW = isSquareType(o.type) ? Math.min(o.wPct, o.hPct) : o.wPct
      const sH = isSquareType(o.type) ? Math.min(o.wPct, o.hPct) : o.hPct
      const w = sW * fit.drawW
      const h = sH * fit.drawH
      const clampedX = Math.max(0, Math.min(fit.drawW - w, left))
      const clampedY = Math.max(0, Math.min(fit.drawH - h, top))
      return { ...o, xPct: clampedX / fit.drawW, yPct: clampedY / fit.drawH }
    }))
  }

  // add overlay
  const addOverlay = (type: OverlayType) => {
    if (!pdfDoc) return
    const def: Record<OverlayType,{wPct:number;hPct:number;value:string}> = {
      circleslash:{wPct:0.06,hPct:0.06,value:''}, textbox:{wPct:0.32,hPct:0.12,value:''},
      checkbox:{wPct:0.06,hPct:0.06,value:'n'}, calendar:{wPct:0.26,hPct:0.09,value:''}, signature:{wPct:0.18,hPct:0.10,value:''},
    }
    let { wPct, hPct, value } = def[type]
    if (isSquareType(type)) { const s = Math.min(wPct, hPct); wPct=s; hPct=s }
    const id = nextId(type, currentPage)
    setOverlays(prev => ([...prev, { uid:`${type}-${Date.now()}-${Math.random()}`, id, type, xPct:0.25, yPct:0.25, wPct, hPct, page: currentPage, value }]))
  }

  // clear
  const clearPage = () => setOverlays(prev => prev.filter(o => o.page !== currentPage))
  const clearAll  = () => setOverlays([])

  // JSON build/save (pct 신뢰)
  const buildJson = () => {
    if (!pdfDoc) return null
    const out: any = {
      creationDate: meta.creationDate,
      user: meta.user,
      department: meta.department,
      pdfInfo: { totalPages: numPages, canvasWidth: FIXED_W, canvasHeight: FIXED_H }, // 기존 키 유지(호환)
      pages: [] as any[]
    }
    for (let p = 1; p <= numPages; p++) {
      const items = overlays.filter(o => o.page === p)
      const PB = pageBoxByPage[p] || { w: FIXED_W, h: FIXED_H } // 페이지별 해상도(가로/세로 반영)
      out.pages.push({
        page: p,
        width: PB.w,
        height: PB.h,
        isChange: items.length > 0 ? 'Y' : 'N',
        components: items.map(o => ({
          id: o.id,
          type: o.type,
          x: Math.round(o.xPct * PB.w),
          y: Math.round(o.yPct * PB.h),
          width: Math.round(o.wPct * PB.w),
          height: Math.round(o.hPct * PB.h),
          xPct: o.xPct, yPct: o.yPct, wPct: o.wPct, hPct: o.hPct,
          value: o.value ?? ''
        }))
      })
    }
    return out
  }
  const downloadJson = () => { const data = buildJson(); if (!data) return; saveAs(new Blob([JSON.stringify(data, null, 2)], {type:'application/json'}), `template_${new Date().toISOString().slice(0,10)}.json`) }

  // "다른이름" 저장 복구
  const downloadJsonAs = () => {
    const data = buildJson(); if (!data) return
    const today = new Date().toISOString().slice(0,10)
    const defaultBase = `template_${docKey}_${today}`
    const input = prompt('저장할 파일명을 입력하세요 (확장자 없이 또는 .json 포함):', defaultBase)
    if (input === null) return
    const safeBase = input.trim().replace(/[\/\\?%*:|"<>]/g, '_')
    const fileName = safeBase.toLowerCase().endsWith('.json') ? safeBase : `${safeBase}.json`
    saveAs(new Blob([JSON.stringify(data, null, 2)], {type:'application/json'}), fileName)
  }

  // restore from JSON (px/pct 허용 → pct 정규화)
  const restoreFromJson = () => {
    const input = document.createElement('input'); input.type='file'; input.accept='.json,application/json'
    input.onchange = async (e) => {
      const jf = (e.target as HTMLInputElement).files?.[0]; if (!jf) return
      try {
        const txt = await jf.text(); const obj = JSON.parse(txt)
        if (!Array.isArray(obj?.pages)) { alert('올바른 JSON 포맷이 아닙니다.'); return }
        const restored: OverlayItem[] = []
        const pbp: Record<number, { w:number; h:number }> = {} // 페이지별 박스 복구
        obj.pages.forEach((pg:any) => {
          const W:number = pg.width || FIXED_W; const H:number = pg.height || FIXED_H
          if (typeof pg.page === 'number' && pg.page >= 1) pbp[pg.page] = { w: W, h: H }
          ;(pg.components||[]).forEach((c:any) => {
            const xPct = (typeof c.xPct==='number') ? c.xPct : (c.x / W)
            const yPct = (typeof c.yPct==='number') ? c.yPct : (c.y / H)
            const wPct = (typeof c.wPct==='number') ? c.wPct : (c.width / W)
            const hPct = (typeof c.hPct==='number') ? c.hPct : (c.height / H)
            restored.push({ uid:`${c.type}-${Date.now()}-${Math.random()}`, id:String(c.id), type:c.type as OverlayType,
              xPct: Math.max(0, Math.min(1, xPct)), yPct: Math.max(0, Math.min(1, yPct)),
              wPct: Math.max(0.01, Math.min(1, wPct)), hPct: Math.max(0.01, Math.min(1, hPct)),
              page: Number(pg.page)||1, value: typeof c.value==='string'? c.value : '' })
          })
        })
        setOverlays(restored); setCurrentPage(1); setSelected([])
        setPageBoxByPage(pbp) // 페이지별 해상도도 상태로 복구
        if (pbp[1]) setPageBox(pbp[1]) // 첫 페이지 프레임 맞춤
      } catch (err) { console.error(err); alert('JSON 로드 중 오류가 발생했습니다.') }
    }
    input.click()
  }

  // marquee (inner layer 기준)
  const onInnerMouseDown: React.MouseEventHandler<HTMLDivElement> = (e) => {
    if (!innerRef.current) return
    const r = innerRef.current.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top
    marqueeStartRef.current = { x, y }; setMarquee({ x, y, w:0, h:0 }); setIsMarquee(true)
    if (!(e.shiftKey || e.ctrlKey || e.metaKey)) setSelected([])
  }
  const onInnerMouseMove: React.MouseEventHandler<HTMLDivElement> = (e) => {
    if (!isMarquee || !marqueeStartRef.current || !innerRef.current) return
    const r = innerRef.current.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top
    const x0 = Math.min(marqueeStartRef.current.x, x), y0 = Math.min(marqueeStartRef.current.y, y)
    const w = Math.abs(x - marqueeStartRef.current.x), h = Math.abs(y - marqueeStartRef.current.y)
    setMarquee({ x:x0, y:y0, w, h })
  }
  const rectsIntersect = (a:{x:number;y:number;w:number;h:number}, b:{x:number;y:number;w:number;h:number}) => (a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y)
  const onInnerMouseUp: React.MouseEventHandler<HTMLDivElement> = () => {
    if (!isMarquee) return; setIsMarquee(false); marqueeStartRef.current = null
    if (marquee.w < 3 && marquee.h < 3) return
    const newly = overlays.filter(o=>o.page===currentPage).filter(o => { const r=toPx(o); return rectsIntersect({x:r.x,y:r.y,w:r.w,h:r.h}, marquee) }).map(o=>o.uid)
    setSelected(prev => Array.from(new Set([...prev, ...newly])))
  }

  // Rnd select/drag/resize
  const onOverlayMouseDown = (e: MouseEvent, uid: string) => {
    e.stopPropagation(); setIsMarquee(false); marqueeStartRef.current = null; setMarquee({x:0,y:0,w:0,h:0})
    const multi = (e as MouseEvent).shiftKey || (e as MouseEvent).ctrlKey || (e as MouseEvent).metaKey
    setSelected(prev => { const has = prev.includes(uid); return multi ? (has ? prev.filter(id=>id!==uid) : [...prev, uid]) : (has ? prev : [uid]) })
  }
  const onOverlayDragStart = (uid:string, _e:any, d:any) => {
    const sel = selected.includes(uid) ? selected : [uid]
    const startPxByUid: Record<string,{x:number;y:number}> = {}
    overlays.filter(o=>o.page===currentPage && sel.includes(o.uid)).forEach(o=>{ const {x,y}=toPx(o); startPxByUid[o.uid] = {x,y} })
    groupDragRef.current = { active:true, anchorUid:uid, startPxByUid, startAnchorPx: { x:d.x, y:d.y } }
  }
  const onOverlayDrag = (uid:string, _e:any, d:any) => {
    const st = groupDragRef.current; if (!st.active || !st.startAnchorPx) return
    const dx = d.x - st.startAnchorPx.x, dy = d.y - st.startAnchorPx.y
    const sel = selected.includes(uid) ? selected : [uid]
    setOverlays(prev => prev.map(o => {
      if (o.page !== currentPage || !sel.includes(o.uid)) return o
      const start = st.startPxByUid[o.uid] || toPx(o)
      const nx = start.x + dx, ny = start.y + dy
      const w = (isSquareType(o.type) ? Math.min(o.wPct, o.hPct) : o.wPct) * fit.drawW
      const h = (isSquareType(o.type) ? Math.min(o.wPct, o.hPct) : o.hPct) * fit.drawH
      const clampedX = Math.max(0, Math.min(fit.drawW - w, nx))
      const clampedY = Math.max(0, Math.min(fit.drawH - h, ny))
      return { ...o, xPct: clampedX/fit.drawW, yPct: clampedY/fit.drawH }
    }))
  }
  const onOverlayDragStop = () => { groupDragRef.current = { active:false, anchorUid:null, startPxByUid:{}, startAnchorPx:null } }

  // clipboard & shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      const inPage = overlays.filter(o => o.page === currentPage)
      if (mod && e.key.toLowerCase()==='c') { clipboardRef.current = inPage.filter(o=>selected.includes(o.uid)).map(o=>({...o})); e.preventDefault() }
      if (mod && e.key.toLowerCase()==='v') {
        const src = clipboardRef.current || []; if (src.length===0) return
        const offsetPx = 12
        setOverlays(prev => {
          const created: OverlayItem[] = []
          src.forEach(s => {
            const r = toPx(s)
            const nx = Math.min(Math.max(0, r.x + offsetPx), fit.drawW - r.w)
            const ny = Math.min(Math.max(0, r.y + offsetPx), fit.drawH - r.h)
            created.push({ ...s, uid:`${s.type}-${Date.now()}-${Math.random()}`, id: nextId(s.type, currentPage), page: currentPage, xPct: nx/fit.drawW, yPct: ny/fit.drawH })
          })
          setSelected(created.map(c=>c.uid))
          return [...prev, ...created]
        })
        e.preventDefault()
      }
      if (mod && e.key.toLowerCase()==='d') {
        const src = inPage.filter(o=>selected.includes(o.uid)); if (src.length===0) return
        const offsetPx = 12
        setOverlays(prev => {
          const created: OverlayItem[] = []
          src.forEach(s => {
            const r = toPx(s)
            const nx = Math.min(Math.max(0, r.x + offsetPx), fit.drawW - r.w)
            const ny = Math.min(Math.max(0, r.y + offsetPx), fit.drawH - r.h)
            created.push({ ...s, uid:`${s.type}-${Date.now()}-${Math.random()}`, id: nextId(s.type, currentPage), page: currentPage, xPct: nx/fit.drawW, yPct: ny/fit.drawH })
          })
          setSelected(created.map(c=>c.uid))
          return [...prev, ...created]
        })
        e.preventDefault()
      }
      if (mod && e.key.toLowerCase()==='a') { setSelected(inPage.map(o=>o.uid)); e.preventDefault() }
      if (e.key==='Delete' || e.key==='Backspace') { if (selected.length===0) return; setOverlays(prev=>prev.filter(o=>!selected.includes(o.uid))); setSelected([]); e.preventDefault() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selected, overlays, currentPage, fit])

  // alignment/distribute (inner px → 위치만 갱신)
  const selectedInPage = () => overlays.filter(o => o.page === currentPage && selected.includes(o.uid))
  const alignLeft = () => { const items = selectedInPage(); if (items.length<2) return; const minL = Math.min(...items.map(o=>toPx(o).x)); items.forEach(o=>{ const r=toPx(o); applyPos(o.uid, minL, r.y) }) }
  const alignRight = () => { const items = selectedInPage(); if (items.length<2) return; const maxR = Math.max(...items.map(o=>{const r=toPx(o); return r.x+r.w})); items.forEach(o=>{ const r=toPx(o); applyPos(o.uid, maxR - r.w, r.y) }) }
  const alignHCenter = () => { const items = selectedInPage(); if (items.length<2) return; const minL=Math.min(...items.map(o=>toPx(o).x)); const maxR=Math.max(...items.map(o=>{const r=toPx(o); return r.x+r.w})); const center=(minL+maxR)/2; items.forEach(o=>{ const r=toPx(o); applyPos(o.uid, center - r.w/2, r.y) }) }
  const alignTop = () => { const items=selectedInPage(); if (items.length<2) return; const minT = Math.min(...items.map(o=>toPx(o).y)); items.forEach(o=>{ const r=toPx(o); applyPos(o.uid, r.x, minT) }) }
  const alignBottom = () => { const items=selectedInPage(); if (items.length<2) return; const maxB = Math.max(...items.map(o=>{const r=toPx(o); return r.y+r.h})); items.forEach(o=>{ const r=toPx(o); applyPos(o.uid, r.x, maxB - r.h) }) }
  const alignVCenter = () => { const items=selectedInPage(); if (items.length<2) return; const minT=Math.min(...items.map(o=>toPx(o).y)); const maxB=Math.max(...items.map(o=>{const r=toPx(o); return r.y+r.h})); const center=(minT+maxB)/2; items.forEach(o=>{ const r=toPx(o); applyPos(o.uid, r.x, center - r.h/2) }) }
  const distributeHorizontally = () => { const items=selectedInPage(); if (items.length<3) return; const sorted=[...items].sort((a,b)=>(toPx(a).x+toPx(a).w/2)-(toPx(b).x+toPx(b).w/2)); const centers=sorted.map(o=>toPx(o).x+toPx(o).w/2); const minC=centers[0], maxC=centers[centers.length-1]; const step=(maxC-minC)/(centers.length-1); sorted.forEach((o,i)=>{ if(i===0||i===sorted.length-1) return; const r=toPx(o); const cx=minC+step*i; applyPos(o.uid, cx - r.w/2, r.y) }) }
  const distributeVertically = () => { const items=selectedInPage(); if (items.length<3) return; const sorted=[...items].sort((a,b)=>(toPx(a).y+toPx(a).h/2)-(toPx(b).y+toPx(b).h/2)); const centers=sorted.map(o=>toPx(o).y+toPx(o).h/2); const minC=centers[0], maxC=centers[centers.length-1]; const step=(maxC-minC)/(centers.length-1); sorted.forEach((o,i)=>{ if(i===0||i===sorted.length-1) return; const r=toPx(o); const cy=minC+step*i; applyPos(o.uid, r.x, cy - r.h/2) }) }

  // 크기 조정(선택 항목에 일괄 적용). factor>1 확대, <1 축소. 중심 유지 + 경계 클램프
  const resizeSelected = (factor: number) => {
    const items = overlays.filter(o => o.page === currentPage && selected.includes(o.uid))
    if (items.length === 0) return

    const minPx = 12
    const minPctW = minPx / fit.drawW
    const minPctH = minPx / fit.drawH

    setOverlays(prev => prev.map(o => {
      if (o.page !== currentPage || !selected.includes(o.uid)) return o

      // ■ 정사각형 타입은 pct 기준으로 직접 스케일 (px→pct 왕복 오차 방지)
      if (isSquareType(o.type)) {
        const s = Math.min(o.wPct, o.hPct)
        let newS = Math.max(Math.max(minPctW, minPctH), s * factor)
        newS = Math.min(1, newS)
        const cx = o.xPct + s / 2
        const cy = o.yPct + s / 2
        let nx = cx - newS / 2
        let ny = cy - newS / 2
        nx = Math.max(0, Math.min(1 - newS, nx))
        ny = Math.max(0, Math.min(1 - newS, ny))
        return { ...o, xPct: nx, yPct: ny, wPct: newS, hPct: newS }
      }

      // ■ 일반 사각형은 px 기반으로 스케일(중심 유지) 후 pct 변환
      const r = toPx(o)
      let newW = Math.max(minPx, r.w * factor)
      let newH = Math.max(minPx, r.h * factor)
      let nx = r.x + r.w / 2 - newW / 2
      let ny = r.y + r.h / 2 - newH / 2
      nx = Math.max(0, Math.min(fit.drawW - newW, nx))
      ny = Math.max(0, Math.min(fit.drawH - newH, ny))
      const wPct = newW / fit.drawW
      const hPct = newH / fit.drawH
      const xPct = nx / fit.drawW
      const yPct = ny / fit.drawH
      return {
        ...o,
        xPct: Math.max(0, Math.min(1 - wPct, xPct)),
        yPct: Math.max(0, Math.min(1 - hPct, yPct)),
        wPct, hPct,
      }
    }))
  }

  // styles
  const btn: React.CSSProperties = { padding:'6px 10px', fontSize:12, border:'1px solid #ddd', borderRadius:6, background:'#fff', cursor:'pointer' }
  const btnPrimary: React.CSSProperties = { ...btn, background:'#1e90ff', color:'#fff', border:'none' }
  const btnDanger: React.CSSProperties = { ...btn, background:'#ff6b6b', color:'#fff', border:'none' }
  const btnQuiet: React.CSSProperties = { ...btn, background:'#f9f9f9' }
  const section: React.CSSProperties = { display:'flex', gap:6, alignItems:'center' }
  const dividerV: React.CSSProperties = { width:1, height:24, background:'#e0e0e0', margin:'0 8px' }

  return (
    <div style={{ position:'fixed', inset:0, display:'flex', flexDirection:'column' }}>
      {/* Header */}
      <div ref={headerRef} style={{ display:'flex', gap:12, alignItems:'center', borderBottom:'1px solid #e0e0e0', padding:8, flexWrap:'wrap', background:'#fafafa' }}>
        <div style={section}>
          <button style={btnPrimary} onClick={() => document.getElementById('pdfInput')?.click()}>PDF 불러오기</button>
          <input id="pdfInput" type="file" accept="application/pdf,.pdf" style={{ display:'none' }}
                 onChange={(e) => { const f = (e.currentTarget as HTMLInputElement).files?.[0] ?? null; (e.currentTarget as HTMLInputElement).value=''; setFile(f); setOverlays([]); setSelected([]); }} />

          <button style={btnQuiet} onClick={() => { const key = prompt('문서키(4~5자리 영숫자):', docKey) || docKey; const v = (key.match(/[A-Za-z0-9]+/g)?.join('') || docKey).slice(0,5); setDocKey(v); seqRef.current = { circleslash:1000, textbox:2000, checkbox:3000, calendar:4000, signature:5000 }; alert(`문서키=${v} / 채번 초기화됨`) }} disabled={!pdfDoc}>문서키</button>
          <button style={btn} onClick={restoreFromJson} disabled={!pdfDoc}>복원</button>
          <button style={btn} onClick={downloadJson} disabled={!pdfDoc || overlays.length===0}>JSON 저장</button>
          <button style={btn} onClick={downloadJsonAs} disabled={!pdfDoc || overlays.length===0}>다른이름</button>
        </div>

        <div style={dividerV} />
        <div style={section}>
          <span style={{ fontSize:12, color:'#666' }}>추가:</span>
          <button style={btn} onClick={() => addOverlay('circleslash')} disabled={!pdfDoc}>써클앤슬래시</button>
          <button style={btn} onClick={() => addOverlay('textbox')} disabled={!pdfDoc}>텍스트박스</button>
          <button style={btn} onClick={() => addOverlay('checkbox')} disabled={!pdfDoc}>체크박스</button>
          <button style={btn} onClick={() => addOverlay('calendar')} disabled={!pdfDoc}>캘린더</button>
          <button style={btn} onClick={() => addOverlay('signature')} disabled={!pdfDoc}>서명</button>
        </div>

        <div style={dividerV} />
        <div style={section}>
          <span style={{ fontSize:12, color:'#666' }}>정렬:</span>
          <button style={btn} onClick={alignLeft} disabled={selectedInPage().length<2}>좌</button>
          <button style={btn} onClick={alignHCenter} disabled={selectedInPage().length<2}>가운데</button>
          <button style={btn} onClick={alignRight} disabled={selectedInPage().length<2}>우</button>
          <div style={{ width:1, height:16, background:'#e0e0e0' }} />
          <button style={btn} onClick={alignTop} disabled={selectedInPage().length<2}>상</button>
          <button style={btn} onClick={alignVCenter} disabled={selectedInPage().length<2}>중앙</button>
          <button style={btn} onClick={alignBottom} disabled={selectedInPage().length<2}>하</button>
          <div style={{ width:1, height:16, background:'#e0e0e0' }} />
          <button style={btn} onClick={distributeHorizontally} disabled={selectedInPage().length<3}>가로 간격</button>
          <button style={btn} onClick={distributeVertically} disabled={selectedInPage().length<3}>세로 간격</button>
        </div>

        <div style={dividerV} />
        <div style={section}>
          <span style={{ fontSize:12, color:'#666' }}>크기:</span>
          <button style={btn} onClick={() => resizeSelected(1.1)} disabled={selectedInPage().length===0}>+</button>
          <button style={btn} onClick={() => resizeSelected(0.9)} disabled={selectedInPage().length===0}>-</button>
        </div>

        <div style={dividerV} />
        <div style={section}>
          <button style={btnDanger} onClick={clearPage} disabled={!pdfDoc || overlays.filter(o=>o.page===currentPage).length===0}>현재 페이지 초기화</button>
          <button style={btnDanger} onClick={clearAll} disabled={!pdfDoc || overlays.length===0}>전체 초기화</button>
        </div>

        <div style={{ marginLeft:'auto', fontSize:12, color:'#666' }}>드래그로 선택(Shift/Ctrl/⌘ 토글) · Ctrl/⌘ + C/V/D · Delete · Ctrl/⌘ + A</div>
      </div>

      {/* Main (no internal scroll) */}
      <div style={{ flex:1, display:'flex', justifyContent:'center', alignItems:'flex-start', background:'#f5f5f5', padding:16, overflow:'hidden' }}>
        {pdfDoc && (
          <div style={{ width: pageBox.w * pageScale, height: pageBox.h * pageScale, display:'flex', justifyContent:'center', alignItems:'flex-start' }}>
            <div style={{ position:'relative', width: pageBox.w, height: pageBox.h, background:'#fff', boxShadow:'0 4px 12px rgba(0,0,0,0.1)', borderRadius:8, border:'1px solid #e0e0e0', transform:`scale(${pageScale})`, transformOrigin:'top left' }}>
              <canvas ref={canvasRef} style={{ width:'100%', height:'100%', display:'block', borderRadius:8 }} />

              {/* 편집 inner 레이어: 페이지 내부 사각형 */}
              <div
                ref={innerRef}
                style={{ position:'absolute', left: fit.offsetX, top: fit.offsetY, width: fit.drawW, height: fit.drawH }}
                onMouseDown={onInnerMouseDown}
                onMouseMove={onInnerMouseMove}
                onMouseUp={onInnerMouseUp}
              >
                {overlays.filter(o=>o.page===currentPage).map(ov => {
                  const r = toPx(ov); const isSel = selected.includes(ov.uid)
                  return (
                    <Rnd key={ov.uid}
                         size={{ width: r.w, height: r.h }}
                         position={{ x: r.x, y: r.y }}
                         bounds="parent"
                         scale={pageScale}
                         lockAspectRatio={isSquareType(ov.type) ? 1 : undefined}
                         minWidth={isSquareType(ov.type) ? 20 : 16}
                         minHeight={isSquareType(ov.type) ? 20 : 16}
                         onMouseDown={(e) => onOverlayMouseDown(e as unknown as MouseEvent, ov.uid)}
                         onDragStart={(e,d) => onOverlayDragStart(ov.uid, e, d)}
                         onDrag={(e,d) => onOverlayDrag(ov.uid, e, d)}
                         onDragStop={onOverlayDragStop}
                         onResizeStop={(_e,_dir,ref,_delta,pos) => applyRect(ov.uid, pos.x, pos.y, ref.offsetWidth, ref.offsetHeight)}
                         style={{ border: isSel ? '2px solid #1e90ff' : '1px dashed #d33', background: isSel ? 'rgba(30,144,255,0.12)' : 'rgba(255,0,0,0.06)', display:'flex', alignItems:'center', justifyContent:'center', overflow:'hidden', boxSizing:'border-box' }}
                    >
                      {renderOverlayContent(ov)}
                    </Rnd>
                  )
                })}

                {isMarquee && (
                  <div style={{ position:'absolute', left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h, border:'1px dashed #1e90ff', background:'rgba(30,144,255,0.12)', pointerEvents:'none' }} />
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Footer */}
      {pdfDoc && (
        <div ref={footerRef} style={{ display:'flex', alignItems:'center', gap:12, padding:8, borderTop:'1px solid #e0e0e0', background:'#fafafa' }}>
          <button onClick={() => setCurrentPage(p=>Math.max(1,p-1))} disabled={currentPage<=1}>이전 페이지</button>
          <span style={{ minWidth:60, textAlign:'center' }}>{currentPage} / {numPages}</span>
          <button onClick={() => setCurrentPage(p=>Math.min(numPages,p+1))} disabled={currentPage>=numPages}>다음 페이지</button>
          <input type="range" min={1} max={numPages} value={currentPage} onChange={(e)=>setCurrentPage(Number((e.currentTarget as HTMLInputElement).value))} style={{ flexGrow:1 }} />
        </div>
      )}
    </div>
  )

  // 프리뷰 콘텐츠(에디터)
  function renderOverlayContent(ov: OverlayItem) {
    const base: React.CSSProperties = { width:'100%', height:'100%', display:'flex', alignItems:'center', justifyContent:'center', fontSize:14, color:'#333' }
    switch (ov.type) {
      case 'textbox':    return <div style={{...base, background:'rgba(255,255,255,0.9)'}}>텍스트박스</div>
      case 'checkbox':   return <div style={base}>□</div>
      case 'circleslash': {
        return (
          <div style={{ ...base, padding: 0, color: '#333' }}>
            <svg
              viewBox="0 0 100 100"
              width="100%"
              height="100%"
              preserveAspectRatio="xMidYMid meet"
              style={{ display: 'block' }}
            >
              <g transform="translate(12,12)">
                <circle cx="38" cy="38" r="32" fill="none" stroke="currentColor" strokeWidth="8" />
                <line x1="12" y1="64" x2="64" y2="12" stroke="currentColor" strokeWidth="10" strokeLinecap="round" />
              </g>
            </svg>
          </div>
        )
      }
      case 'calendar':   return <div style={{...base, fontSize:18}}>📅</div>
      case 'signature':  return <div style={base}>서명</div>
      default:           return <div />
    }
  }
}