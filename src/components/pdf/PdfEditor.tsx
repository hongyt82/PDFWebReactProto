import { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/pdf';
import { Rnd } from 'react-rnd';
import workerSrc from 'pdfjs-dist/build/pdf.worker.mjs?url';
import { saveAs } from 'file-saver';

/**
 * Type 정의
 */
type RenderTaskType = { promise: Promise<unknown>; cancel: () => void };

// 오버레이 타입 및 상태 (서식 전용)
type OverlayType = 'circleslash' | 'textbox' | 'checkbox' | 'calendar' | 'signature';

interface OverlayItem {
  uid: string;          // 내부 고유키
  id: string;           // JSON으로 저장되는 컴포넌트 ID(최대 12자리)
  type: OverlayType;
  xPct: number;         // 0~1 비율 좌표(고정 720x1020 기준)
  yPct: number;
  wPct: number;
  hPct: number;
  page: number;         // 1-based 페이지
  value?: string;       // textbox: 문자열, checkbox: 'y'|'n', circleslash: '◯'|'⌀'|'N/A'|'' (에디터에서는 미사용, 기본값 고정)
}

// 정사각형 유지 대상
const isSquareType = (t: OverlayType) => t === 'checkbox' || t === 'circleslash';

// 고정 좌표계 크기(에디터/뷰어 공통)
const FIXED_W = 720;
const FIXED_H = 1020;

export default function PdfEditorCanvas() {
  // PDF 상태
  const [file, setFile] = useState<File | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderTaskRef = useRef<RenderTaskType | null>(null);

  // 오버레이/문서키/채번
  const [overlays, setOverlays] = useState<OverlayItem[]>([]);
  const [docKey, setDocKey] = useState<string>('2345A'); // 예: 4~5자(영숫자)
  const [seq, setSeq] = useState({ circleslash: 1000, textbox: 2000, checkbox: 3000, calendar: 4000, signature: 5000 });

  // 메타(저장 시 포함)
  const [meta, setMeta] = useState({ creationDate: '', user: 'admin', department: '경영팀' });

  // ────────────────────────────────────────────────────────────────────────────
  // 추가: 멀티 선택 / 마키 선택 / 그룹 이동 & 복사 (Ctrl/Cmd+C, V, D, A, Del)
  // ────────────────────────────────────────────────────────────────────────────
  const layerRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selected, setSelected] = useState<string[]>([]);

  const [isMarquee, setIsMarquee] = useState(false);
  const [marquee, setMarquee] = useState({ x: 0, y: 0, w: 0, h: 0 });
  const marqueeStartRef = useRef<{ x: number; y: number } | null>(null);

  // 그룹 드래그 상태(앵커 요소 기준 델타를 선택 요소 전체에 적용)
  const groupDragRef = useRef<{
    active: boolean;
    anchorUid: string | null;
    startPxByUid: Record<string, { x: number; y: number }>;
    startAnchorPx: { x: number; y: number } | null;
  }>({ active: false, anchorUid: null, startPxByUid: {}, startAnchorPx: null });

  const clipboardRef = useRef<OverlayItem[] | null>(null);

  // 워커 설정
  useEffect(() => {
    (pdfjsLib as any).GlobalWorkerOptions.workerSrc = workerSrc;
  }, []);

  // 파일 선택 → PDF 로드
  useEffect(() => {
    if (!file) { setPdfDoc(null); setNumPages(0); setCurrentPage(1); return; }
    const reader = new FileReader();
    reader.onload = async () => {
      const arrayBuffer = reader.result as ArrayBuffer;
      const tryLoad = async (withCMap: boolean) => {
        const loadingTask = (pdfjsLib as any).getDocument(
          withCMap ? { data: arrayBuffer, cMapUrl: '/pdfjs/cmaps/', cMapPacked: true } : { data: arrayBuffer }
        );
        const doc: PDFDocumentProxy = await loadingTask.promise;
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setCurrentPage(1);
        setMeta(genMeta());
      };
      try { await tryLoad(true); } catch { await tryLoad(false); }
    };
    reader.readAsArrayBuffer(file);
  }, [file]);

  // 현재 페이지 렌더(고정 720x1020 + DPR)
  useEffect(() => {
    if (!pdfDoc) return;
    const render = async () => {
      if (renderTaskRef.current) { try { renderTaskRef.current.cancel(); } catch {} renderTaskRef.current = null; }
      const pageNum = Math.min(Math.max(currentPage, 1), pdfDoc.numPages);
      const page: PDFPageProxy = await pdfDoc.getPage(pageNum);
      const canvas = canvasRef.current; if (!canvas) return;
      const ctx = canvas.getContext('2d'); if (!ctx) return;

      const viewport = page.getViewport({ scale: 1 });
      const dpr = window.devicePixelRatio || 1;

      // CSS 크기(좌표계)는 고정, 버퍼는 DPR 반영
      canvas.style.width = `${FIXED_W}px`;
      canvas.style.height = `${FIXED_H}px`;
      canvas.width = Math.floor(FIXED_W * dpr);
      canvas.height = Math.floor(FIXED_H * dpr);

      // viewport를 고정크기×DPR로 스케일
      const sx = (FIXED_W * dpr) / viewport.width;
      const sy = (FIXED_H * dpr) / viewport.height;
      const params = { canvasContext: ctx as any, viewport, transform: [sx, 0, 0, sy, 0, 0] } as any;
      const task = (page as any).render(params) as any;
      renderTaskRef.current = task as RenderTaskType;
      try { await task.promise; } catch {} finally { renderTaskRef.current = null; }
    };
    void render();
    const onResize = () => void render();
    window.addEventListener('resize', onResize);
    return () => { window.removeEventListener('resize', onResize); if (renderTaskRef.current) { try { renderTaskRef.current.cancel(); } catch {} renderTaskRef.current = null; } };
  }, [pdfDoc, currentPage]);

  // 메타 생성
  const genMeta = () => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');
    return { creationDate: `${y}-${m}-${d} ${hh}:${mm}:${ss}`, user: meta.user, department: meta.department };
  };

  // 채번: docKey(4~5) + page(3) + control(4)
  const nextId = (type: OverlayType, page: number) => {
    setSeq(prev => ({ ...prev, [type]: (prev as any)[type] + 1 }));
    const cur = (seq as any)[type] + 1; // setState 전 값 사용
    const p = String(page).padStart(3, '0');
    const c = String(cur).padStart(4, '0');
    return `${docKey}${p}${c}`.slice(0, 12); // 최대 12자리 보장
  };

  // 오버레이 추가 (에디터에서는 값 비편집, 영역만 배치)
  const addOverlay = (type: OverlayType) => {
    if (!pdfDoc) return;
    const defaults: Record<OverlayType, { wPct: number; hPct: number; value: string }> = {
      circleslash: { wPct: 0.06, hPct: 0.06, value: '' },
      textbox:     { wPct: 0.32, hPct: 0.12, value: '' },
      checkbox:    { wPct: 0.06, hPct: 0.06, value: 'n' },
      calendar:    { wPct: 0.26, hPct: 0.09, value: '' },
      signature:   { wPct: 0.18, hPct: 0.10, value: '' },
    };
    let { wPct, hPct, value } = defaults[type];
    if (isSquareType(type)) { const s = Math.min(wPct, hPct); wPct = s; hPct = s; }
    const id = nextId(type, currentPage);
    setOverlays(prev => ([
      ...prev,
      { uid: `${type}-${Date.now()}-${Math.random()}`, id, type, xPct: 0.25, yPct: 0.25, wPct, hPct, page: currentPage, value }
    ]));
  };

  // 유틸
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const clampPosX = (xPct: number, wPct: number) => Math.max(0, Math.min(1 - wPct, xPct));
  const clampPosY = (yPct: number, hPct: number) => Math.max(0, Math.min(1 - hPct, yPct));

  // 위치/크기 업데이트(단일 리사이즈만 필요)
  const resizeOverlay = (uid: string, xPct: number, yPct: number, wPct: number, hPct: number) => {
    setOverlays(prev => prev.map(o => {
      if (o.uid !== uid) return o;
      let nw = clamp01(wPct);
      let nh = clamp01(hPct);
      if (isSquareType(o.type)) { const s = Math.min(nw, nh); nw = s; nh = s; }
      return {
        ...o,
        xPct: clampPosX(xPct, nw),
        yPct: clampPosY(yPct, nh),
        wPct: nw,
        hPct: nh
      };
    }));
  };

  // 현재 페이지 초기화 / 전체 초기화
  const clearPage = () => setOverlays(prev => prev.filter(o => o.page !== currentPage));
  const clearAll = () => setOverlays([]);

  // JSON 생성(요구 포맷 그대로)
  const buildJson = () => {
    if (!pdfDoc) return null;
    const out: any = {
      creationDate: meta.creationDate,
      user: meta.user,
      department: meta.department,
      pdfInfo: { totalPages: numPages, canvasWidth: FIXED_W, canvasHeight: FIXED_H },
      pages: [] as any[],
    };
    for (let p = 1; p <= numPages; p++) {
      const items = overlays.filter(o => o.page === p);
      out.pages.push({
        page: p,
        width: FIXED_W,
        height: FIXED_H,
        isChange: items.length > 0 ? 'Y' : 'N',
        components: items.map(o => ({
          id: o.id,
          type: o.type,
          x: Math.round(o.xPct * FIXED_W),
          y: Math.round(o.yPct * FIXED_H),
          width: Math.round(o.wPct * FIXED_W),
          height: Math.round(o.hPct * FIXED_H),
          value: o.value ?? '',
        })),
      });
    }
    return out;
  };

  // JSON 저장
  const downloadJson = () => {
    const data = buildJson();
    if (!data) return;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    saveAs(blob, `template_${new Date().toISOString().slice(0,10)}.json`);
  };

  // "JSON 다른이름으로 저장"
  const downloadJsonAs = () => {
    const data = buildJson();
    if (!data) return;

    const today = new Date().toISOString().slice(0, 10);
    const defaultBase = `template_${docKey}_${today}`; // 기본 제안 이름
    const input = prompt('저장할 파일명을 입력하세요 (확장자 없이 또는 .json 포함):', defaultBase);
    if (input === null) return; // 취소

    // 파일명 정리(금지문자 제거)
    const safeBase = input.trim().replace(/[/\\?%*:|"<>]/g, '_');
    // .json이 없으면 자동으로 붙이기
    const fileName = safeBase.toLowerCase().endsWith('.json') ? safeBase : `${safeBase}.json`;

    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    saveAs(blob, fileName);
  };


  // JSON 복원(수동)
  const restoreFromJson = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = async (e) => {
      const jf = (e.target as HTMLInputElement).files?.[0];
      if (!jf) return;
      try {
        const txt = await jf.text();
        const obj = JSON.parse(txt);
        if (!Array.isArray(obj?.pages)) { alert('올바른 JSON 포맷이 아닙니다.'); return; }
        const restored: OverlayItem[] = [];
        obj.pages.forEach((pg: any) => {
          const W: number = pg.width || FIXED_W;
          const H: number = pg.height || FIXED_H;
          (pg.components || []).forEach((c: any) => {
            const xPct = (c.xPct ?? c.x / W);
            const yPct = (c.yPct ?? c.y / H);
            const wPct = (c.wPct ?? c.width / W);
            const hPct = (c.hPct ?? c.height / H);
            restored.push({
              uid: `${c.type}-${Date.now()}-${Math.random()}`,
              id: String(c.id),
              type: c.type as OverlayType,
              xPct: clampPosX(xPct, wPct),
              yPct: clampPosY(yPct, hPct),
              wPct: Math.max(0.01, Math.min(1, wPct)),
              hPct: Math.max(0.01, Math.min(1, hPct)),
              page: Number(pg.page) || 1,
              value: typeof c.value === 'string' ? c.value : '',
            });
          });
        });
        setOverlays(restored);
        setCurrentPage(1);
        setSelected([]);
      } catch (err) {
        console.error(err);
        alert('JSON 로드 중 오류가 발생했습니다.');
      }
    };
    input.click();
  };

  // 픽셀 단위 Rect 계산(마키/교차 판정용)
  const toPxRect = (ov: OverlayItem) => ({
    x: ov.xPct * FIXED_W,
    y: ov.yPct * FIXED_H,
    w: ov.wPct * FIXED_W,
    h: ov.hPct * FIXED_H,
  });
  const rectsIntersect = (a: {x:number;y:number;w:number;h:number}, b:{x:number;y:number;w:number;h:number}) => (
    a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
  );

  // ────────────────────────────────────────────────────────────────────────────
  // 배경 레이어(React 이벤트) : 마키 선택
  // ────────────────────────────────────────────────────────────────────────────
  const onLayerMouseDown: React.MouseEventHandler<HTMLDivElement> = (e) => {
    if (!layerRef.current) return;
    const r = layerRef.current.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    marqueeStartRef.current = { x, y };
    setMarquee({ x, y, w: 0, h: 0 });
    setIsMarquee(true);
    // Ctrl/Cmd/Shift 누르지 않은 경우만 선택 해제
    if (!(e.shiftKey || e.ctrlKey || e.metaKey)) setSelected([]);
  };

  const onLayerMouseMove: React.MouseEventHandler<HTMLDivElement> = (e) => {
    if (!isMarquee || !marqueeStartRef.current || !layerRef.current) return;
    const r = layerRef.current.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const x0 = Math.min(marqueeStartRef.current.x, x);
    const y0 = Math.min(marqueeStartRef.current.y, y);
    const w = Math.abs(x - marqueeStartRef.current.x);
    const h = Math.abs(y - marqueeStartRef.current.y);
    setMarquee({ x: x0, y: y0, w, h });
  };

  const onLayerMouseUp: React.MouseEventHandler<HTMLDivElement> = () => {
    if (!isMarquee) return;
    setIsMarquee(false);
    marqueeStartRef.current = null;
    if (marquee.w < 2 && marquee.h < 2) return; // 클릭만
    const inPage = overlays.filter(o => o.page === currentPage);
    const newly = inPage.filter(o => rectsIntersect(toPxRect(o), marquee)).map(o => o.uid);
    setSelected(prev => Array.from(new Set([...prev, ...newly])));
  };

  // ────────────────────────────────────────────────────────────────────────────
  // 오버레이 박스(Rnd)의 마우스 다운(주의: DOM MouseEvent) : 선택 토글
  // ────────────────────────────────────────────────────────────────────────────
  const onOverlayMouseDown = (e: MouseEvent, uid: string) => {
    e.stopPropagation();
    setIsMarquee(false);
    marqueeStartRef.current = null;
    setMarquee({ x: 0, y: 0, w: 0, h: 0 });
    const multi = (e as MouseEvent).shiftKey || (e as MouseEvent).ctrlKey || (e as MouseEvent).metaKey;
    setSelected(prev => {
      const has = prev.includes(uid);
      if (multi) return has ? prev.filter(id => id !== uid) : [...prev, uid];
      return has ? prev : [uid];
    });
  };

  // 그룹 이동: Rnd onDragStart/onDrag에서 처리
  const onOverlayDragStart = (uid: string, _e: any, d: any) => {
    const inPage = overlays.filter(o => o.page === currentPage);
    const sel = selected.includes(uid) ? selected : [uid];
    const startPxByUid: Record<string, { x: number; y: number }> = {};
    sel.forEach(id => {
      const o = inPage.find(v => v.uid === id);
      if (o) startPxByUid[id] = { x: o.xPct * FIXED_W, y: o.yPct * FIXED_H };
    });
    groupDragRef.current = {
      active: true,
      anchorUid: uid,
      startPxByUid,
      startAnchorPx: { x: d.x, y: d.y },
    };
  };

  const onOverlayDrag = (uid: string, _e: any, d: any) => {
    const st = groupDragRef.current;
    if (!st.active || !st.startAnchorPx) return;
    const dx = d.x - st.startAnchorPx.x;
    const dy = d.y - st.startAnchorPx.y;
    const sel = selected.includes(uid) ? selected : [uid];

    setOverlays(prev => prev.map(o => {
      if (o.page !== currentPage) return o;
      if (!sel.includes(o.uid)) return o;
      const start = st.startPxByUid[o.uid] || { x: o.xPct * FIXED_W, y: o.yPct * FIXED_H };
      const nxPct = clampPosX((start.x + dx) / FIXED_W, o.wPct);
      const nyPct = clampPosY((start.y + dy) / FIXED_H, o.hPct);
      return { ...o, xPct: nxPct, yPct: nyPct };
    }));
  };

  const onOverlayDragStop = () => {
    groupDragRef.current = { active: false, anchorUid: null, startPxByUid: {}, startAnchorPx: null };
  };

  // 복사/붙여넣기/삭제/전체선택/복제 단축키
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const inPage = overlays.filter(o => o.page === currentPage);

      // Copy
      if (mod && e.key.toLowerCase() === 'c') {
        clipboardRef.current = inPage.filter(o => selected.includes(o.uid)).map(o => ({ ...o }));
        e.preventDefault();
      }
      // Paste
      if (mod && e.key.toLowerCase() === 'v') {
        const src = clipboardRef.current || [];
        if (src.length === 0) return;
        const offsetPx = 12;
        setOverlays(prev => {
          const created: OverlayItem[] = [];
          src.forEach(s => {
            const nx = Math.min(Math.max(0, s.xPct * FIXED_W + offsetPx), FIXED_W - s.wPct * FIXED_W) / FIXED_W;
            const ny = Math.min(Math.max(0, s.yPct * FIXED_H + offsetPx), FIXED_H - s.hPct * FIXED_H) / FIXED_H;
            created.push({ ...s, uid: `${s.type}-${Date.now()}-${Math.random()}`, id: nextId(s.type, currentPage), page: currentPage, xPct: nx, yPct: ny });
          });
          setSelected(created.map(c => c.uid));
          return [...prev, ...created];
        });
        e.preventDefault();
      }
      // Duplicate (Ctrl/Cmd + D)
      if (mod && e.key.toLowerCase() === 'd') {
        const src = inPage.filter(o => selected.includes(o.uid));
        if (src.length === 0) return;
        const offsetPx = 12;
        setOverlays(prev => {
          const created: OverlayItem[] = [];
          src.forEach(s => {
            const nx = Math.min(Math.max(0, s.xPct * FIXED_W + offsetPx), FIXED_W - s.wPct * FIXED_W) / FIXED_W;
            const ny = Math.min(Math.max(0, s.yPct * FIXED_H + offsetPx), FIXED_H - s.hPct * FIXED_H) / FIXED_H;
            created.push({ ...s, uid: `${s.type}-${Date.now()}-${Math.random()}`, id: nextId(s.type, currentPage), page: currentPage, xPct: nx, yPct: ny });
          });
          setSelected(created.map(c => c.uid));
          return [...prev, ...created];
        });
        e.preventDefault();
      }
      // Select All
      if (mod && e.key.toLowerCase() === 'a') {
        setSelected(inPage.map(o => o.uid));
        e.preventDefault();
      }
      // Delete
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selected.length === 0) return;
        setOverlays(prev => prev.filter(o => !selected.includes(o.uid)));
        setSelected([]);
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected, overlays, currentPage]);

  const getRndSize = (ov: OverlayItem) => {
    const w = ov.wPct * FIXED_W;
    const h = ov.hPct * FIXED_H;
    if (isSquareType(ov.type)) { const s = Math.min(w, h); return { width: s, height: s }; }
    return { width: w, height: h };
  };

  // 에디터에서는 값 변경 불가(영역 확인용 프리뷰만)
  const renderOverlayContent = (ov: OverlayItem) => {
    const baseStyle: React.CSSProperties = { width:'100%', height:'100%', display:'flex', alignItems:'center', justifyContent:'center', fontSize:14, color:'#333' };
    switch (ov.type) {
      case 'textbox':    return <div style={{...baseStyle, background:'rgba(255,255,255,0.9)'}}>텍스트박스</div>;
      case 'checkbox':   return <div style={baseStyle}>□</div>;
      case 'circleslash':return <div style={{...baseStyle, fontSize:22}}>🚫</div>;
      case 'calendar':   return <div style={{...baseStyle, fontSize:18}}>📅</div>;
      case 'signature':  return <div style={baseStyle}>서명</div>;
      default:           return <div />;
    }
  };

  // ========== 정렬 & 간격 맞춤 ==========
  const selectedInPage = () =>
    overlays.filter(o => o.page === currentPage && selected.includes(o.uid));

  const alignLeft = () => {
    const items = selectedInPage();
    if (items.length < 2) return;
    const minLeft = Math.min(...items.map(o => o.xPct * FIXED_W));
    setOverlays(prev => prev.map(o => {
      if (o.page !== currentPage || !selected.includes(o.uid)) return o;
      const newX = clampPosX(minLeft / FIXED_W, o.wPct);
      return { ...o, xPct: newX };
    }));
  };

  const alignRight = () => {
    const items = selectedInPage();
    if (items.length < 2) return;
    const maxRight = Math.max(...items.map(o => o.xPct * FIXED_W + o.wPct * FIXED_W));
    setOverlays(prev => prev.map(o => {
      if (o.page !== currentPage || !selected.includes(o.uid)) return o;
      const wPx = o.wPct * FIXED_W;
      const newX = clampPosX((maxRight - wPx) / FIXED_W, o.wPct);
      return { ...o, xPct: newX };
    }));
  };

  const alignHCenter = () => {
    const items = selectedInPage();
    if (items.length < 2) return;
    const minL = Math.min(...items.map(o => o.xPct * FIXED_W));
    const maxR = Math.max(...items.map(o => o.xPct * FIXED_W + o.wPct * FIXED_W));
    const centerRef = (minL + maxR) / 2;
    setOverlays(prev => prev.map(o => {
      if (o.page !== currentPage || !selected.includes(o.uid)) return o;
      const wPx = o.wPct * FIXED_W;
      const newX = clampPosX((centerRef - wPx / 2) / FIXED_W, o.wPct);
      return { ...o, xPct: newX };
    }));
  };

  const alignTop = () => {
    const items = selectedInPage();
    if (items.length < 2) return;
    const minTop = Math.min(...items.map(o => o.yPct * FIXED_H));
    setOverlays(prev => prev.map(o => {
      if (o.page !== currentPage || !selected.includes(o.uid)) return o;
      const newY = clampPosY(minTop / FIXED_H, o.hPct);
      return { ...o, yPct: newY };
    }));
  };

  const alignBottom = () => {
    const items = selectedInPage();
    if (items.length < 2) return;
    const maxBottom = Math.max(...items.map(o => o.yPct * FIXED_H + o.hPct * FIXED_H));
    setOverlays(prev => prev.map(o => {
      if (o.page !== currentPage || !selected.includes(o.uid)) return o;
      const hPx = o.hPct * FIXED_H;
      const newY = clampPosY((maxBottom - hPx) / FIXED_H, o.hPct);
      return { ...o, yPct: newY };
    }));
  };

  const alignVCenter = () => {
    const items = selectedInPage();
    if (items.length < 2) return;
    const minT = Math.min(...items.map(o => o.yPct * FIXED_H));
    const maxB = Math.max(...items.map(o => o.yPct * FIXED_H + o.hPct * FIXED_H));
    const centerRef = (minT + maxB) / 2;
    setOverlays(prev => prev.map(o => {
      if (o.page !== currentPage || !selected.includes(o.uid)) return o;
      const hPx = o.hPct * FIXED_H;
      const newY = clampPosY((centerRef - hPx / 2) / FIXED_H, o.hPct);
      return { ...o, yPct: newY };
    }));
  };

  // 간격 맞춤(센터 기준으로 균등 분배, 첫/마지막은 고정)
  const distributeHorizontally = () => {
    const items = selectedInPage();
    if (items.length < 3) return; // 3개 이상 권장
    const sorted = [...items].sort((a,b) => (a.xPct + a.wPct/2) - (b.xPct + b.wPct/2));
    const centers = sorted.map(o => (o.xPct * FIXED_W) + (o.wPct * FIXED_W)/2);
    const minC = centers[0];
    const maxC = centers[centers.length - 1];
    const step = (maxC - minC) / (centers.length - 1);
    setOverlays(prev => prev.map(o => {
      if (o.page !== currentPage || !selected.includes(o.uid)) return o;
      const idx = sorted.findIndex(s => s.uid === o.uid);
      if (idx < 0) return o;
      if (idx === 0 || idx === sorted.length - 1) return o; // 끝단 고정
      const wPx = o.wPct * FIXED_W;
      const targetCenter = minC + step * idx;
      const newX = clampPosX((targetCenter - wPx/2) / FIXED_W, o.wPct);
      return { ...o, xPct: newX };
    }));
  };

  const distributeVertically = () => {
    const items = selectedInPage();
    if (items.length < 3) return;
    const sorted = [...items].sort((a,b) => (a.yPct + a.hPct/2) - (b.yPct + b.hPct/2));
    const centers = sorted.map(o => (o.yPct * FIXED_H) + (o.hPct * FIXED_H)/2);
    const minC = centers[0];
    const maxC = centers[centers.length - 1];
    const step = (maxC - minC) / (centers.length - 1);
    setOverlays(prev => prev.map(o => {
      if (o.page !== currentPage || !selected.includes(o.uid)) return o;
      const idx = sorted.findIndex(s => s.uid === o.uid);
      if (idx < 0) return o;
      if (idx === 0 || idx === sorted.length - 1) return o; // 끝단 고정
      const hPx = o.hPct * FIXED_H;
      const targetCenter = minC + step * idx;
      const newY = clampPosY((targetCenter - hPx/2) / FIXED_H, o.hPct);
      return { ...o, yPct: newY };
    }));
  };

  // ────────────────────────────────────────────────────────────────────────────
  // 스타일 공통화 (툴바용)
  // ────────────────────────────────────────────────────────────────────────────
  const btn: React.CSSProperties = { padding: '6px 10px', fontSize: 12, border: '1px solid #ddd', borderRadius: 6, background: '#fff', cursor: 'pointer' };
  const btnPrimary: React.CSSProperties = { ...btn, background: '#1e90ff', color: '#fff', border: 'none' };
  const btnDanger: React.CSSProperties = { ...btn, background: '#ff6b6b', color: '#fff', border: 'none' };
  const btnQuiet: React.CSSProperties = { ...btn, background: '#f9f9f9' };
  const section: React.CSSProperties = { display: 'flex', gap: 6, alignItems: 'center' };
  const dividerV: React.CSSProperties = { width: 1, height: 24, background: '#e0e0e0', margin: '0 8px' };

  // ========== 렌더 ==========
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      {/* Header: 파일/서식/버튼 (정리된 툴바) */}
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', borderBottom: '1px solid #e0e0e0', padding: 8, flexWrap: 'wrap' }}>
        {/* 파일 섹션 */}
        <div style={section}>
          <button style={btnPrimary} onClick={() => fileInputRef.current?.click()} disabled={false}>PDF 불러오기</button>
          <input ref={fileInputRef} type="file" accept="application/pdf,.pdf" style={{ display:'none' }}
                 onChange={(e) => { const f = e.currentTarget.files?.[0] ?? null; setFile(f); setOverlays([]); setSelected([]); }} />

          <button style={btnQuiet} onClick={() => { const key = prompt('문서키(4~5자리 영숫자):', docKey) || docKey; const v = (key.match(/[A-Za-z0-9]+/g)?.join('') || docKey).slice(0,5); setDocKey(v); setSeq({ circleslash: 1000, textbox: 2000, checkbox: 3000, calendar: 4000, signature: 5000 }); alert(`문서키=${v} / 채번 초기화됨`); }} disabled={!pdfDoc}>문서키</button>
          <button style={btn} onClick={restoreFromJson} disabled={!pdfDoc}>복원</button>
          <button style={btn} onClick={downloadJson} disabled={!pdfDoc || overlays.length === 0}>JSON 저장</button>
          <button style={btn} onClick={downloadJsonAs} disabled={!pdfDoc || overlays.length === 0}>다른이름</button>
        </div>

        <div style={dividerV} />

        {/* 추가(Insert) 섹션 */}
        <div style={section}>
          <span style={{ fontSize:12, color:'#666' }}>추가:</span>
          <button style={btn} onClick={() => addOverlay('circleslash')} disabled={!pdfDoc}>써클앤슬래시</button>
          <button style={btn} onClick={() => addOverlay('textbox')} disabled={!pdfDoc}>텍스트박스</button>
          <button style={btn} onClick={() => addOverlay('checkbox')} disabled={!pdfDoc}>체크박스</button>
          <button style={btn} onClick={() => addOverlay('calendar')} disabled={!pdfDoc}>캘린더</button>
          <button style={btn} onClick={() => addOverlay('signature')} disabled={!pdfDoc}>서명</button>
        </div>

        <div style={dividerV} />

        {/* 정렬 & 간격 섹션 */}
        <div style={section}>
          <span style={{ fontSize:12, color:'#666' }}>정렬:</span>
          <button style={btn} title="좌 정렬" onClick={alignLeft} disabled={selectedInPage().length < 2}>좌</button>
          <button style={btn} title="가운데(가로) 정렬" onClick={alignHCenter} disabled={selectedInPage().length < 2}>가운데</button>
          <button style={btn} title="우 정렬" onClick={alignRight} disabled={selectedInPage().length < 2}>우</button>
          <div style={{ width: 1, height: 16, background: '#e0e0e0' }} />
          <button style={btn} title="상 정렬" onClick={alignTop} disabled={selectedInPage().length < 2}>상</button>
          <button style={btn} title="가운데(세로) 정렬" onClick={alignVCenter} disabled={selectedInPage().length < 2}>중앙</button>
          <button style={btn} title="하 정렬" onClick={alignBottom} disabled={selectedInPage().length < 2}>하</button>
          <div style={{ width: 1, height: 16, background: '#e0e0e0' }} />
          <button style={btn} title="가로 간격 맞춤(센터 기준)" onClick={distributeHorizontally} disabled={selectedInPage().length < 3}>가로 간격</button>
          <button style={btn} title="세로 간격 맞춤(센터 기준)" onClick={distributeVertically} disabled={selectedInPage().length < 3}>세로 간격</button>
        </div>

        <div style={dividerV} />

        {/* 초기화 섹션 */}
        <div style={section}>
          <button style={btnDanger} onClick={clearPage} disabled={!pdfDoc || overlays.filter(o => o.page === currentPage).length === 0}>현재 페이지 초기화</button>
          <button style={btnDanger} onClick={clearAll} disabled={!pdfDoc || overlays.length === 0}>전체 초기화</button>
        </div>

        {/* 힌트 */}
        <div style={{ marginLeft: 'auto', fontSize: 12, color: '#666' }}>
          드래그로 선택(Shift/Ctrl/⌘ 토글) · Ctrl/⌘ + C/V/D · Delete · Ctrl/⌘ + A
        </div>
      </div>

      {/* Main: PDF 캔버스 + 오버레이 편집기 (마키/선택 처리를 위해 감싸는 레이어 사용) */}
      <div style={{ flex: 1, display: 'flex', justifyContent: 'center', alignItems: 'flex-start', background: '#f5f5f5', padding: 16, overflow: 'auto' }}>
        {pdfDoc && (
          <div style={{ position: 'relative', width: FIXED_W, height: FIXED_H, background: '#fff', boxShadow: '0 4px 12px rgba(0,0,0,0.1)', borderRadius: 8, border: '1px solid #e0e0e0' }}>
            <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block', borderRadius: 8 }} />

            {/* 선택/마키 처리를 위한 레이어 */}
            <div
              ref={layerRef}
              style={{ position:'absolute', inset:0 }}
              onMouseDown={onLayerMouseDown}
              onMouseMove={onLayerMouseMove}
              onMouseUp={onLayerMouseUp}
            >
              {overlays.filter(o => o.page === currentPage).map(ov => {
                const size = getRndSize(ov);
                const lock = isSquareType(ov.type) ? 1 : undefined;
                const isSel = selected.includes(ov.uid);
                return (
                  <Rnd
                    key={ov.uid}
                    size={size}
                    position={{ x: ov.xPct * FIXED_W, y: ov.yPct * FIXED_H }}
                    bounds="parent"
                    lockAspectRatio={lock}
                    minWidth={isSquareType(ov.type) ? 20 : 16}
                    minHeight={isSquareType(ov.type) ? 20 : 16}
                    // react-rnd의 onMouseDown은 DOM MouseEvent를 전달
                    onMouseDown={(e) => onOverlayMouseDown(e as unknown as MouseEvent, ov.uid)}
                    onDragStart={(e, d) => onOverlayDragStart(ov.uid, e, d)}
                    onDrag={(e, d) => onOverlayDrag(ov.uid, e, d)}
                    onDragStop={() => onOverlayDragStop()}
                    onResizeStop={(_e, _dir, ref, _delta, pos) => {
                      const x = pos.x / FIXED_W; const y = pos.y / FIXED_H;
                      const w = ref.offsetWidth / FIXED_W; const h = ref.offsetHeight / FIXED_H;
                      resizeOverlay(ov.uid, x, y, w, h);
                    }}
                    style={{
                      border: isSel ? '2px solid #1e90ff' : '1px dashed #d33',
                      background: isSel ? 'rgba(30,144,255,0.12)' : 'rgba(255,0,0,0.06)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden'
                    }}
                  >
                    {renderOverlayContent(ov)}
                  </Rnd>
                );
              })}

              {/* 마키 선택 박스 */}
              {isMarquee && (
                <div style={{ position:'absolute', left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h, border: '1px dashed #1e90ff', background: 'rgba(30,144,255,0.12)', pointerEvents: 'none' }} />
              )}
            </div>
          </div>
        )}
      </div>

      {/* Footer: 페이지 네비게이션 */}
      {pdfDoc && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 8, borderTop: '1px solid #e0e0e0' }}>
          <button onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage <= 1}>이전 페이지</button>
          <span style={{ minWidth: 60, textAlign: 'center' }}>{currentPage} / {numPages}</span>
          <button onClick={() => setCurrentPage(p => Math.min(numPages, p + 1))} disabled={currentPage >= numPages}>다음 페이지</button>
          <input type="range" min={1} max={numPages} value={currentPage} onChange={(e) => setCurrentPage(Number((e.currentTarget as HTMLInputElement).value))} style={{ flexGrow: 1 }} />
        </div>
      )}
    </div>
  );
}
