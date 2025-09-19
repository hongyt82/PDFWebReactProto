import { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/pdf';
import { Rnd } from 'react-rnd';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import { saveAs } from 'file-saver';
import workerSrc from 'pdfjs-dist/build/pdf.worker.mjs?url';

/**
 * PdfEditor (Vite / Offline-Ready)
 * ---------------------------------------------------------------------------
 * 이 컴포넌트는 PDF를 로드한 뒤, 단일 페이지를 렌더링하고 그 위에 오버레이(UI 박스)를
 * 배치/편집하여 JSON 포맷으로 내보내거나, 해당 오버레이를 시각적으로 반영한
 * "서식화된 PDF"를 저장하는 기능을 제공합니다.
 *
 * ✅ 오프라인(인터넷 단절) 환경 지원
 *  - pdf.js 워커 및 CMaps를 모두 "로컬(public/)"에서 서빙합니다.
 *  - 메인 스크립트(pdfjs-dist 버전)와 워커/CMaps 버전이 반드시 같아야 합니다.
 *  - Vite 기준 예시 폴더 구조:
 *      public/
 *        pdfjs/
 *          pdf.worker.min.mjs (※ 워커는 ?url import를 쓰므로 복사 불필요)
 *          cmaps/
 *            *.bcmap
 *
 * ✅ 좌표 일관성
 *  - 캔버스의 실제 렌더 픽셀 크기와 오버레이 기준 크기를 동일하게 유지합니다.
 *  - 오버레이 부모 래퍼에는 padding/border가 없고, 장식은 바깥 래퍼에 둡니다.
 *
 * ✅ 메타데이터 & JSON
 *  - creationDate/user/department 메타데이터를 포함한 전체 JSON을 생성/다운로드합니다.
 *  - 각 페이지별 isChange(오버레이 유무)와 components(좌표/크기/상태)를 포함합니다.
 *
 * ✅ PDF 저장(pdf-lib)
 *  - 현재 오버레이 상태(JSON 기반 좌표)를 PDF 좌표계로 변환하여 시각적으로 표시합니다.
 *  - 텍스트/버튼/체크/라디오/금지표시 등을 간단한 도형/텍스트로 그립니다.
 */

// ---------------------------------------------------------------------------
// 타입
// ---------------------------------------------------------------------------

type RenderTaskType = { promise: Promise<unknown>; cancel: () => void };

type OverlayType = 'textbox' | 'button' | 'text' | 'checkbox' | 'radio' | 'circleSlash';

interface MetadataInfo {
  creationDate: string; // yyyy-mm-dd hh:mm:ss
  user: string;
  department: string;
}

interface OverlayItem {
  id: string;
  type: OverlayType;
  xPct: number; yPct: number; wPct: number; hPct: number;
  page: number;
  content?: string;
  isEditing?: boolean;
  isTextOnly?: boolean;
  checked?: boolean;
}

export default function PdfEditor() {
  // -------------------------------------------------------------------------
  // 기본 상태/레퍼런스
  // -------------------------------------------------------------------------
  const [menuOpen, setMenuOpen] = useState(false);
  const mainRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderTaskRef = useRef<RenderTaskType | null>(null);

  const [canvasDims, setCanvasDims] = useState({ width: 0, height: 0 });
  const [overlays, setOverlays] = useState<OverlayItem[]>([]);

  // 메타데이터
  const [metadata, setMetadata] = useState<MetadataInfo>({
    creationDate: '',
    user: 'admin',
    department: '경영팀',
  });

  // 콘솔 로그 토글 (필요 없으면 false로)
  const VERBOSE = true;

  const logCurrentPageOverlayCoords = () => {
    const items = overlays.filter(ov => ov.page === currentPage);
    console.log(
      `[DEBUG] page ${currentPage} overlays (${items.length}) — canvas ${canvasDims.width}x${canvasDims.height}`
    );
    items.forEach(ov => {
      const px = Math.round(ov.xPct * canvasDims.width);
      const py = Math.round(ov.yPct * canvasDims.height);
      const pw = Math.round(ov.wPct * canvasDims.width);
      const ph = Math.round(ov.hPct * canvasDims.height);
      console.log(
        ` - id=${ov.id} type=${ov.type} checked=${ov.checked ?? ''} ` +
        `pct={x:${ov.xPct.toFixed(4)}, y:${ov.yPct.toFixed(4)}, w:${ov.wPct.toFixed(4)}, h:${ov.hPct.toFixed(4)}} ` +
        `px={x:${px}, y:${py}, w:${pw}, h:${ph}}`
      );
    });
  };

  // -------------------------------------------------------------------------
  // 워커 설정 (오프라인 전용) — 워커 URL을 명시적으로 지정
  // -------------------------------------------------------------------------
  useEffect(() => {
    (pdfjsLib as any).GlobalWorkerOptions.workerSrc = workerSrc;
  }, []);

  // -------------------------------------------------------------------------
  // 파일 선택 → PDF 로드 (로컬 CMaps 지정)
  // -------------------------------------------------------------------------
  useEffect(() => {
    if (!file) {
      setPdfDoc(null); setNumPages(0); setCurrentPage(1); return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const arrayBuffer = reader.result as ArrayBuffer;
      const loadingTask = (pdfjsLib as any).getDocument({
        data: arrayBuffer,
        cMapUrl: '/pdfjs/cmaps/',
        cMapPacked: true,
      });
      const doc: PDFDocumentProxy = await loadingTask.promise;
      setPdfDoc(doc);
      setNumPages(doc.numPages);
      setCurrentPage(1);
      // PDF 로드 시 메타데이터 초기화
      setMetadata(generateMetadata());
    };
    reader.readAsArrayBuffer(file);
  }, [file]);

  // -------------------------------------------------------------------------
  // 현재 페이지 렌더 (렌더 크기 == 오버레이 기준 크기)
  // -------------------------------------------------------------------------
  useEffect(() => {
    if (!pdfDoc) return;

    const render = async () => {
      if (renderTaskRef.current) { try { renderTaskRef.current.cancel(); } catch {} renderTaskRef.current = null; }

      const pageNumber = Math.min(Math.max(currentPage, 1), pdfDoc.numPages);
      const page: PDFPageProxy = await pdfDoc.getPage(pageNumber);

      const canvas = canvasRef.current; if (!canvas) return;
      const ctx = canvas.getContext('2d'); if (!ctx) return;

      const baseViewport = page.getViewport({ scale: 1 });
      const targetWidth = 720; // 원하는 화면 폭(예시)
      const scale = targetWidth / baseViewport.width;
      const viewport = page.getViewport({ scale });

      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      setCanvasDims({ width: canvas.width, height: canvas.height });

      // ⚠️ TS 타입 경고 회피용 캐스팅 (RenderParameters)
      const params = { canvasContext: ctx as any, viewport } as any;
      const task = (page as any).render(params) as any;
      renderTaskRef.current = task as RenderTaskType;
      try { await task.promise; } catch {} finally { renderTaskRef.current = null; }
    };

    void render();
    const onResize = () => void render();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      if (renderTaskRef.current) { try { renderTaskRef.current.cancel(); } catch {} renderTaskRef.current = null; }
    };
  }, [pdfDoc, currentPage]);

  // -------------------------------------------------------------------------
  // 오버레이 유틸리티 (버튼 추가 시 로그 포함)
  // -------------------------------------------------------------------------
  const addOverlay = (type: OverlayType) => {
    if (!pdfDoc) return;
    const defaults: Record<OverlayType, { wPct: number; hPct: number; content?: string }> = {
      textbox:    { wPct: 0.4,  hPct: 0.15, content: '텍스트박스' },
      button:     { wPct: 0.3,  hPct: 0.10, content: '버튼' },
      text:       { wPct: 0.3,  hPct: 0.10, content: '텍스트' },
      checkbox:   { wPct: 0.08, hPct: 0.08, content: '체크 박스' },
      radio:      { wPct: 0.08, hPct: 0.08, content: '라디오 버튼' },
      circleSlash:{ wPct: 0.12, hPct: 0.12, content: '🚫' },
    };
    const { wPct, hPct, content } = defaults[type];

    setOverlays(prev => ([
      ...prev,
      {
        id: `${type}-${Date.now()}`,
        type,
        xPct: 0.25,
        yPct: 0.25,
        wPct,
        hPct,
        page: currentPage,
        content,
        isEditing: false,
        isTextOnly: false,
        checked: type === 'checkbox' || type === 'radio' ? false : undefined,
      },
    ]));

    // ✅ 기존에 요청하셨던 "버튼 추가 시 주석"(로그)
    console.log(`페이지 ${currentPage}에 ${type} 오버레이 추가됨 - change 상태가 'Y'로 업데이트됩니다.`);
  };

  const updateOverlayPosition = (id: string, xPct: number, yPct: number) => {
    setOverlays(prev => prev.map(ov => ov.id === id ? {
      ...ov,
      xPct: Math.max(0, Math.min(1, xPct)),
      yPct: Math.max(0, Math.min(1, yPct)),
    } : ov));
  };

  const updateOverlaySizeAndPosition = (id: string, xPct: number, yPct: number, wPct: number, hPct: number) => {
    setOverlays(prev => prev.map(ov => ov.id === id ? {
      ...ov,
      xPct: Math.max(0, Math.min(1, xPct)),
      yPct: Math.max(0, Math.min(1, yPct)),
      wPct: Math.max(0.01, Math.min(1, wPct)),
      hPct: Math.max(0.01, Math.min(1, hPct)),
    } : ov));
  };

  // 체크/라디오 상태 변경 로그도 복원
  const handleCheckboxChange = (id: string, checked: boolean) => {
    setOverlays(prev => prev.map(ov => ov.id === id ? { ...ov, checked } : ov));
    console.log(`체크박스 ${id} 상태 변경: ${checked ? 'checked' : 'unchecked'}`);
  };

  const handleRadioChange = (id: string, checked: boolean) => {
    setOverlays(prev => prev.map(ov => {
      if (ov.id === id) return { ...ov, checked };
      if (ov.type === 'radio' && ov.page === currentPage && checked) return { ...ov, checked: false };
      return ov;
    }));
    console.log(`라디오 버튼 ${id} 상태 변경: ${checked ? 'checked' : 'unchecked'}`);
  };

  const toggleEditMode = (id: string) => {
    setOverlays(prev => prev.map(ov => ov.id === id ? { ...ov, isEditing: !ov.isEditing } : ov));
  };

  const handleTextEditComplete = (id: string, newContent: string) => {
    setOverlays(prev => prev.map(ov => ov.id === id ? { ...ov, content: newContent, isEditing: false, isTextOnly: true } : ov));
  };

  const handleTextDoubleClick = (id: string) => {
    setOverlays(prev => prev.map(ov => ov.id === id ? { ...ov, isTextOnly: false, isEditing: true } : ov));
  };

  const resetCurrentPageOverlays = () => { if (!pdfDoc) return; setOverlays(prev => prev.filter(ov => ov.page !== currentPage)); };
  const resetAllOverlays = () => { if (!pdfDoc) return; setOverlays([]); };
  const resetAllPagesOverlays = () => { if (!pdfDoc) return; setOverlays([]); setCurrentPage(1); };

  // -------------------------------------------------------------------------
  // 메타데이터 생성/업데이트
  // -------------------------------------------------------------------------
  const generateMetadata = (): MetadataInfo => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');
    return { creationDate: `${y}-${m}-${d} ${hh}:${mm}:${ss}`, user: metadata.user, department: metadata.department };
  };

  const updateMetadata = (newUser?: string, newDepartment?: string) => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');
    const updated: MetadataInfo = { creationDate: `${y}-${m}-${d} ${hh}:${mm}:${ss}`, user: newUser || metadata.user, department: newDepartment || metadata.department };
    setMetadata(updated);
    console.log('메타데이터가 업데이트되었습니다:', updated);
    return updated;
  };

  // -------------------------------------------------------------------------
  // JSON 포맷 생성 / 로깅
  // -------------------------------------------------------------------------
  const generatePageJsonFormat = (pageNumber: number) => {
    if (!pdfDoc) return null;

    const pageOverlays = overlays.filter(ov => ov.page === pageNumber);

    return {
      page: pageNumber,
      width: canvasDims.width,
      height: canvasDims.height,
      isChange: pageOverlays.length > 0 ? 'Y' : 'N',
      components: pageOverlays.map(ov => {
        const base: any = {
          type: ov.type,
          x: Math.round(ov.xPct * canvasDims.width),
          y: Math.round(ov.yPct * canvasDims.height),
          width: Math.round(ov.wPct * canvasDims.width),
          height: Math.round(ov.hPct * canvasDims.height),
          xPct: ov.xPct,
          yPct: ov.yPct,
          wPct: ov.wPct,
          hPct: ov.hPct,
        };
        switch (ov.type) {
          case 'textbox':
            return { ...base, type: 'text', text: ov.content || '텍스트', fontSize: 14, color: '#333333' };
          case 'button':
            return { ...base, text: ov.content || '버튼', backgroundColor: '#f0f0f0', borderColor: '#888888', borderRadius: 4 };
          case 'text':
            return { ...base, text: ov.content || '텍스트', fontSize: 14, color: '#000000' };
          case 'checkbox':
            return { ...base, checked: ov.checked || false, size: Math.min(base.width, base.height) };
          case 'radio':
            return { ...base, checked: ov.checked || false, size: Math.min(base.width, base.height) };
          case 'circleSlash':
            return { ...base, symbol: '🚫', fontSize: 24, color: '#ff0000' };
          default:
            return base;
        }
      }),
    };
  };


  const generateAllPagesJsonFormat = () => {
    if (!pdfDoc) return null;
    const complete = {
      creationDate: metadata.creationDate,
      user: metadata.user,
      department: metadata.department,
      pageTotal: numPages,
      pdfInfo: { totalPages: numPages, canvasWidth: canvasDims.width, canvasHeight: canvasDims.height },
      pages: [] as any[],
    };
    for (let p = 1; p <= numPages; p++) {
      const pageFormat = generatePageJsonFormat(p);
      if (pageFormat) complete.pages.push(pageFormat);
    }
    return complete;
  };

  const logCurrentPageJsonFormat = () => {
    const pageFormat = generatePageJsonFormat(currentPage);
    if (!pageFormat) return;
    const out = { creationDate: metadata.creationDate, user: metadata.user, department: metadata.department, currentPage, pageData: pageFormat };
    console.log(`페이지 ${currentPage} JSON Format (메타데이터 포함, isChange 필드 포함):`, out);
    console.log(`페이지 ${currentPage} 변경 상태: ${pageFormat.isChange === 'Y' ? '변경됨' : '변경 없음'} (${pageFormat.isChange})`);

    // ✅ 좌표 세부 로그(퍼센트+픽셀)
    if (VERBOSE) logCurrentPageOverlayCoords();
  };

  const downloadJsonFormat = () => {
    const all = generateAllPagesJsonFormat();
    if (!all) return;
    const jsonString = JSON.stringify(all, null, 2);
    const blob = new Blob([jsonString], { type: 'application/json' });
    const fileName = `pdf_overlays_format_${new Date().toISOString().split('T')[0]}.json`;
    saveAs(blob, fileName);
  };

  // -------------------------------------------------------------------------
  // 텍스트 안전 변환 (간단 매핑)
  // -------------------------------------------------------------------------
  const convertToSafeText = (text: string): string => {
    if (!text) return '';
    const map: Record<string, string> = { '텍스트': 'Text', '버튼': 'Button', '체크 박스': 'Checkbox', '라디오 버튼': 'Radio', '서클슬래시': 'Circle Slash' };
    let safe = text; Object.keys(map).forEach(k => { safe = safe.replace(new RegExp(k, 'g'), map[k]); });
    if (/[가-힣]/.test(safe)) return 'Text';
    return safe;
  };

  // -------------------------------------------------------------------------
  // 서식화된 PDF 저장(pdf-lib) — JSON 픽셀 좌표 → PDF 좌표 변환
  // -------------------------------------------------------------------------
  const saveFormattedPDF = async () => {
    if (!pdfDoc || !file) { alert('PDF 파일이 로드되지 않았습니다.'); return; }

    const defaultFileName = `formatted_${file.name.replace(/\.pdf$/i, '')}_${new Date().toISOString().split('T')[0]}`;
    const fileName = prompt('서식화된 PDF 파일명을 입력하세요 (확장자 제외):', defaultFileName);
    if (!fileName) return;

    try {
      const arrayBuffer = await file.arrayBuffer();
      const pdfDocLib = await PDFDocument.load(arrayBuffer);
      const helveticaFont = await pdfDocLib.embedFont(StandardFonts.Helvetica);

      const data = generateAllPagesJsonFormat();
      if (!data) return;

      data.pages.forEach((pageData: any) => {
        const pageNum = pageData.page;
        const page = pdfDocLib.getPage(pageNum - 1);
        const pageW = page.getWidth();
        const pageH = page.getHeight();
        const baseW = pageData.width as number; // 해당 페이지 캔버스 폭
        const baseH = pageData.height as number; // 해당 페이지 캔버스 높이

        pageData.components.forEach((comp: any) => {
          const x = (comp.x / baseW) * pageW;
          const y = pageH - (comp.y / baseH) * pageH; // 좌하 원점 변환
          const w = (comp.width / baseW) * pageW;
          const h = (comp.height / baseH) * pageH;

          switch (comp.type) {
            case 'textbox':
            case 'text': {
              page.drawRectangle({ x, y, width: w, height: h, borderColor: rgb(1, 0, 0), borderWidth: 2 });
              const txt = convertToSafeText(comp.text ?? comp.content ?? 'Text');
              page.drawText(txt, { x: x + w * 0.1, y: y + h * 0.2, size: Math.min(12, h * 0.6), font: helveticaFont, color: rgb(0, 0, 0) });
              break;
            }
            case 'button': {
              page.drawRectangle({ x, y, width: w, height: h, borderColor: rgb(1, 0, 0), borderWidth: 2 });
              const label = convertToSafeText(comp.text ?? comp.content ?? 'Button');
              const size = Math.min(12, h * 0.4);
              const textWidth = helveticaFont.widthOfTextAtSize(label, size);
              page.drawText(label, { x: x + (w - textWidth) / 2, y: y + h / 2 + size * 0.3, size, font: helveticaFont, color: rgb(0, 0, 0) });
              break;
            }
            case 'checkbox': {
              const s = Math.min(w, h);
              page.drawRectangle({ x, y, width: s, height: s, borderColor: rgb(1, 0, 0), borderWidth: 2 });
              if (comp.checked) page.drawText('✓', { x: x + s * 0.25, y: y + s * 0.15, size: s * 0.7, font: helveticaFont, color: rgb(0, 0, 0) });
              break;
            }
            case 'radio': {
              const s = Math.min(w, h);
              page.drawCircle({ x: x + s / 2, y: y + s / 2, size: s / 2, borderColor: rgb(1, 0, 0), borderWidth: 2 });
              if (comp.checked) page.drawCircle({ x: x + s / 2, y: y + s / 2, size: s / 3, color: rgb(0, 0, 0) });
              break;
            }
            case 'circleSlash': {
              const size = Math.min(w, h) * 0.6;
              page.drawText('X', { x: x + w / 2 - size * 0.4, y: y + h / 2, size, font: helveticaFont, color: rgb(1, 0, 0) });
              break;
            }
          }
        });
      });

      const formattedPdfBytes = await pdfDocLib.save();
      saveAs(new Blob([formattedPdfBytes], { type: 'application/pdf' }), `${fileName}.pdf`);

      const json = generateAllPagesJsonFormat();
      if (json) saveAs(new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' }), `${fileName}_overlays.json`);

      alert(`서식화된 PDF와 JSON이 저장되었습니다:\n- ${fileName}.pdf\n- ${fileName}_overlays.json`);
    } catch (error) {
      console.error('PDF 서식화 중 오류:', error);
      alert('PDF 서식화 중 오류가 발생했습니다.');
    }
  };

  // -------------------------------------------------------------------------
  // 렌더링용 오버레이 DOM
  // -------------------------------------------------------------------------
  const renderOverlayContent = (ov: OverlayItem) => {
    if (ov.type === 'textbox' && ov.isTextOnly) {
      return (
        <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 4, fontSize: '14px', color: '#333', cursor: 'pointer', userSelect: 'none' }} onDoubleClick={() => handleTextDoubleClick(ov.id)} title="더블클릭하여 편집">{ov.content || '텍스트'}</div>
      );
    }
    if (ov.type === 'textbox' && ov.isEditing) {
      return (
        <input type="text" defaultValue={ov.content || ''} style={{ width: '100%', height: '100%', border: 'none', outline: 'none', padding: '4px', fontSize: '14px', textAlign: 'center' }} autoFocus onBlur={e => handleTextEditComplete(ov.id, e.target.value)} onKeyDown={e => { if (e.key === 'Enter') handleTextEditComplete(ov.id, (e.currentTarget as HTMLInputElement).value); }} />
      );
    }
    switch (ov.type) {
      case 'textbox':
        return (
          <div style={{ width: '100%', height: '100%', background: 'rgba(255,255,255,0.9)', border: '1px dashed #555', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 4, cursor: 'pointer' }} onClick={() => toggleEditMode(ov.id)} title="클릭하여 편집">{ov.content}</div>
        );
      case 'button':
        return (<button style={{ width: '100%', height: '100%', background: '#f0f0f0', border: '1px solid #888', borderRadius: 4 }}>{ov.content || '버튼'}</button>);
      case 'text':
        return (<div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14 }}>{ov.content}</div>);
      case 'checkbox':
        return (
          <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <input type="checkbox" checked={ov.checked || false} onChange={e => handleCheckboxChange(ov.id, e.target.checked)} style={{ width: '80%', height: '80%', cursor: 'pointer', accentColor: '#3498db' }} />
          </div>
        );
      case 'radio':
        return (
          <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <input type="radio" checked={ov.checked || false} onChange={e => handleRadioChange(ov.id, e.target.checked)} style={{ width: '80%', height: '80%', cursor: 'pointer', accentColor: '#3498db' }} />
          </div>
        );
      case 'circleSlash':
        return (<div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 24 }}>{ov.content || '🚫'}</div>);
      default:
        return <div>{ov.id}</div>;
    }
  };

  // -------------------------------------------------------------------------
  // 네비게이션
  // -------------------------------------------------------------------------
  const handlePrev = () => setCurrentPage(prev => Math.max(prev - 1, 1));
  const handleNext = () => { if (!pdfDoc) return; setCurrentPage(prev => Math.min(prev + 1, pdfDoc.numPages)); };
  const handleSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => setCurrentPage(Number(e.target.value));

  // -------------------------------------------------------------------------
  // 렌더링
  // -------------------------------------------------------------------------
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', width: '100%' }}>
      {/* Header: 메뉴/버튼 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '8px', borderBottom: '1px solid #e0e0e0', flexShrink: 0, position: 'relative' }}>
        <button onClick={() => setMenuOpen(open => !open)} style={{ padding: '4px 8px' }}>≡</button>
        {menuOpen && (
          <div style={{ position: 'absolute', top: '100%', left: 0, background: '#ffffff', border: '1px solid #e0e0e0', boxShadow: '0 2px 6px rgba(0,0,0,0.1)', zIndex: 1000, minWidth: '160px' }}>
            <button onClick={() => { setMenuOpen(false); fileInputRef.current?.click(); }} style={{ display: 'block', width: '100%', padding: '8px 12px', textAlign: 'left', background: 'none', border: 'none', cursor: 'pointer' }}>PDF 가져오기</button>
            <button onClick={saveFormattedPDF} disabled={!pdfDoc || overlays.length === 0} style={{ display: 'block', width: '100%', padding: '8px 12px', textAlign: 'left', background: 'none', border: 'none', cursor: 'pointer', opacity: !pdfDoc || overlays.length === 0 ? 0.5 : 1 }}>PDF 서식화</button>
            <button onClick={downloadJsonFormat} disabled={!pdfDoc || overlays.length === 0} style={{ display: 'block', width: '100%', padding: '8px 12px', textAlign: 'left', background: 'none', border: 'none', cursor: 'pointer', opacity: !pdfDoc || overlays.length === 0 ? 0.5 : 1 }}>JSON 다운로드</button>
            <button onClick={logCurrentPageJsonFormat} disabled={!pdfDoc || overlays.filter(ov => ov.page === currentPage).length === 0} style={{ display: 'block', width: '100%', padding: '8px 12px', textAlign: 'left', background: 'none', border: 'none', cursor: 'pointer', opacity: !pdfDoc || overlays.filter(ov => ov.page === currentPage).length === 0 ? 0.5 : 1 }}>현재 페이지 JSON 로그</button>
            <button onClick={() => { const newUser = prompt('사용자 ID 또는 권한 식별자를 입력하세요:', metadata.user) || undefined; const newDept = prompt('부서구분을 입력하세요:', metadata.department) || undefined; if (newUser || newDept) updateMetadata(newUser, newDept); }} disabled={!pdfDoc} style={{ display: 'block', width: '100%', padding: '8px 12px', textAlign: 'left', background: 'none', border: 'none', cursor: 'pointer', opacity: !pdfDoc ? 0.5 : 1 }} title="메타데이터 정보 수정 (사용자, 부서구분) - JSON에 즉시 반영">메타데이터 수정</button>
            <div style={{ padding: '8px 12px', fontSize: 12, color: '#666', borderTop: '1px solid #e0e0e0', backgroundColor: '#f9f9f9' }}>💡 CMaps는 <code>public/pdfjs/cmaps/</code> 에 배치되어 있어야 CJK 문자가 정확히 렌더링됩니다.</div>
          </div>
        )}

        {/* 오버레이 생성 */}
        <button onClick={() => addOverlay('textbox')} disabled={!pdfDoc}>텍스트박스</button>
        <button onClick={() => addOverlay('button')} disabled={!pdfDoc}>버튼</button>
        <button onClick={() => addOverlay('text')} disabled={!pdfDoc}>텍스트</button>
        <button onClick={() => addOverlay('checkbox')} disabled={!pdfDoc}>체크박스</button>
        <button onClick={() => addOverlay('radio')} disabled={!pdfDoc}>라디오</button>
        <button onClick={() => addOverlay('circleSlash')} disabled={!pdfDoc}>서클슬래시</button>

        {/* 초기화 */}
        <div style={{ width: '1px', height: '24px', backgroundColor: '#e0e0e0', margin: '0 8px' }} />
        <button onClick={resetCurrentPageOverlays} disabled={!pdfDoc || overlays.filter(ov => ov.page === currentPage).length === 0} style={{ backgroundColor: '#ff6b6b', color: 'white', border: 'none', borderRadius: '4px', padding: '4px 8px', fontSize: '12px' }}>현재 페이지 초기화</button>
        <button onClick={resetAllOverlays} disabled={!pdfDoc || overlays.length === 0} style={{ backgroundColor: '#ff4757', color: 'white', border: 'none', borderRadius: '4px', padding: '4px 8px', fontSize: '12px' }}>전체 초기화</button>
        <div style={{ width: '1px', height: '24px', backgroundColor: '#e0e0e0', margin: '0 8px' }} />
        <button onClick={resetAllPagesOverlays} disabled={!pdfDoc || overlays.length === 0} style={{ backgroundColor: '#2c3e50', color: 'white', border: 'none', borderRadius: '4px', padding: '4px 8px', fontSize: '12px', fontWeight: 'bold' }}>전체 Reset</button>
      </div>

      {/* 숨겨진 파일 입력 */}
      <input ref={fileInputRef} type="file" accept="application/pdf" style={{ display: 'none' }} onChange={e => { const newFile = e.target.files ? e.target.files[0] : null; setFile(newFile); }} />

      {/* Main: 바깥 래퍼 + 내부 좌표 래퍼 */}
      <div ref={mainRef} style={{ flexGrow: 1, display: 'flex', justifyContent: 'center', alignItems: 'flex-start', overflow: 'auto', backgroundColor: '#f5f5f5', padding: '20px' }}>
        {pdfDoc && (
          <div style={{ padding: 10, border: '2px solid #e0e0e0', borderRadius: '8px', boxShadow: '0 4px 12px rgba(0,0,0,0.1)', background: '#ffffff' }}>
            <div style={{ position: 'relative', width: canvasDims.width, height: canvasDims.height }}>
              <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block', backgroundColor: '#ffffff' }} />
              <div style={{ position: 'absolute', inset: 0 }}>
                {overlays.filter(ov => ov.page === currentPage).map(ov => (
                  <Rnd
                    key={ov.id}
                    size={{ width: ov.wPct * canvasDims.width, height: ov.hPct * canvasDims.height }}
                    position={{ x: ov.xPct * canvasDims.width, y: ov.yPct * canvasDims.height }}
                    bounds="parent"
                    onDragStop={(_e, d) => {
                      const newX = d.x / canvasDims.width;
                      const newY = d.y / canvasDims.height;

                      if (VERBOSE) {
                        console.log('[DRAG]', ov.id, {
                          pct: { x: newX, y: newY, w: ov.wPct, h: ov.hPct },
                          px:  {
                            x: Math.round(newX * canvasDims.width),
                            y: Math.round(newY * canvasDims.height),
                            w: Math.round(ov.wPct * canvasDims.width),
                            h: Math.round(ov.hPct * canvasDims.height),
                          },
                        });
                      }

                      updateOverlayPosition(ov.id, newX, newY);
                    }}

                    onResizeStop={(_e, _dir, ref, _delta, position) => {
                      const newX = position.x / canvasDims.width;
                      const newY = position.y / canvasDims.height;
                      const newW = ref.offsetWidth / canvasDims.width;
                      const newH = ref.offsetHeight / canvasDims.height;

                      if (VERBOSE) {
                        console.log('[RESIZE]', ov.id, {
                          pct: { x: newX, y: newY, w: newW, h: newH },
                          px:  {
                            x: Math.round(newX * canvasDims.width),
                            y: Math.round(newY * canvasDims.height),
                            w: Math.round(newW * canvasDims.width),
                            h: Math.round(newH * canvasDims.height),
                          },
                        });
                      }

                      updateOverlaySizeAndPosition(ov.id, newX, newY, newW, newH);
                    }}

                    style={{ border: ov.isTextOnly ? 'none' : '1px dashed #333', backgroundColor: ov.isTextOnly ? 'transparent' : 'rgba(255,255,0,0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}
                    disableDragging={ov.isTextOnly}
                    // disableResizing={ov.isTextOnly}
                    enableResizing={!ov.isTextOnly}
                  >
                    {/* 체크/라디오 핸들러에서 로그가 찍힙니다 */}
                    {renderOverlayContent(ov)}
                  </Rnd>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Footer: 페이지 네비게이션 */}
      {pdfDoc && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '8px', borderTop: '1px solid #e0e0e0', flexShrink: 0 }}>
          <button onClick={handlePrev} disabled={currentPage <= 1}>이전 페이지</button>
          <span style={{ minWidth: '60px', textAlign: 'center' }}>{currentPage} / {numPages}</span>
          <button onClick={handleNext} disabled={currentPage >= numPages}>다음 페이지</button>
          <input type="range" min={1} max={numPages} value={currentPage} onChange={handleSliderChange} style={{ flexGrow: 1 }} />
        </div>
      )}
    </div>
  );
}
