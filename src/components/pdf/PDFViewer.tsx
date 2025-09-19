import { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/pdf';
import { Rnd } from 'react-rnd';
import workerSrc from 'pdfjs-dist/build/pdf.worker.mjs?url';

/**
 * PdfViewer (Vite / Offline-Ready, 로컬 CMAP + 라이브러리 워커 + JSON 자동 복원)
 * ---------------------------------------------------------------------------
 * 단일 페이지 PDF 뷰어. 캔버스에 한 페이지씩 렌더링하고, 간단한 오버레이 박스를
 * 배치/편집할 수 있습니다. 또한 PDF 로드 직후 이전에 저장한 JSON 오버레이를
 * 자동/수동으로 복원할 수 있습니다.
 *
 * ✅ 오프라인(인터넷 단절) 환경 대응
 *   - pdf.js 워커: 라이브러리 파일을 ?url 로 가져와 사용 (node_modules → URL 문자열)
 *   - CMaps: public/pdfjs/cmaps/ 에 두고 절대경로 '/pdfjs/cmaps/' 로 로드 (CJK 폰트 렌더)
 *
 * ✅ 좌표 일관성
 *   - 실제 캔버스 렌더 픽셀 크기를 오버레이 기준 크기로 사용
 *   - 오버레이 부모에는 padding/border를 두지 않고, 장식은 바깥 래퍼에 적용
 *
 * ✅ React 경고 제거
 *   - react-rnd 의 리사이즈 제어는 enableResizing 사용 (disableResizing 제거)
 *
 * ✅ JSON 오버레이 복원
 *   - PDF 로드 후 자동으로 매칭 JSON 파일 선택 유도 (base_overlays.json)
 *   - 메뉴에서 수동 복원 버튼 제공
 */

// ---------------------------------------------------------------------------
// 타입 정의
// ---------------------------------------------------------------------------

type RenderTaskType = { promise: Promise<unknown>; cancel: () => void };

type OverlayType = 'textbox' | 'button' | 'text' | 'checkbox' | 'radio' | 'circleSlash';

interface OverlayItem {
  id: string;
  type: OverlayType;
  xPct: number; // 0~1 (좌상단 x 비율)
  yPct: number; // 0~1 (좌상단 y 비율)
  wPct: number; // 0~1 (폭 비율)
  hPct: number; // 0~1 (높이 비율)
  page: number; // 1-based 페이지 번호
  content?: string;
  isEditing?: boolean;  // 편집 중 여부
  isTextOnly?: boolean; // 텍스트만 표시(드래그/리사이즈 비활성)
  checked?: boolean;    // 체크박스/라디오 상태
}

// JSON 복원용 타입
interface RestoredOverlayItem {
  type: OverlayType;
  x: number; y: number; width: number; height: number;
  content?: string; checked?: boolean;
  xPct?: number; yPct?: number; wPct?: number; hPct?: number;
}

export default function PdfViewer() {
  // -------------------------------------------------------------------------
  // 상태 & ref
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

  // -------------------------------------------------------------------------
  // 워커 설정 (?url import → URL 문자열)
  // -------------------------------------------------------------------------
  useEffect(() => {
    (pdfjsLib as any).GlobalWorkerOptions.workerSrc = workerSrc;
  }, []);

  // -------------------------------------------------------------------------
  // 파일 선택 → PDF 로드 (CMaps: '/pdfjs/cmaps/' 절대 경로)
  //   - 로드 성공 후 JSON 자동 복원 안내 실행
  // -------------------------------------------------------------------------
  useEffect(() => {
    if (!file) { setPdfDoc(null); setNumPages(0); setCurrentPage(1); return; }

    const reader = new FileReader();
    reader.onload = async () => {
      const arrayBuffer = reader.result as ArrayBuffer;

      // 우선 CMAP 포함 로드 시도
      try {
        const loadingTask = (pdfjsLib as any).getDocument({
          data: arrayBuffer,
          cMapUrl: '/pdfjs/cmaps/',
          cMapPacked: true,
        });
        const doc: PDFDocumentProxy = await loadingTask.promise;
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setCurrentPage(1);
        // PDF 로드 성공 후 자동 JSON 복원 안내
        setTimeout(() => { if (file) void autoLoadJsonFile(file); }, 300);
      } catch (err) {
        console.error('[viewer] CMAP 포함 로드 실패, CMAP 없이 재시도:', err);
        try {
          const doc: PDFDocumentProxy = await (pdfjsLib as any).getDocument({ data: arrayBuffer }).promise;
          setPdfDoc(doc);
          setNumPages(doc.numPages);
          setCurrentPage(1);
          setTimeout(() => { if (file) void autoLoadJsonFile(file); }, 300);
        } catch (err2) {
          console.error('[viewer] PDF 로드 실패:', err2);
          alert('PDF 로드에 실패했습니다. 콘솔 로그를 확인해주세요.');
        }
      }
    };

    reader.readAsArrayBuffer(file);
  }, [file]);

  // -------------------------------------------------------------------------
  // 현재 페이지 렌더 (캔버스 렌더 크기 = 오버레이 기준 크기)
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
      const targetWidth = 720; // 렌더 목표 폭(예시)
      const scale = targetWidth / baseViewport.width;
      const viewport = page.getViewport({ scale });

      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);

      setCanvasDims({ width: canvas.width, height: canvas.height });

      const params = { canvasContext: ctx as any, viewport } as any; // 타입 경고 회피용 캐스팅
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
  // 오버레이 조작
  // -------------------------------------------------------------------------
  const addOverlay = (type: OverlayType) => {
    if (!pdfDoc) return;
    const defaults: Record<OverlayType, { wPct: number; hPct: number; content?: string }> = {
      textbox:     { wPct: 0.4, hPct: 0.15, content: '텍스트박스' },
      button:      { wPct: 0.3, hPct: 0.10, content: '버튼' },
      text:        { wPct: 0.3, hPct: 0.10, content: '텍스트' },
      checkbox:    { wPct: 0.08, hPct: 0.08, content: '체크 박스' },
      radio:       { wPct: 0.08, hPct: 0.08, content: '라디오 버튼' },
      circleSlash: { wPct: 0.12, hPct: 0.12, content: '🚫' },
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

  const toggleEditMode = (id: string) => {
    setOverlays(prev => prev.map(ov => ov.id === id ? { ...ov, isEditing: !ov.isEditing } : ov));
  };

  const handleTextEditComplete = (id: string, newContent: string) => {
    setOverlays(prev => prev.map(ov => ov.id === id ? { ...ov, content: newContent, isEditing: false, isTextOnly: true } : ov));
  };

  const handleTextDoubleClick = (id: string) => {
    setOverlays(prev => prev.map(ov => ov.id === id ? { ...ov, isTextOnly: false, isEditing: true } : ov));
  };

  // 체크/라디오 핸들러 (간단 버전)
  const handleCheckboxChange = (id: string, checked: boolean) => {
    setOverlays(prev => prev.map(ov => ov.id === id ? { ...ov, checked } : ov));
  };
  const handleRadioChange = (id: string, checked: boolean, page: number) => {
    setOverlays(prev => prev.map(ov => {
      if (ov.id === id) return { ...ov, checked };
      if (ov.type === 'radio' && ov.page === page && checked) return { ...ov, checked: false };
      return ov;
    }));
  };

  // -------------------------------------------------------------------------
  // JSON 오버레이 복원 (자동/수동)
  // -------------------------------------------------------------------------
  const loadOverlaysFromJsonFile = async (jsonFile: File) => {
    try {
      const text = await jsonFile.text();
      const data = JSON.parse(text);
      if (!Array.isArray(data?.pages)) {
        alert('올바른 JSON Format 파일이 아닙니다.');
        return;
      }
      const restored: OverlayItem[] = [];
      data.pages.forEach((pageData: any) => {
        if (!Array.isArray(pageData?.components)) return;
        const W = pageData.width ?? canvasDims.width;
        const H = pageData.height ?? canvasDims.height;
        pageData.components.forEach((c: RestoredOverlayItem) => {
          const xPct = c.xPct ?? (c.x / W);
          const yPct = c.yPct ?? (c.y / H);
          const wPct = c.wPct ?? (c.width / W);
          const hPct = c.hPct ?? (c.height / H);
          restored.push({
            id: `${c.type}-${Date.now()}-${Math.random()}`,
            type: c.type,
            xPct: Math.max(0, Math.min(1, xPct)),
            yPct: Math.max(0, Math.min(1, yPct)),
            wPct: Math.max(0.01, Math.min(1, wPct)),
            hPct: Math.max(0.01, Math.min(1, hPct)),
            page: (pageData.page as number) ?? 1,
            content: (c as any).text ?? c.content,
            isEditing: false,
            isTextOnly: true,
            checked: c.checked ?? false,
          });
        });
      });
      setOverlays(restored);
      alert(`오버레이 ${restored.length}개가 복원되었습니다.`);
    } catch (e) {
      console.error('JSON 파일 로드 오류:', e);
      alert('JSON 파일 로드 중 오류가 발생했습니다.');
    }
  };

  const loadOverlaysFromJson = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = async (e) => {
      const jf = (e.target as HTMLInputElement).files?.[0];
      if (jf) await loadOverlaysFromJsonFile(jf);
    };
    input.click();
  };

  const autoLoadJsonFile = async (pdfFile: File) => {
    try {
      const base = pdfFile.name.replace(/\.pdf$/i, '');
      const jsonFileName = `${base}_overlays.json`;
      const should = confirm(
        `PDF "${pdfFile.name}"이 로드되었습니다.\n\n` +
        `오버레이를 복원하시겠습니까?\n` +
        `JSON 파일명 예시: ${jsonFileName}\n\n` +
        `확인을 누르면 JSON 파일 선택 창이 열립니다.`
      );
      if (!should) return;
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json';
      input.onchange = async (e) => {
        const jf = (e.target as HTMLInputElement).files?.[0];
        if (!jf) return;
        if (jf.name.includes(base) && jf.name.includes('_overlays.json')) {
          await loadOverlaysFromJsonFile(jf);
        } else {
          alert(`PDF 파일과 매칭되는 JSON 파일을 선택해주세요.\n예상: ${jsonFileName}\n선택: ${jf.name}`);
        }
      };
      input.click();
    } catch (e) {
      console.error('자동 JSON 로드 오류:', e);
    }
  };

  // -------------------------------------------------------------------------
  // 네비게이션
  // -------------------------------------------------------------------------
  const handlePrev = () => setCurrentPage(prev => Math.max(prev - 1, 1));
  const handleNext = () => { if (!pdfDoc) return; setCurrentPage(prev => Math.min(prev + 1, pdfDoc.numPages)); };
  const handleSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => setCurrentPage(Number(e.target.value));

  // -------------------------------------------------------------------------
  // 렌더링용 오버레이 DOM
  // -------------------------------------------------------------------------
  const renderOverlayContent = (ov: OverlayItem) => {
    if (ov.type === 'textbox' && ov.isTextOnly) {
      return (
        <div
          style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 4, fontSize: '14px', color: '#333', cursor: 'pointer', userSelect: 'none' }}
          onDoubleClick={() => handleTextDoubleClick(ov.id)}
          title="더블클릭하여 편집"
        >
          {ov.content || '텍스트'}
        </div>
      );
    }
    if (ov.type === 'textbox' && ov.isEditing) {
      return (
        <input
          type="text"
          defaultValue={ov.content || ''}
          style={{ width: '100%', height: '100%', border: 'none', outline: 'none', padding: '4px', fontSize: '14px', textAlign: 'center' }}
          autoFocus
          onBlur={(e) => handleTextEditComplete(ov.id, e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') handleTextEditComplete(ov.id, (e.currentTarget as HTMLInputElement).value); }}
        />
      );
    }

    switch (ov.type) {
      case 'textbox':
        return (
          <div
            style={{ width: '100%', height: '100%', background: 'rgba(255,255,255,0.9)', border: '1px dashed #555', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 4, cursor: 'pointer' }}
            onClick={() => toggleEditMode(ov.id)}
            title="클릭하여 편집"
          >
            {ov.content}
          </div>
        );
      case 'button':
        return (
          <button style={{ width: '100%', height: '100%', background: '#f0f0f0', border: '1px solid #888', borderRadius: 4 }}>
            {ov.content || '버튼'}
          </button>
        );
      case 'text':
        return (
          <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14 }}>
            {ov.content}
          </div>
        );
      case 'checkbox':
        return (
          <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <input
              type="checkbox"
              checked={ov.checked || false}
              onChange={(e) => handleCheckboxChange(ov.id, e.currentTarget.checked)}
              style={{ width: '80%', height: '80%', cursor: 'pointer', accentColor: '#3498db' }}
            />
          </div>
        );
      case 'radio':
        return (
          <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <input
              type="radio"
              checked={ov.checked || false}
              onChange={(e) => handleRadioChange(ov.id, e.currentTarget.checked, ov.page)}
              style={{ width: '80%', height: '80%', cursor: 'pointer', accentColor: '#3498db' }}
            />
          </div>
        );
      case 'circleSlash':
        return (
          <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 24 }}>
            {ov.content || '🚫'}
          </div>
        );
      default:
        return <div>{ov.id}</div>;
    }
  };

  // -------------------------------------------------------------------------
  // 렌더링
  // -------------------------------------------------------------------------
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', width: '100%' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 8, borderBottom: '1px solid #e0e0e0', flexShrink: 0, position: 'relative' }}>
        <button onClick={() => setMenuOpen(o => !o)} style={{ padding: '4px 8px' }}>≡</button>
        {menuOpen && (
          <div style={{ position: 'absolute', top: '100%', left: 0, background: '#ffffff', border: '1px solid #e0e0e0', boxShadow: '0 2px 6px rgba(0,0,0,0.1)', zIndex: 1000, minWidth: 160 }}>
            {/* 파일 선택: label + htmlFor (display:none 클릭 이슈 회피) */}
            <label htmlFor="pdf-viewer-file-input" style={{ display: 'block', width: '100%', padding: '8px 12px', textAlign: 'left', cursor: 'pointer' }}>
              PDF 가져오기
            </label>
            <button
              onClick={loadOverlaysFromJson}
              disabled={!pdfDoc}
              style={{ display: 'block', width: '100%', padding: '8px 12px', textAlign: 'left', background: 'none', border: 'none', cursor: 'pointer', opacity: !pdfDoc ? 0.5 : 1 }}
              title="수동으로 JSON 파일을 선택하여 오버레이 복원"
            >
              오버레이 복원 (수동)
            </button>
            <div style={{ padding: '8px 12px', fontSize: 12, color: '#666', borderTop: '1px solid #e0e0e0', backgroundColor: '#f9f9f9' }}>
              💡 PDF 로드 시 자동으로 JSON 파일 선택 창이 열립니다
            </div>
          </div>
        )}

        {/* 오버레이 생성 버튼 */}
        <button onClick={() => addOverlay('textbox')} disabled={!pdfDoc}>텍스트박스</button>
        <button onClick={() => addOverlay('button')} disabled={!pdfDoc}>버튼</button>
        <button onClick={() => addOverlay('text')} disabled={!pdfDoc}>텍스트</button>
        <button onClick={() => addOverlay('checkbox')} disabled={!pdfDoc}>체크박스</button>
        <button onClick={() => addOverlay('radio')} disabled={!pdfDoc}>라디오</button>
        <button onClick={() => addOverlay('circleSlash')} disabled={!pdfDoc}>서클슬래시</button>

        {/* 페이지 전체 편집 모드 끄기/켜기 (간단) */}
        <div style={{ width: 1, height: 24, backgroundColor: '#e0e0e0', margin: '0 8px' }} />
        <button
          onClick={() => {
            setOverlays(prev => prev.map(ov => ov.page === currentPage ? { ...ov, isTextOnly: false, isEditing: false } : ov));
          }}
          disabled={!pdfDoc || overlays.filter(ov => ov.page === currentPage).length === 0}
          style={{ backgroundColor: '#ffc107', color: 'black', border: 'none', borderRadius: 4, padding: '4px 8px', fontSize: 12 }}
        >
          편집 모드
        </button>
      </div>

      {/* 숨겨진 파일 입력 (화면 밖) */}
      <input
        id="pdf-viewer-file-input"
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        style={{ position: 'fixed', left: -9999, width: 1, height: 1, opacity: 0 }}
        onChange={(e) => {
          const newFile = e.currentTarget.files?.[0] ?? null;
          setFile(newFile);
          setMenuOpen(false);
          e.currentTarget.value = '';
        }}
      />

      {/* Main: 바깥 장식 래퍼 + 내부 좌표 래퍼 */}
      <div ref={mainRef} style={{ flexGrow: 1, display: 'flex', justifyContent: 'center', alignItems: 'flex-start', overflow: 'auto', backgroundColor: '#f5f5f5', padding: 20 }}>
        {pdfDoc && (
          <div style={{ padding: 10, border: '2px solid #e0e0e0', borderRadius: 8, boxShadow: '0 4px 12px rgba(0,0,0,0.1)', background: '#fff' }}>
            <div style={{ position: 'relative', width: canvasDims.width, height: canvasDims.height }}>
              <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block', background: '#ffffff' }} />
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
                      updateOverlayPosition(ov.id, newX, newY);
                    }}
                    onResizeStop={(_e, _dir, ref, _delta, position) => {
                      const newX = position.x / canvasDims.width;
                      const newY = position.y / canvasDims.height;
                      const newW = ref.offsetWidth / canvasDims.width;
                      const newH = ref.offsetHeight / canvasDims.height;
                      updateOverlaySizeAndPosition(ov.id, newX, newY, newW, newH);
                    }}
                    style={{
                      border: ov.isTextOnly ? 'none' : '1px dashed #333',
                      backgroundColor: ov.isTextOnly ? 'transparent' : 'rgba(255,255,0,0.2)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      overflow: 'hidden',
                    }}
                    disableDragging={ov.isTextOnly}
                    enableResizing={!ov.isTextOnly}
                  >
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
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 8, borderTop: '1px solid #e0e0e0', flexShrink: 0 }}>
          <button onClick={handlePrev} disabled={currentPage <= 1}>이전 페이지</button>
          <span style={{ minWidth: 60, textAlign: 'center' }}>{currentPage} / {numPages}</span>
          <button onClick={handleNext} disabled={currentPage >= numPages}>다음 페이지</button>
          <input type="range" min={1} max={numPages} value={currentPage} onChange={handleSliderChange} style={{ flexGrow: 1 }} />
        </div>
      )}
    </div>
  );
}
