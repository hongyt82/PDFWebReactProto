import React, { useState, useEffect, useRef } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/pdf';
import {Rnd} from "react-rnd";


/**
 * Type 정의
 */
type RenderTaskType = {
    promise: Promise<unknown>;
    cancel: () => void;
};

// 오버레이 타입 및 상태
type OverlayType = 'textbox' | 'button' | 'text' | 'checkbox' | 'radio' | 'circleSlash';

// JSON Format에서 복원할 오버레이 타입
interface RestoredOverlayItem {
    type: OverlayType;
    x: number;
    y: number;
    width: number;
    height: number;
    content?: string;
    checked?: boolean;
    // 백분율 값 (정확한 복원을 위해)
    xPct?: number;
    yPct?: number;
    wPct?: number;
    hPct?: number;
}

interface OverlayItem {
    id: string;
    type: OverlayType;
    xPct: number;
    yPct: number;
    wPct: number;
    hPct: number;
    page: number;
    content?: string;
    isEditing?: boolean; // 편집 모드 상태 추가
    isTextOnly?: boolean; // 텍스트만 표시할지 여부
    checked?: boolean; // 체크박스/라디오 버튼의 체크 상태
}

/**
 * PdfViewer displays a single page of a loaded PDF and provides controls
 * to navigate between pages. This component is designed to more closely
 * resemble a dedicated PDF viewer: it renders only one page at a time and
 * exposes Previous/Next buttons along with a slider to quickly jump to
 * any page. When a new PDF file is selected, the viewer resets to
 * display the first page. See the PDF.js documentation for details on
 * DocumentInitParameters such as `cMapUrl` and `cMapPacked`, which are
 * required when rendering PDFs containing CJK fonts:contentReference[oaicite:1]{index=1}.
 */
