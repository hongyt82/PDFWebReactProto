import { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/pdf';
import workerSrc from 'pdfjs-dist/build/pdf.worker.mjs?url';
import { saveAs } from 'file-saver';

// ===== Types =====
type RenderTaskType = { promise: Promise<unknown>; cancel: () => void };

type OverlayType = 'circleslash' | 'textbox' | 'checkbox' | 'calendar' | 'signature';
interface OverlayItem {
  uid: string;
  id: string;
  type: OverlayType;
  xPct: number; yPct: number; wPct: number; hPct: number;
  page: number; // 1-based
  value: string;
}

const isSquareType = (t: OverlayType) => t === 'checkbox' || t === 'circleslash';
const FIXED_W = 720;
const FIXED_H = 1020;

export default function PDFViewer() {
  // ===== PDF state =====
  const [file, setFile] = useState<File | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderTaskRef = useRef<RenderTaskType | null>(null);

  // JSON meta + page size from form JSON
  const [meta, setMeta] = useState<{ creationDate: string; user: string; department: string }>({
    creationDate: '', user: '', department: ''
  });
  const [jsonPageSize, setJsonPageSize] = useState<{ width: number; height: number }>({ width: FIXED_W, height: FIXED_H });

  const [overlays, setOverlays] = useState<OverlayItem[]>([]);

  // worker
  useEffect(() => { (pdfjsLib as any).GlobalWorkerOptions.workerSrc = workerSrc; }, []);

  // load pdf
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
        // 에디터와 동일 UX: 자동 팝업 없음(필요 시 버튼으로 JSON 로드)
      };
      try { await tryLoad(true); } catch { await tryLoad(false); }
    };
    reader.readAsArrayBuffer(file);
  }, [file]);

  // render current page (fixed 720x1020 + DPR)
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
      canvas.style.width = `${FIXED_W}px`;
      canvas.style.height = `${FIXED_H}px`;
      canvas.width = Math.floor(FIXED_W * dpr);
      canvas.height = Math.floor(FIXED_H * dpr);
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

  // ===== JSON load =====
  const jsonFileInputRef = useRef<HTMLInputElement | null>(null);
  const pdfFileInputRef = useRef<HTMLInputElement | null>(null);

  const triggerOpenPdf = () => pdfFileInputRef.current?.click();
  const triggerOpenJson = () => jsonFileInputRef.current?.click();

  const onPickJson: React.ChangeEventHandler<HTMLInputElement> = async (e) => {
    const jf = e.currentTarget.files?.[0];
    // allow re-pick of same file
    e.currentTarget.value = '';
    if (!jf) return;
    try {
      const txt = await jf.text();
      const obj = JSON.parse(txt);
      if (!Array.isArray(obj?.pages)) { alert('올바른 JSON 포맷이 아닙니다.'); return; }
      const creationDate = String(obj.creationDate || '');
      const user = String(obj.user || '');
      const department = String(obj.department || '');
      setMeta({ creationDate, user, department });
      const w = Number(obj.pdfInfo?.canvasWidth) || Number(obj.pages?.[0]?.width) || FIXED_W;
      const h = Number(obj.pdfInfo?.canvasHeight) || Number(obj.pages?.[0]?.height) || FIXED_H;
      setJsonPageSize({ width: w, height: h });

      const restored: OverlayItem[] = [];
      obj.pages.forEach((pg: any) => {
        const W: number = Number(pg.width) || w;
        const H: number = Number(pg.height) || h;
        (pg.components || []).forEach((c: any) => {
          const xPct = (c.xPct ?? c.x / W);
          const yPct = (c.yPct ?? c.y / H);
          const wPct = (c.wPct ?? c.width / W);
          const hPct = (c.hPct ?? c.height / H);
          restored.push({
            uid: `${c.type}-${Date.now()}-${Math.random()}`,
            id: String(c.id),
            type: c.type as OverlayType,
            xPct: Math.max(0, Math.min(1, xPct)),
            yPct: Math.max(0, Math.min(1, yPct)),
            wPct: Math.max(0.01, Math.min(1, wPct)),
            hPct: Math.max(0.01, Math.min(1, hPct)),
            page: Number(pg.page) || 1,
            value: typeof c.value === 'string' ? c.value : '',
          });
        });
      });
      setOverlays(restored);
      setCurrentPage(1);
    } catch (err) {
      console.error(err);
      alert('JSON 로드 중 오류가 발생했습니다.');
    }
  };

  // ===== value handlers =====
  const setCheckbox = (uid: string, checked: boolean) => {
    const v = checked ? 'y' : 'n';
    setOverlays(prev => prev.map(o => o.uid === uid ? { ...o, value: v } : o));
  };
  const cycleCircle = (uid: string) => {
    setOverlays(prev => prev.map(o => {
      if (o.uid !== uid) return o;
      const order = ['', '◯', '⌀', 'N/A'];
      const idx = order.indexOf(o.value);
      const next = order[(idx + 1 + order.length) % order.length];
      return { ...o, value: next };
    }));
  };
  const setText = (uid: string, text: string) => setOverlays(prev => prev.map(o => o.uid === uid ? { ...o, value: text } : o));
  const setDate = (uid: string, date: string) => setOverlays(prev => prev.map(o => o.uid === uid ? { ...o, value: date } : o));
  const setSignature = (uid: string) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = (e) => {
      const f = (e.currentTarget as HTMLInputElement).files?.[0]; if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || '');
        setOverlays(prev => prev.map(o => o.uid === uid ? { ...o, value: dataUrl } : o));
      };
      reader.readAsDataURL(f);
    };
    input.click();
  };

  // ===== save JSON with values =====
  const buildFilledJson = () => {
    if (!pdfDoc) return null;
    // refresh creationDate
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');
    const creationDate = `${y}-${m}-${d} ${hh}:${mm}:${ss}`;

    const out: any = {
      creationDate,
      user: meta.user,
      department: meta.department,
      pdfInfo: { totalPages: numPages, canvasWidth: jsonPageSize.width, canvasHeight: jsonPageSize.height },
      pages: [] as any[],
    };

    for (let p = 1; p <= numPages; p++) {
      const items = overlays.filter(o => o.page === p);
      out.pages.push({
        page: p,
        width: jsonPageSize.width,
        height: jsonPageSize.height,
        isChange: items.length > 0 ? 'Y' : 'N',
        components: items.map(o => ({
          id: o.id,
          type: o.type,
          x: Math.round(o.xPct * jsonPageSize.width),
          y: Math.round(o.yPct * jsonPageSize.height),
          width: Math.round(o.wPct * jsonPageSize.width),
          height: Math.round(o.hPct * jsonPageSize.height),
          value: String(o.value || ''),
        })),
      });
    }
    return out;
  };

  const saveJsonWithValues = () => {
    const data = buildFilledJson();
    if (!data) return;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    saveAs(blob, `filled_${new Date().toISOString().slice(0,10)}.json`);
  };
  const saveJsonWithValuesAs = () => {
    const data = buildFilledJson();
    if (!data) return;
    const today = new Date().toISOString().slice(0,10);
    const defBase = `filled_${today}`;
    const input = prompt('저장할 파일명을 입력하세요 (확장자 없이 또는 .json 포함):', defBase);
    if (input === null) return;
    const safe = input.trim().replace(/[\\/\?%*:|"<>]/g, '_');
    const name = safe.toLowerCase().endsWith('.json') ? safe : `${safe}.json`;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    saveAs(blob, name);
  };

  // ===== toolbar styles (에디터와 동일 톤) =====
  const tb = {
    root: {
      display: 'flex', alignItems: 'center', gap: 8, padding: 8,
      borderBottom: '1px solid #e0e0e0', background: '#fafafa'
    },
    group: { display: 'flex', alignItems: 'center', gap: 6 },
    sep: { width: 1, height: 24, background: '#e0e0e0' },
    btn: {
      padding: '6px 10px', border: '1px solid #ddd', background: '#fff',
      borderRadius: 6, cursor: 'pointer', fontSize: 13
    } as React.CSSProperties,
    primary: { background: '#2563eb', color: '#fff', border: '1px solid #1d4ed8' },
    label: { fontSize: 12, color: '#666', marginRight: 4 },
    filler: { marginLeft: 'auto', fontSize: 12, color: '#666' }
  } as const;

  const pdfInputAccept = 'application/pdf,.pdf';
  const jsonInputAccept = '.json,application/json';

  const getRndSize = (ov: OverlayItem) => {
    const w = ov.wPct * FIXED_W; const h = ov.hPct * FIXED_H;
    if (isSquareType(ov.type)) { const s = Math.min(w, h); return { width: s, height: s }; }
    return { width: w, height: h };
  };

  const renderOverlay = (ov: OverlayItem) => {
    switch (ov.type) {
      case 'textbox':
        return (
          <input
            type="text"
            value={ov.value}
            onChange={(e) => setText(ov.uid, (e.currentTarget as HTMLInputElement).value)}
            style={{ width: '96%', height: '80%', border: '1px solid #aaa', borderRadius: 4, padding: '0 6px' }}
          />
        );
      case 'checkbox': {
        const checked = (ov.value || '').toLowerCase() === 'y';
        return (
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => { const v = (e.currentTarget as HTMLInputElement).checked; setCheckbox(ov.uid, v); }}
            style={{ width: '80%', height: '80%', cursor: 'pointer' }}
          />
        );
      }
      case 'circleslash':
        return (
          <button onClick={() => cycleCircle(ov.uid)} title="클릭할 때마다 '', ◯, ⌀, N/A 순환" style={{ padding: '2px 6px' }}>
            {ov.value || '공란'}
          </button>
        );
      case 'calendar':
        return (
          <input
            type="date"
            value={ov.value}
            onChange={(e) => setDate(ov.uid, (e.currentTarget as HTMLInputElement).value)}
            style={{ width: '96%', height: '80%' }}
          />
        );
      case 'signature':
        return (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {ov.value?.startsWith('data:image/') ? (
              <img src={ov.value} style={{ maxWidth: '70%', maxHeight: '70%' }} />
            ) : (
              <span style={{ fontSize: 12, color: '#666' }}>서명 없음</span>
            )}
            <button onClick={() => setSignature(ov.uid)} style={{ fontSize: 12 }}>업로드</button>
          </div>
        );
      default:
        return <div />;
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      {/* ===== Toolbar ===== */}
      <div style={tb.root as React.CSSProperties}>
        {/* 파일 그룹 */}
        <div style={tb.group as React.CSSProperties}>
          <span style={tb.label}>파일</span>
          <button style={tb.btn} onClick={triggerOpenPdf}>PDF 열기</button>
          <input ref={pdfFileInputRef} type="file" accept={pdfInputAccept} style={{ display: 'none' }}
                 onChange={(e) => { const f = e.currentTarget.files?.[0] ?? null; (e.currentTarget as HTMLInputElement).value=''; setFile(f); setOverlays([]); }} />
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
          <button style={tb.btn} onClick={saveJsonWithValuesAs} disabled={!pdfDoc || overlays.length === 0}>다른 이름으로</button>
        </div>

        <div style={tb.filler}>체크박스: y/n · 서클앤슬래시: '', ◯, ⌀, N/A 순환</div>
      </div>

      {/* ===== Main ===== */}
      <div style={{ flex: 1, display: 'flex', justifyContent: 'center', alignItems: 'flex-start', background: '#f5f5f5', padding: 16, overflow: 'auto' }}>
        {pdfDoc && (
          <div style={{ position: 'relative', width: FIXED_W, height: FIXED_H, background: '#fff', boxShadow: '0 4px 12px rgba(0,0,0,0.1)', borderRadius: 8, border: '1px solid #e0e0e0' }}>
            <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block', borderRadius: 8 }} />
            <div style={{ position: 'absolute', inset: 0 }}>
              {overlays.filter(o => o.page === currentPage).map(ov => {
                const size = getRndSize(ov);
                return (
                  <div key={ov.uid}
                       style={{ position: 'absolute', left: ov.xPct * FIXED_W, top: ov.yPct * FIXED_H, width: size.width, height: size.height, display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px dashed #888', background: 'rgba(255,255,255,0.3)' }}>
                    {renderOverlay(ov)}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* ===== Footer / Pager ===== */}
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