export default function PdfViewer() {
    // 드롭다운 메뉴를 제어하는 상태
    const [menuOpen, setMenuOpen] = useState(false);
    const mainRef   = useRef<HTMLDivElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    // 메뉴 토글 함수
    const toggleMenu = () => {
        setMenuOpen((open) => !open);
    };

    const handleMenuFileSelect = () => {
        setMenuOpen(false);
        fileInputRef.current?.click();
    };

    // PDF 파일과 같은 이름의 JSON 파일을 자동으로 찾아서 오버레이를 복원하는 함수
    const autoLoadJsonFile = async (pdfFile: File) => {
        try {
            // PDF 파일명에서 확장자 제거
            const pdfFileName = pdfFile.name.replace('.pdf', '');
            
            // 같은 이름의 JSON 파일 찾기 시도
            const jsonFileName = `${pdfFileName}_overlays.json`;
            
            // 사용자에게 자동 JSON 파일 로드 안내
            const shouldLoadJson = confirm(
                `PDF 파일 "${pdfFile.name}"이 로드되었습니다.\n\n` +
                `이 PDF와 함께 저장된 오버레이 정보를 복원하시겠습니까?\n\n` +
                `JSON 파일명: ${jsonFileName}\n\n` +
                `확인을 누르면 JSON 파일 선택 창이 열립니다.`
            );
            
            if (shouldLoadJson) {
                // 사용자에게 JSON 파일 선택 요청
                const input = document.createElement('input');
                input.type = 'file';
                input.accept = '.json';
                input.onchange = async (e) => {
                    const target = e.target as HTMLInputElement;
                    const jsonFile = target.files?.[0];
                    if (!jsonFile) return;

                    // JSON 파일명이 예상된 형식과 일치하는지 확인
                    if (jsonFile.name.includes(pdfFileName) && jsonFile.name.includes('_overlays.json')) {
                        await loadOverlaysFromJsonFile(jsonFile);
                    } else {
                        alert(
                            'PDF 파일과 매칭되는 JSON 파일을 선택해주세요.\n\n' +
                            `예상 파일명: ${jsonFileName}\n` +
                            `선택한 파일: ${jsonFile.name}`
                        );
                    }
                };
                
                // 파일 선택 다이얼로그 표시
                input.click();
            }
            
        } catch (error) {
            console.error('자동 JSON 파일 로드 중 오류 발생:', error);
        }
    };

    // JSON 파일에서 오버레이를 복원하는 공통 함수
    const loadOverlaysFromJsonFile = async (jsonFile: File) => {
        try {
            const text = await jsonFile.text();
            const jsonData = JSON.parse(text);
            
            if (jsonData.pages && Array.isArray(jsonData.pages)) {
                const restoredOverlays: OverlayItem[] = [];
                
                jsonData.pages.forEach((pageData: any) => {
                    if (pageData.components && Array.isArray(pageData.components)) {
                        pageData.components.forEach((component: RestoredOverlayItem) => {
                            // 백분율 값이 있으면 우선 사용, 없으면 픽셀 좌표를 백분율로 변환
                            let xPct, yPct, wPct, hPct;
                            
                            if (component.xPct !== undefined && component.yPct !== undefined && 
                                component.wPct !== undefined && component.hPct !== undefined) {
                                // 백분율 값이 저장되어 있는 경우
                                xPct = component.xPct;
                                yPct = component.yPct;
                                wPct = component.wPct;
                                hPct = component.hPct;
                            } else {
                                // 백분율 값이 없는 경우 픽셀 좌표를 백분율로 변환
                                xPct = component.x / pageData.width;
                                yPct = component.y / pageData.height;
                                wPct = component.width / pageData.width;
                                hPct = component.height / pageData.height;
                            }
                            
                            const overlay: OverlayItem = {
                                id: `${component.type}-${Date.now()}-${Math.random()}`,
                                type: component.type,
                                xPct: Math.max(0, Math.min(1, xPct)),
                                yPct: Math.max(0, Math.min(1, yPct)),
                                wPct: Math.max(0.01, Math.min(1, wPct)),
                                hPct: Math.max(0.01, Math.min(1, hPct)),
                                page: pageData.page,
                                content: component.content,
                                isEditing: false,
                                isTextOnly: false,
                                checked: component.checked || false
                            };
                            
                            restoredOverlays.push(overlay);
                        });
                    }
                });
                
                setOverlays(restoredOverlays);
                console.log('오버레이가 JSON에서 복원되었습니다:', restoredOverlays);
                alert(`오버레이 ${restoredOverlays.length}개가 복원되었습니다.`);
            } else {
                alert('올바른 JSON Format 파일이 아닙니다.');
            }
        } catch (error) {
            console.error('JSON 파일 로드 중 오류 발생:', error);
            alert('JSON 파일 로드 중 오류가 발생했습니다.');
        }
    };

    // JSON Format 파일을 불러와서 오버레이를 복원하는 함수 (수동 선택)
    const loadOverlaysFromJson = async () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json';
        input.onchange = async (e) => {
            const target = e.target as HTMLInputElement;
            const jsonFile = target.files?.[0];
            if (!jsonFile) return;
            
            await loadOverlaysFromJsonFile(jsonFile);
        };
        input.click();
    };

    // Set up the worker for pdf.js. Use the library version to construct
    // the URL to the corresponding worker module; pdf.js requires the
    // version of the main script and worker script to match to avoid
    // errors. We default to a recent known version when `pdfjsLib.version`
    // is undefined.
    useEffect(() => {
        type PdfjsLibType = {
            version?: string;
            GlobalWorkerOptions?: {
                workerSrc: string;
            };
        };
        const lib = pdfjsLib as unknown as PdfjsLibType;
        const version = lib.version ?? '5.4.54';
        if (lib.GlobalWorkerOptions) {
            lib.GlobalWorkerOptions.workerSrc =
                `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${version}/pdf.worker.min.mjs`;
        }
    }, []);

    // 파일과 PDF 문서 상태 등
    const [file, setFile] = useState<File | null>(null);
    const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
    const [numPages, setNumPages] = useState<number>(0);
    const [currentPage, setCurrentPage] = useState<number>(1);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    // 현재 렌더 작업을 추적하기 위한 ref
    const renderTaskRef = useRef<RenderTaskType>(null);

    // 현재 페이지의 실 픽셀 크기
    const [canvasDims, setCanvasDims] = useState({ width: 0, height: 0 });
    const [overlays, setOverlays] = useState<OverlayItem[]>([]);

    // When a file is chosen, read it and load the PDF. We provide
    // `cMapUrl` and `cMapPacked` options to ensure that fonts are
    // rendered correctly; the documentation explains that when CJK
    // character maps are required, these parameters must be specified
    //:contentReference[oaicite:2]{index=2}. We construct the `cMapUrl` using the
    // installed pdf.js version so that the correct CMaps are fetched.
    useEffect(() => {
        if (!file) {
            setPdfDoc(null);
            setNumPages(0);
            setCurrentPage(1);
            return;
        }
        const reader = new FileReader();
        reader.onload = async () => {
            const arrayBuffer = reader.result as ArrayBuffer;
            const libAny = pdfjsLib as unknown as { version?: string };
            const version = libAny.version ?? '5.4.54';
            // CMap resources are hosted on jsDelivr; include the trailing slash
            // as required by the `cMapUrl` parameter definition:contentReference[oaicite:3]{index=3}.
            const cMapUrl = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${version}/cmaps/`;
            const loadingTask = pdfjsLib.getDocument({
                data: arrayBuffer,
                cMapUrl,
                cMapPacked: true,
            });
            const doc = (await loadingTask.promise) as PDFDocumentProxy;
            setPdfDoc(doc);
            setNumPages(doc.numPages);
            setCurrentPage(1);
        };
        reader.readAsArrayBuffer(file);
    }, [file]);

    // 현재 페이지를 렌더링하고 창 크기 변경 시 재렌더링
    useEffect(() => {
        if (!pdfDoc) return;
        console.log("===========Rendering page on canvas");

        const render = async () => {
            // 고정된 캔버스 크기 사용 (PdfEditor와 동일한 좌표계 유지) - A4 비율 유지
            const FIXED_CANVAS_WIDTH = 720;
            const FIXED_CANVAS_HEIGHT = 1020;

            // 기존 작업이 있으면 취소
            if (renderTaskRef.current) {
                try {
                    renderTaskRef.current.cancel();
                } catch {
                    // 취소 오류 무시
                }
                renderTaskRef.current = null;
            }

            const pageNumber = Math.min(Math.max(currentPage, 1), pdfDoc.numPages);
            const page: PDFPageProxy = await pdfDoc.getPage(pageNumber);
            const baseViewport = page.getViewport({ scale: 1 });
            const canvas = canvasRef.current;
            const container = mainRef.current;
            if (!canvas || !container) return;
            const context = canvas.getContext('2d');
            // PDF 원본 크기 유지하면서 고정된 기준으로 좌표 계산
            const scale = Math.min(
                FIXED_CANVAS_WIDTH / baseViewport.width,
                FIXED_CANVAS_HEIGHT / baseViewport.height
            );
            
            // 스케일된 뷰포트 생성
            const scaledViewport = page.getViewport({ scale });
            
            // 캔버스 크기를 PDF의 실제 렌더링 크기로 설정 (잘림 방지)
            canvas.width = scaledViewport.width;
            canvas.height = scaledViewport.height;
            
            // Overlay 배치를 위해 고정된 기준 크기 사용 (좌표 일관성 유지)
            setCanvasDims({ width: FIXED_CANVAS_WIDTH, height: FIXED_CANVAS_HEIGHT });
            
            // 새 렌더 작업 시작 (PDF 원본 크기로 렌더링)
            const renderContext = { canvas, canvasContext: context!, viewport: scaledViewport };
            const task = page.render(renderContext) as unknown as RenderTaskType;
            renderTaskRef.current = task;
            try {
                await task.promise;  // 완료될 때까지 대기
            } catch {
                // 취소 시 예외 무시
            } finally {
                renderTaskRef.current = null;
            }
        };
        render()
        const handleResize = () => render();
        window.addEventListener('resize', handleResize);
        return () => {
            window.removeEventListener('resize', handleResize);
            if (renderTaskRef.current) {
                try {
                    renderTaskRef.current.cancel();
                } catch {
                    // 취소시
                }
                renderTaskRef.current = null;
            }
        };
    }, [pdfDoc, currentPage]);

    // 오버레이 추가/업데이트 함수
    const addOverlay = (type: OverlayType) => {
        if (!pdfDoc) return;
        const defaults: Record<OverlayType, { wPct: number; hPct: number; content?: string }> = {
            textbox:    { wPct: 0.4, hPct: 0.15, content: '텍스트박스' },
            button:     { wPct: 0.3, hPct: 0.10, content: '버튼' },
            text:       { wPct: 0.3, hPct: 0.10, content: '텍스트' },
            checkbox:   { wPct: 0.08, hPct: 0.08, content: '체크 박스' },
            radio:      { wPct: 0.08, hPct: 0.08, content: '라디오 버튼' },
            circleSlash:{ wPct: 0.12, hPct: 0.12, content: '🚫' },
        };
        const { wPct, hPct, content } = defaults[type];
        setOverlays((prev) => [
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
            },
        ]);
    };

    const updateOverlayPosition = (id: string, xPct: number, yPct: number) => {
        setOverlays((prev) =>
            prev.map((ov) => ov.id === id
                ? { ...ov, xPct: Math.max(0, Math.min(1, xPct)), yPct: Math.max(0, Math.min(1, yPct)) }
                : ov,
            )
        );
    };

    const updateOverlaySizeAndPosition = (id: string, xPct: number, yPct: number, wPct: number, hPct: number) => {
        setOverlays((prev) =>
            prev.map((ov) => ov.id === id
                ? {
                    ...ov,
                    xPct: Math.max(0, Math.min(1, xPct)),
                    yPct: Math.max(0, Math.min(1, yPct)),
                    wPct: Math.max(0.01, Math.min(1, wPct)),
                    hPct: Math.max(0.01, Math.min(1, hPct)),
                }
                : ov,
            )
        );
    };

    // 텍스트박스 편집 모드 토글
    const toggleEditMode = (id: string) => {
        setOverlays((prev) =>
            prev.map((ov) => ov.id === id
                ? { ...ov, isEditing: !ov.isEditing }
                : ov
            )
        );
    };

    // 텍스트 편집 완료 처리
    const handleTextEditComplete = (id: string, newContent: string) => {
        setOverlays((prev) =>
            prev.map((ov) => ov.id === id
                ? { 
                    ...ov, 
                    content: newContent, 
                    isEditing: false, 
                    isTextOnly: true // 편집 완료 후 텍스트만 표시
                }
                : ov
            )
        );
    };

    // 텍스트박스 다시 편집 가능하게 만들기 (더블클릭)
    const handleTextDoubleClick = (id: string) => {
        setOverlays((prev) =>
            prev.map((ov) => ov.id === id
                ? { ...ov, isTextOnly: false, isEditing: true }
                : ov
            )
        );
    };

    const renderOverlayContent = (ov: OverlayItem) => {
        // 텍스트박스이고 편집 완료된 경우 (텍스트만 표시)
        if (ov.type === 'textbox' && ov.isTextOnly) {
            return (
                <div 
                    style={{ 
                        width: '100%', 
                        height: '100%', 
                        display: 'flex', 
                        alignItems: 'center', 
                        justifyContent: 'center', 
                        padding: 4,
                        fontSize: '14px',
                        color: '#333',
                        cursor: 'pointer',
                        userSelect: 'none'
                    }}
                    onDoubleClick={() => handleTextDoubleClick(ov.id)}
                    title="더블클릭하여 편집"
                >
                    {ov.content || '텍스트'}
                </div>
            );
        }

        // 편집 모드인 텍스트박스
        if (ov.type === 'textbox' && ov.isEditing) {
            return (
                <input
                    type="text"
                    defaultValue={ov.content || ''}
                    style={{
                        width: '100%',
                        height: '100%',
                        border: 'none',
                        outline: 'none',
                        padding: '4px',
                        fontSize: '14px',
                        textAlign: 'center'
                    }}
                    autoFocus
                    onBlur={(e) => handleTextEditComplete(ov.id, e.target.value)}
                    onKeyPress={(e) => {
                        if (e.key === 'Enter') {
                            handleTextEditComplete(ov.id, e.currentTarget.value);
                        }
                    }}
                />
            );
        }

        // 일반적인 오버레이 렌더링
        switch (ov.type) {
            case 'textbox':
                return (
                    <div 
                        style={{ 
                            width: '100%', 
                            height: '100%', 
                            background: 'rgba(255,255,255,0.9)', 
                            border: '1px dashed #555', 
                            display: 'flex', 
                            alignItems: 'center', 
                            justifyContent: 'center', 
                            padding: 4,
                            cursor: 'pointer'
                        }}
                        onClick={() => toggleEditMode(ov.id)}
                        title="클릭하여 편집"
                    >
                        {ov.content}
                    </div>
                );
            case 'button':
                return <button style={{ width: '100%', height: '100%', background: '#f0f0f0', border: '1px solid #888', borderRadius: 4 }}>{ov.content || '버튼'}</button>;
            case 'text':
                return <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14 }}>{ov.content}</div>;
            case 'checkbox':
                return (
                    <div style={{ 
                        width: '100%', 
                        height: '100%', 
                        display: 'flex', 
                        alignItems: 'center', 
                        justifyContent: 'center' 
                    }}>
                        <input 
                            type="checkbox" 
                            checked={ov.checked || false}
                            onChange={(e) => {
                                // 체크박스 상태 변경 시 오버레이 상태 업데이트
                                setOverlays(prev => 
                                    prev.map(ovItem => 
                                        ovItem.id === ov.id 
                                            ? { ...ovItem, checked: e.target.checked }
                                            : ovItem
                                    )
                                );
                            }}
                            style={{ 
                                width: '80%', 
                                height: '80%', 
                                cursor: 'pointer',
                                accentColor: '#3498db'
                            }}
                        />
                    </div>
                );
            case 'radio':
                return (
                    <div style={{ 
                        width: '100%', 
                        height: '100%', 
                        display: 'flex', 
                        alignItems: 'center', 
                        justifyContent: 'center' 
                    }}>
                        <input 
                            type="radio" 
                            checked={ov.checked || false}
                            onChange={(e) => {
                                // 라디오 버튼 상태 변경 시 같은 페이지의 다른 라디오 버튼들은 unchecked로 설정
                                setOverlays(prev => 
                                    prev.map(ovItem => {
                                        if (ovItem.id === ov.id) {
                                            return { ...ovItem, checked: e.target.checked };
                                        } else if (ovItem.type === 'radio' && ovItem.page === ov.page && e.target.checked) {
                                            return { ...ovItem, checked: false };
                                        }
                                        return ovItem;
                                    })
                                );
                            }}
                            style={{ 
                                width: '80%', 
                                height: '80%', 
                                cursor: 'pointer',
                                accentColor: '#3498db'
                            }}
                        />
                    </div>
                );
            case 'circleSlash':
                return <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 24 }}>{ov.content || '🚫'}</div>;
            default:
                return <div>{ov.id}</div>;
        }
    };

    // Handlers for navigation controls
    const handlePrev = () => {
        setCurrentPage((prev) => Math.max(prev - 1, 1));
    };

    const handleNext = () => {
        if (!pdfDoc) return;
        setCurrentPage((prev) => Math.min(prev + 1, pdfDoc.numPages));
    };

    const handleSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = Number(e.target.value);
        setCurrentPage(value);
    };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', width: '100%' }}>
            {/* Header: 드롭다운 메뉴를 포함한 영역 */}
            <div
                style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '12px',
                    padding: '8px',
                    borderBottom: '1px solid #e0e0e0',
                    flexShrink: 0,
                    position: 'relative',
                }}
            >
                {/* 메뉴 버튼 */}
                <button onClick={toggleMenu} style={{ padding: '4px 8px' }}>≡</button>
                {/* 드롭다운 메뉴 */}
                {menuOpen && (
                    <div
                        style={{
                            position: 'absolute',
                            top: '100%',
                            left: 0,
                            background: '#ffffff',
                            border: '1px solid #e0e0e0',
                            boxShadow: '0 2px 6px rgba(0,0,0,0.1)',
                            zIndex: 1000,
                            minWidth: '140px',
                        }}
                    >
                        <button
                            onClick={handleMenuFileSelect}
                            style={{
                                display: 'block',
                                width: '100%',
                                padding: '8px 12px',
                                textAlign: 'left',
                                background: 'none',
                                border: 'none',
                                cursor: 'pointer',
                            }}
                        >
                            PDF 가져오기
                        </button>
                        <button
                            onClick={loadOverlaysFromJson}
                            disabled={!pdfDoc}
                            style={{
                                display: 'block',
                                width: '100%',
                                padding: '8px 12px',
                                textAlign: 'left',
                                background: 'none',
                                border: 'none',
                                cursor: 'pointer',
                                opacity: !pdfDoc ? 0.5 : 1,
                            }}
                            title="수동으로 JSON 파일을 선택하여 오버레이 복원"
                        >
                            오버레이 복원 (수동)
                        </button>
                        <div
                            style={{
                                padding: '8px 12px',
                                fontSize: '12px',
                                color: '#666',
                                borderTop: '1px solid #e0e0e0',
                                backgroundColor: '#f9f9f9'
                            }}
                        >
                            💡 PDF 로드 시 자동으로 JSON 파일 선택 창이 열립니다
                        </div>
                        {/* 다른 메뉴 항목 추가 가능 */}
                    </div>
                )}
                {/* 오버레이 생성 버튼들 (PDF 로드 이후 활성화) */}
                <button onClick={() => addOverlay('textbox')}    disabled={!pdfDoc}>텍스트박스</button>
                <button onClick={() => addOverlay('button')}     disabled={!pdfDoc}>버튼</button>
                <button onClick={() => addOverlay('text')}       disabled={!pdfDoc}>텍스트</button>
                <button onClick={() => addOverlay('checkbox')}   disabled={!pdfDoc}>체크박스</button>
                <button onClick={() => addOverlay('radio')}      disabled={!pdfDoc}>라디오</button>
                <button onClick={() => addOverlay('circleSlash')} disabled={!pdfDoc}>서클슬래시</button>
                
                {/* 구분선 추가 */}
                <div style={{ width: '1px', height: '24px', backgroundColor: '#e0e0e0', margin: '0 8px' }}></div>
                
                {/* 오버레이 편집 기능 버튼들 */}
                <button 
                    onClick={() => {
                        // 현재 페이지의 모든 오버레이를 편집 가능하게 만들기
                        setOverlays(prev => 
                            prev.map(ov => 
                                ov.page === currentPage 
                                    ? { ...ov, isTextOnly: false, isEditing: false }
                                    : ov
                            )
                        );
                    }}
                    disabled={!pdfDoc || overlays.filter(ov => ov.page === currentPage).length === 0}
                    style={{ 
                        backgroundColor: '#ffc107', 
                        color: 'black', 
                        border: 'none',
                        borderRadius: '4px',
                        padding: '4px 8px',
                        fontSize: '12px'
                    }}
                    title="현재 페이지 오버레이 편집 모드 활성화"
                >
                    편집 모드
                </button>
            </div>

            {/* 숨겨진 파일 입력 (드롭다운에서 호출) */}
            <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf"
                style={{ display: 'none' }}
                onChange={async (e) => {
                    const newFile = e.target.files ? e.target.files[0] : null;
                    setFile(newFile);
                    
                    // PDF 파일 로드 후 자동으로 JSON 파일 찾기 시도
                    if (newFile) {
                        setTimeout(() => {
                            autoLoadJsonFile(newFile);
                        }, 1000); // PDF 로드 완료 후 1초 뒤 실행
                    }
                }}
            />

            {/* Main: PDF 페이지 렌더링 영역 (PDF 각 장당 출력 영역 구분을 위한 배경색 적용) */}
            <div
                ref={mainRef}
                style={{
                    flexGrow: 1,
                    display: 'flex',
                    justifyContent: 'center',
                    alignItems: 'flex-start', // 상단 정렬로 변경
                    overflow: 'auto', // 스크롤 허용
                    backgroundColor: '#f5f5f5', // PDF 영역 외부 배경색 (연한 회색)
                    padding: '20px', // PDF 주변 여백 추가
                }}
            >
                {pdfDoc && (
                    <div 
                        style={{ 
                            position: 'relative', 
                            width: canvasDims.width, 
                            height: canvasDims.height,
                            backgroundColor: '#ffffff', // PDF 배경색 (흰색)
                            border: '2px solid #e0e0e0', // PDF 영역 경계선
                            borderRadius: '8px', // 모서리 둥글게
                            boxShadow: '0 4px 12px rgba(0,0,0,0.1)', // 그림자 효과
                            padding: '10px', // PDF 내부 여백
                        }}
                    >
                        <canvas 
                            ref={canvasRef} 
                            style={{ 
                                width: '100%', 
                                height: '100%', 
                                display: 'block',
                                backgroundColor: '#ffffff', // PDF 캔버스 배경색 (흰색)
                            }} 
                        />
                        <div style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' }}>
                            {overlays.filter((ov) => ov.page === currentPage).map((ov) => (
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
                                        overflow: 'hidden' 
                                    }}
                                    disableDragging={ov.isTextOnly} // 텍스트만 표시될 때는 드래그 비활성화
                                    disableResizing={ov.isTextOnly} // 텍스트만 표시될 때는 리사이즈 비활성화
                                >
                                    {renderOverlayContent(ov)}
                                </Rnd>
                            ))}
                        </div>
                    </div>
                )}
            </div>

            {/* Footer: 페이지 네비게이션 (기존 로직과 스타일 유지) */}
            {pdfDoc && (
                <div
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '12px',
                        padding: '8px',
                        borderTop: '1px solid #e0e0e0',
                        flexShrink: 0,
                    }}
                >
                    <button onClick={handlePrev} disabled={currentPage <= 1}>
                        이전 페이지
                    </button>
                    <span style={{ minWidth: '60px', textAlign: 'center' }}>
                        {currentPage} / {numPages}
                    </span>
                    <button onClick={handleNext} disabled={currentPage >= numPages}>
                        다음 페이지
                    </button>
                    <input
                        type="range"
                        min={1}
                        max={numPages}
                        value={currentPage}
                        onChange={handleSliderChange}
                        style={{ flexGrow: 1 }}
                    />
                </div>
            )}
        </div>
    );
}
