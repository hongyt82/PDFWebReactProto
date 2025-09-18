import React, {useEffect, useRef, useState} from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type {PDFDocumentProxy, PDFPageProxy} from 'pdfjs-dist/types/src/pdf';
import {Rnd} from 'react-rnd';
import {PDFDocument, rgb, StandardFonts} from 'pdf-lib';
import {saveAs} from 'file-saver';

/**
 * Type 정의
 */
type RenderTaskType = {
  promise: Promise<unknown>;
  cancel: () => void;
};

// 오버레이 타입 및 상태
type OverlayType =
  | 'textbox'
  | 'button'
  | 'text'
  | 'checkbox'
  | 'radio'
  | 'circleSlash';

// 메타데이터 인터페이스
interface MetadataInfo {
  creationDate: string; // 생성날짜 (yyyy-mm-dd-ss 형식)
  user: string; // 사용자 (아이디 또는 권한 식별자)
  department: string; // 부서구분 (경영팀, 기타등등)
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
export default function PdfEditor() {
  // 드롭다운 메뉴를 제어하는 상태
  const [menuOpen, setMenuOpen] = useState(false);
  const mainRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // 메뉴 토글 함수
  const toggleMenu = () => {
    setMenuOpen(open => !open);
  };

  const handleMenuFileSelect = () => {
    setMenuOpen(false);
    fileInputRef.current?.click();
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
      lib.GlobalWorkerOptions.workerSrc = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${version}/pdf.worker.min.mjs`;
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

  // 메타데이터 상태 관리
  const [metadata, setMetadata] = useState<MetadataInfo>({
    creationDate: '',
    user: 'admin',
    department: '경영팀',
  });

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

      // PDF 로드 시 메타데이터 초기화
      const initialMetadata = generateMetadata();
      setMetadata(initialMetadata);
    };
    reader.readAsArrayBuffer(file);
  }, [file]);

  // 현재 페이지를 렌더링하고 창 크기 변경 시 재렌더링
  useEffect(() => {
    if (!pdfDoc) return;
    console.log('===========Rendering page on canvas');

    const render = async () => {
      // 고정된 캔버스 크기 사용 (좌표 일관성을 위해) - A4 비율 유지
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
      // 컨테이너 크기에 맞춰 스케일 계산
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
      const renderContext = {
        canvas,
        canvasContext: context!,
        viewport: scaledViewport,
      };
      const task = page.render(renderContext) as unknown as RenderTaskType;
      renderTaskRef.current = task;
      try {
        await task.promise; // 완료될 때까지 대기
      } catch {
        // 취소 시 예외 무시
      } finally {
        renderTaskRef.current = null;
      }
    };
    render();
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

  // 오버레이 상태 변화를 실시간으로 감지하고 JSON Format 업데이트
  useEffect(() => {
    if (!pdfDoc || overlays.length === 0) return;

    // 현재 페이지의 JSON Format을 콘솔에 출력 (디버깅용)
    logCurrentPageJsonFormat();

    // 전체 JSON Format 정보를 상태로 저장 (필요시 사용)
    const allPagesFormat = generateAllPagesJsonFormat();
    if (allPagesFormat) {
      console.log(
        '전체 페이지 JSON Format 업데이트됨 (isChange 필드 포함):',
        allPagesFormat
      );

      // 각 페이지별 isChange 상태 요약 출력
      const changeSummary = allPagesFormat.pages.map(page => ({
        page: page.page,
        isChange: page.isChange,
        componentsCount: page.components.length,
      }));
      console.log('페이지별 변경 상태 요약:', changeSummary);
    }
  }, [overlays, currentPage, canvasDims.width, canvasDims.height]);

  // 오버레이 추가/업데이트 함수
  const addOverlay = (type: OverlayType) => {
    if (!pdfDoc) return;
    const defaults: Record<
      OverlayType,
      { wPct: number; hPct: number; content?: string }
    > = {
      textbox: { wPct: 0.4, hPct: 0.15, content: '텍스트박스' },
      button: { wPct: 0.3, hPct: 0.1, content: '버튼' },
      text: { wPct: 0.3, hPct: 0.1, content: '텍스트' },
      checkbox: { wPct: 0.08, hPct: 0.08, content: '체크 박스' },
      radio: { wPct: 0.08, hPct: 0.08, content: '라디오 버튼' },
      circleSlash: { wPct: 0.12, hPct: 0.12, content: '🚫' },
    };
    const { wPct, hPct, content } = defaults[type];

    // 체크박스와 라디오 버튼의 기본 checked 상태 설정
    const defaultChecked =
      type === 'checkbox' || type === 'radio' ? false : undefined;

    setOverlays(prev => [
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
        checked: defaultChecked,
      },
    ]);

    console.log(
      `페이지 ${currentPage}에 ${type} 오버레이 추가됨 - change 상태가 'Y'로 업데이트됩니다.`
    );
  };

  const updateOverlayPosition = (id: string, xPct: number, yPct: number) => {
    setOverlays(prev =>
      prev.map(ov =>
        ov.id === id
          ? {
              ...ov,
              xPct: Math.max(0, Math.min(1, xPct)),
              yPct: Math.max(0, Math.min(1, yPct)),
            }
          : ov
      )
    );
  };

  const updateOverlaySizeAndPosition = (
    id: string,
    xPct: number,
    yPct: number,
    wPct: number,
    hPct: number
  ) => {
    setOverlays(prev =>
      prev.map(ov =>
        ov.id === id
          ? {
              ...ov,
              xPct: Math.max(0, Math.min(1, xPct)),
              yPct: Math.max(0, Math.min(1, yPct)),
              wPct: Math.max(0.01, Math.min(1, wPct)),
              hPct: Math.max(0.01, Math.min(1, hPct)),
            }
          : ov
      )
    );
  };

  // 텍스트박스 편집 모드 토글
  const toggleEditMode = (id: string) => {
    setOverlays(prev =>
      prev.map(ov => (ov.id === id ? { ...ov, isEditing: !ov.isEditing } : ov))
    );
  };

  // 텍스트 편집 완료 처리
  const handleTextEditComplete = (id: string, newContent: string) => {
    setOverlays(prev =>
      prev.map(ov =>
        ov.id === id
          ? {
              ...ov,
              content: newContent,
              isEditing: false,
              isTextOnly: true, // 편집 완료 후 텍스트만 표시
            }
          : ov
      )
    );
  };

  // 텍스트박스 다시 편집 가능하게 만들기 (더블클릭)
  const handleTextDoubleClick = (id: string) => {
    setOverlays(prev =>
      prev.map(ov =>
        ov.id === id ? { ...ov, isTextOnly: false, isEditing: true } : ov
      )
    );
  };

  // 체크박스 상태 변경 함수
  const handleCheckboxChange = (id: string, checked: boolean) => {
    setOverlays(prev =>
      prev.map(ov => (ov.id === id ? { ...ov, checked: checked } : ov))
    );

    console.log(
      `체크박스 ${id} 상태 변경: ${checked ? 'checked' : 'unchecked'}`
    );
  };

  // 라디오 버튼 상태 변경 함수 (같은 페이지 내에서 하나만 선택)
  const handleRadioChange = (id: string, checked: boolean) => {
    setOverlays(prev =>
      prev.map(ov => {
        if (ov.id === id) {
          return { ...ov, checked: checked };
        } else if (ov.type === 'radio' && ov.page === currentPage && checked) {
          // 같은 페이지의 다른 라디오 버튼들은 unchecked로 설정
          return { ...ov, checked: false };
        }
        return ov;
      })
    );

    console.log(
      `라디오 버튼 ${id} 상태 변경: ${checked ? 'checked' : 'unchecked'}`
    );
  };

  // 현재 페이지의 모든 오버레이 컴포넌트를 지우는 Reset 기능
  const resetCurrentPageOverlays = () => {
    if (!pdfDoc) return;

    // 현재 페이지의 오버레이만 필터링하여 제거
    setOverlays(prev => prev.filter(ov => ov.page !== currentPage));

    console.log(`페이지 ${currentPage}의 모든 오버레이가 초기화되었습니다.`);
  };

  // 전체 PDF의 모든 오버레이를 지우는 Reset 기능
  const resetAllOverlays = () => {
    if (!pdfDoc) return;

    // 모든 오버레이 제거
    setOverlays([]);

    console.log('모든 페이지의 오버레이가 초기화되었습니다.');
  };

  // 전체 페이지의 모든 오버레이를 초기화하는 전체 Reset 기능 (별개 기능)
  const resetAllPagesOverlays = () => {
    if (!pdfDoc) return;

    // 모든 페이지의 오버레이를 완전히 제거
    setOverlays([]);

    // 현재 페이지를 1페이지로 리셋
    setCurrentPage(1);

    console.log(
      '전체 페이지의 모든 오버레이가 초기화되었습니다. (페이지 1로 리셋)'
    );
  };

  // 메타데이터 정보를 생성하는 함수
  const generateMetadata = (): MetadataInfo => {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const hours = String(now.getHours()).padStart(2, '0');
    const minutes = String(now.getMinutes()).padStart(2, '0');
    const seconds = String(now.getSeconds()).padStart(2, '0');

    return {
      creationDate: `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`,
      user: metadata.user, // 현재 상태의 사용자 정보 사용
      department: metadata.department, // 현재 상태의 부서 정보 사용
    };
  };

  // 메타데이터 정보를 업데이트하는 함수
  const updateMetadata = (newUser?: string, newDepartment?: string) => {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const hours = String(now.getHours()).padStart(2, '0');
    const minutes = String(now.getMinutes()).padStart(2, '0');
    const seconds = String(now.getSeconds()).padStart(2, '0');

    const updatedMetadata: MetadataInfo = {
      creationDate: `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`,
      user: newUser || metadata.user,
      department: newDepartment || metadata.department,
    };

    // 메타데이터 상태 업데이트
    setMetadata(updatedMetadata);

    console.log('메타데이터가 업데이트되었습니다:', updatedMetadata);

    return updatedMetadata;
  };

  // 한글 문자를 안전한 영문으로 변환하는 함수
  const convertToSafeText = (text: string): string => {
    if (!text) return '';

    // 한글 문자를 영문으로 매핑
    const koreanToEnglish: { [key: string]: string } = {
      텍스트: 'Text',
      버튼: 'Button',
      '체크 박스': 'Checkbox',
      '라디오 버튼': 'Radio',
      서클슬래시: 'Circle Slash',
    };

    // 한글 문자를 영문으로 변환
    let safeText = text;
    Object.keys(koreanToEnglish).forEach(korean => {
      safeText = safeText.replace(
        new RegExp(korean, 'g'),
        koreanToEnglish[korean]
      );
    });

    // 변환되지 않은 한글 문자가 있으면 기본값 반환
    if (/[가-힣]/.test(safeText)) {
      console.warn(
        `한글 문자 "${text}"가 안전한 영문으로 변환되지 않았습니다. 기본값을 사용합니다.`
      );
      return 'Text';
    }

    return safeText;
  };

  // 각 페이지별 JSON Format 정보를 생성하는 함수
  const generatePageJsonFormat = (pageNumber: number) => {
    if (!pdfDoc) return null;

    // 해당 페이지의 오버레이들만 필터링
    const pageOverlays = overlays.filter(ov => ov.page === pageNumber);

    // 페이지별 JSON Format 생성
    const pageFormat = {
      page: pageNumber,
      width: canvasDims.width,
      height: canvasDims.height,
      isChange: pageOverlays.length > 0 ? 'Y' : 'N', // 오버레이 컴포넌트 변경 여부
      components: pageOverlays.map(ov => {
        const baseComponent = {
          type: ov.type,
          x: Math.round(ov.xPct * canvasDims.width),
          y: Math.round(ov.yPct * canvasDims.height),
          width: Math.round(ov.wPct * canvasDims.width),
          height: Math.round(ov.hPct * canvasDims.height),
          // 원본 백분율 값도 저장 (정확한 복원을 위해)
          xPct: ov.xPct,
          yPct: ov.yPct,
          wPct: ov.wPct,
          hPct: ov.hPct,
        };

        // 오버레이 타입별로 추가 속성 설정
        switch (ov.type) {
          case 'textbox':
            return {
              ...baseComponent,
              type: 'text',
              text: ov.content || '텍스트',
              fontSize: 14,
              color: '#333333',
            };
          case 'button':
            return {
              ...baseComponent,
              text: ov.content || '버튼',
              backgroundColor: '#f0f0f0',
              borderColor: '#888888',
              borderRadius: 4,
            };
          case 'text':
            return {
              ...baseComponent,
              text: ov.content || '텍스트',
              fontSize: 14,
              color: '#000000',
            };
          case 'checkbox':
            return {
              ...baseComponent,
              checked: ov.checked || false,
              size: Math.min(baseComponent.width, baseComponent.height),
            };
          case 'radio':
            return {
              ...baseComponent,
              checked: ov.checked || false,
              size: Math.min(baseComponent.width, baseComponent.height),
            };
          case 'circleSlash':
            return {
              ...baseComponent,
              symbol: '🚫',
              fontSize: 24,
              color: '#ff0000',
            };
          default:
            return baseComponent;
        }
      }),
    };

    return pageFormat;
  };

  // 전체 PDF의 모든 페이지 JSON Format 정보를 생성하는 함수 (메타데이터 포함)
  const generateAllPagesJsonFormat = () => {
    if (!pdfDoc) return null;

    // 전체 JSON Format 구조 생성 (상태의 메타데이터 사용)
    const completeFormat: {
      creationDate: string;
      user: string;
      department: string;
      pageTotal: number; // 전체 페이지수 정보 추가
      pdfInfo: {
        totalPages: number;
        canvasWidth: number;
        canvasHeight: number;
      };
      pages: any[];
    } = {
      // 메타데이터 (외곽 전체 노드) - 상태에서 가져옴
      creationDate: metadata.creationDate, // 생성날짜: yyyy-mm-dd hh:mm:ss
      user: metadata.user, // 사용자: 아이디 또는 권한 식별자
      department: metadata.department, // 부서구분: 경영팀, 기타등등

      // 전체 페이지수 정보 (새로 추가)
      pageTotal: numPages, // pageTotal: [PDF 전체 페이지수]

      // PDF 정보
      pdfInfo: {
        totalPages: numPages,
        canvasWidth: canvasDims.width,
        canvasHeight: canvasDims.height,
      },

      // 각 장당 JSON 요소 하나로 묶음
      pages: [],
    };

    // 각 페이지별로 JSON Format 생성하여 pages 배열에 추가
    for (let pageNum = 1; pageNum <= numPages; pageNum++) {
      const pageFormat = generatePageJsonFormat(pageNum);
      if (pageFormat) {
        // 실시간 좌표 정보 로깅
        console.log(
          `페이지 ${pageNum} 실시간 오버레이 좌표:`,
          pageFormat.components
        );
        completeFormat.pages.push(pageFormat);
      }
    }

    return completeFormat;
  };

  // JSON Format 정보를 콘솔에 출력하는 함수 (디버깅용)
  const logCurrentPageJsonFormat = () => {
    const pageFormat = generatePageJsonFormat(currentPage);
    if (pageFormat) {
      // 현재 페이지 JSON Format을 메타데이터와 함께 출력 (상태의 메타데이터 사용)
      const currentPageFormat = {
        creationDate: metadata.creationDate,
        user: metadata.user,
        department: metadata.department,
        currentPage: currentPage,
        pageData: pageFormat,
      };
      console.log(
        `페이지 ${currentPage} JSON Format (메타데이터 포함, isChange 필드 포함):`,
        currentPageFormat
      );

      // isChange 필드 상태 별도로 출력
      const changeStatus = pageFormat.isChange === 'Y' ? '변경됨' : '변경 없음';
      console.log(
        `페이지 ${currentPage} 변경 상태: ${changeStatus} (${pageFormat.isChange})`
      );
    }
  };

  // JSON Format 정보를 파일로 다운로드하는 함수
  const downloadJsonFormat = () => {
    // 현재 실시간 상태의 오버레이 정보로 JSON 생성
    const allPagesFormat = generateAllPagesJsonFormat();
    if (!allPagesFormat) return;

    // 현재 상태의 좌표 정보를 PDF 서식화용으로 동기화
    console.log('현재 실시간 오버레이 상태로 JSON 생성:', allPagesFormat);

    const jsonString = JSON.stringify(allPagesFormat, null, 2);
    const blob = new Blob([jsonString], { type: 'application/json' });
    const fileName = `pdf_overlays_format_${new Date().toISOString().split('T')[0]}.json`;

    // file-saver를 사용하여 안정적인 다운로드
    saveAs(blob, fileName);

    console.log('현재 실시간 상태의 JSON Format 파일이 다운로드되었습니다.');
  };

  // 서식화된 PDF 파일을 저장하는 함수
  const saveFormattedPDF = async () => {
    if (!pdfDoc || !file) {
      alert('PDF 파일이 로드되지 않았습니다.');
      return;
    }

    // 고정된 캔버스 크기 상수 (좌표 계산용)
    const FIXED_CANVAS_WIDTH = 720;
    const FIXED_CANVAS_HEIGHT = 1020;

    // 파일명 입력 프롬프트
    const defaultFileName = `formatted_${file.name.replace('.pdf', '')}_${new Date().toISOString().split('T')[0]}`;
    const fileName = prompt(
      '서식화된 PDF 파일명을 입력하세요 (확장자 제외):',
      defaultFileName
    );

    if (!fileName) return;

    try {
      // 원본 PDF 파일을 ArrayBuffer로 읽기
      const arrayBuffer = await file.arrayBuffer();

      // PDF-lib로 PDF 문서 생성
      const pdfDocLib = await PDFDocument.load(arrayBuffer);

      // 표준 폰트 임베드 (특수 문자 지원)
      const helveticaFont = await pdfDocLib.embedFont(StandardFonts.Helvetica);

      // generateAllPagesJsonFormat에서 생성된 정확한 좌표 정보 사용
      const jsonFormatData = generateAllPagesJsonFormat();
      if (!jsonFormatData) {
        console.error('JSON Format 생성 실패');
        return;
      }

      // 각 페이지별로 JSON의 정확한 좌표 정보를 사용하여 오버레이 추가
      jsonFormatData.pages.forEach((pageData: any) => {
        const pageNum = pageData.page;
        const page = pdfDocLib.getPage(pageNum - 1); // PDF-lib는 0-based index

        // JSON에 저장된 각 오버레이 컴포넌트의 정확한 좌표 사용
        pageData.components.forEach((component: any) => {
          // JSON의 픽셀 좌표를 PDF 좌표계로 직접 변환 (현재의 좌표계를 굳이 변환해야 하는 이유가 있는가?)
          const x = (component.x / FIXED_CANVAS_WIDTH) * page.getWidth();
          const y =
            page.getHeight() -
            (component.y / FIXED_CANVAS_HEIGHT) * page.getHeight(); // PDF는 아래에서 위로
          const width =
            (component.width / FIXED_CANVAS_WIDTH) * page.getWidth();
          const height =
            (component.height / FIXED_CANVAS_HEIGHT) * page.getHeight();

          console.log(`컴포넌트 ${component.type} JSON 픽셀 좌표 사용:`, {
            JSON픽셀좌표: {
              x: component.x,
              y: component.y,
              width: component.width,
              height: component.height,
            },
            PDF좌표: { x, y, width, height },
            페이지크기: { width: page.getWidth(), height: page.getHeight() },
          });

          switch (component.type) {
            case 'textbox':
            case 'text':
              // 빨간색 테두리 사각형
              page.drawRectangle({
                x: x,
                y: y,
                width: width,
                height: height,
                borderColor: rgb(1, 0, 0), // 빨간색 테두리
                borderWidth: 2,
              });
              // 텍스트 내용
              const safeText = convertToSafeText(component.content || 'Text');
              page.drawText(safeText, {
                x: x + width * 0.1, // 너비의 10% 여백
                y: y + height * 0.8, // 높이의 80% 위치
                size: Math.min(12, height * 0.6), // 높이에 맞춰 폰트 크기 조정
                font: helveticaFont,
                color: rgb(0, 0, 0), // 검은색 텍스트
              });
              break;
            case 'button':
              // 빨간색 테두리 사각형
              page.drawRectangle({
                x: x,
                y: y,
                width: width,
                height: height,
                borderColor: rgb(1, 0, 0), // 빨간색 테두리
                borderWidth: 2,
              });
              // 가운데 "Button" 텍스트
              const buttonText = convertToSafeText(
                component.content || 'Button'
              );
              const textWidth = helveticaFont.widthOfTextAtSize(buttonText, 12);
              page.drawText(buttonText, {
                x: x + (width - textWidth) / 2, // 가운데 정렬
                y: y + height / 2 + 4,
                size: Math.min(12, height * 0.4), // 높이에 맞춰 폰트 크기 조정
                font: helveticaFont,
                color: rgb(0, 0, 0), // 검은색 텍스트
              });
              break;
            case 'checkbox':
              const checkboxSize = Math.min(width, height);
              // 빨간색 테두리 사각형만 그리기 (체크 상태 표시 없음)
              page.drawRectangle({
                x: x,
                y: y,
                width: checkboxSize,
                height: checkboxSize,
                borderColor: rgb(1, 0, 0), // 빨간색 테두리
                borderWidth: 2,
              });
              break;
            case 'radio':
              const radioSize = Math.min(width, height);
              // 빨간색 테두리 동그라미만 그리기 (선택 상태 표시 없음)
              page.drawCircle({
                x: x + radioSize / 2,
                y: y + radioSize / 2,
                size: radioSize / 2,
                borderColor: rgb(1, 0, 0), // 빨간색 테두리
                borderWidth: 2,
              });
              break;
            case 'circleSlash':
              // 빨간색 'X' 표시
              page.drawText('X', {
                x: x + width / 2 - 5,
                y: y + height / 2,
                size: Math.min(width, height) * 0.6,
                font: helveticaFont,
                color: rgb(1, 0, 0), // 빨간색
              });
              break;
          }
        });
      });

      // 서식화된 PDF를 ArrayBuffer로 변환
      const formattedPdfBytes = await pdfDocLib.save();

      // PDF 파일 다운로드
      const pdfBlob = new Blob([formattedPdfBytes], {
        type: 'application/pdf',
      });
      saveAs(pdfBlob, `${fileName}.pdf`);

      // 현재 실시간 상태의 오버레이 정보로 JSON 파일 생성
      const allPagesFormat = generateAllPagesJsonFormat();
      if (allPagesFormat) {
        // 현재 상태의 좌표 정보를 PDF 서식화용으로 동기화
        console.log('PDF 서식화용 현재 실시간 오버레이 상태:', allPagesFormat);

        const jsonString = JSON.stringify(allPagesFormat, null, 2);
        const jsonBlob = new Blob([jsonString], { type: 'application/json' });
        saveAs(jsonBlob, `${fileName}_overlays.json`);

        console.log(
          '현재 실시간 상태의 JSON 오버레이 파일이 저장되었습니다:',
          `${fileName}_overlays.json`
        );
      }

      console.log('서식화된 PDF 파일이 저장되었습니다:', `${fileName}.pdf`);
      alert(
        `서식화된 PDF 파일과 JSON 파일이 저장되었습니다:\n- ${fileName}.pdf\n- ${fileName}_overlays.json`
      );
    } catch (error) {
      console.error('PDF 서식화 중 오류 발생:', error);
      alert('PDF 서식화 중 오류가 발생했습니다.');
    }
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
            userSelect: 'none',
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
            textAlign: 'center',
          }}
          autoFocus
          onBlur={e => handleTextEditComplete(ov.id, e.target.value)}
          onKeyPress={e => {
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
              cursor: 'pointer',
            }}
            onClick={() => toggleEditMode(ov.id)}
            title="클릭하여 편집"
          >
            {ov.content}
          </div>
        );
      case 'button':
        return (
          <button
            style={{
              width: '100%',
              height: '100%',
              background: '#f0f0f0',
              border: '1px solid #888',
              borderRadius: 4,
            }}
          >
            {ov.content || '버튼'}
          </button>
        );
      case 'text':
        return (
          <div
            style={{
              width: '100%',
              height: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 14,
            }}
          >
            {ov.content}
          </div>
        );
      case 'checkbox':
        return (
          <div
            style={{
              width: '100%',
              height: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <input
              type="checkbox"
              checked={ov.checked || false}
              onChange={e => handleCheckboxChange(ov.id, e.target.checked)}
              style={{
                width: '80%',
                height: '80%',
                cursor: 'pointer',
                accentColor: '#3498db',
              }}
            />
          </div>
        );
      case 'radio':
        return (
          <div
            style={{
              width: '100%',
              height: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <input
              type="radio"
              checked={ov.checked || false}
              onChange={e => handleRadioChange(ov.id, e.target.checked)}
              style={{
                width: '80%',
                height: '80%',
                cursor: 'pointer',
                accentColor: '#3498db',
              }}
            />
          </div>
        );
      case 'circleSlash':
        return (
          <div
            style={{
              width: '100%',
              height: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 24,
            }}
          >
            {ov.content || '🚫'}
          </div>
        );
      default:
        return <div>{ov.id}</div>;
    }
  };

  // Handlers for navigation controls
  const handlePrev = () => {
    setCurrentPage(prev => Math.max(prev - 1, 1));
  };

  const handleNext = () => {
    if (!pdfDoc) return;
    setCurrentPage(prev => Math.min(prev + 1, pdfDoc.numPages));
  };

  const handleSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = Number(e.target.value);
    setCurrentPage(value);
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100vh',
        width: '100%',
      }}
    >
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
        <button onClick={toggleMenu} style={{ padding: '4px 8px' }}>
          ≡
        </button>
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
              onClick={saveFormattedPDF}
              disabled={!pdfDoc || overlays.length === 0}
              style={{
                display: 'block',
                width: '100%',
                padding: '8px 12px',
                textAlign: 'left',
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                opacity: !pdfDoc || overlays.length === 0 ? 0.5 : 1,
              }}
            >
              PDF 서식화
            </button>
            {/* 다른 메뉴 항목 추가 가능 */}
          </div>
        )}
        {/* 오버레이 생성 버튼들 (PDF 로드 이후 활성화) */}
        <button onClick={() => addOverlay('textbox')} disabled={!pdfDoc}>
          텍스트박스
        </button>
        <button onClick={() => addOverlay('button')} disabled={!pdfDoc}>
          버튼
        </button>
        <button onClick={() => addOverlay('text')} disabled={!pdfDoc}>
          텍스트
        </button>
        <button onClick={() => addOverlay('checkbox')} disabled={!pdfDoc}>
          체크박스
        </button>
        <button onClick={() => addOverlay('radio')} disabled={!pdfDoc}>
          라디오
        </button>
        <button onClick={() => addOverlay('circleSlash')} disabled={!pdfDoc}>
          서클슬래시
        </button>

        {/* 구분선 추가 */}
        <div
          style={{
            width: '1px',
            height: '24px',
            backgroundColor: '#e0e0e0',
            margin: '0 8px',
          }}
        ></div>

        {/* Reset 기능 버튼들 */}
        <button
          onClick={resetCurrentPageOverlays}
          disabled={
            !pdfDoc ||
            overlays.filter(ov => ov.page === currentPage).length === 0
          }
          style={{
            backgroundColor: '#ff6b6b',
            color: 'white',
            border: 'none',
            borderRadius: '4px',
            padding: '4px 8px',
            fontSize: '12px',
          }}
          title="현재 페이지의 모든 오버레이 초기화"
        >
          현재 페이지 초기화
        </button>
        <button
          onClick={resetAllOverlays}
          disabled={!pdfDoc || overlays.length === 0}
          style={{
            backgroundColor: '#ff4757',
            color: 'white',
            border: 'none',
            borderRadius: '4px',
            padding: '4px 8px',
            fontSize: '12px',
          }}
          title="모든 페이지의 오버레이 초기화"
        >
          전체 초기화
        </button>

        {/* 구분선 추가 */}
        <div
          style={{
            width: '1px',
            height: '24px',
            backgroundColor: '#e0e0e0',
            margin: '0 8px',
          }}
        ></div>

        {/* 전체 Reset 기능 버튼 (별개 기능) */}
        <button
          onClick={resetAllPagesOverlays}
          disabled={!pdfDoc || overlays.length === 0}
          style={{
            backgroundColor: '#2c3e50',
            color: 'white',
            border: 'none',
            borderRadius: '4px',
            padding: '4px 8px',
            fontSize: '12px',
            fontWeight: 'bold',
          }}
          title="전체 페이지의 모든 오버레이를 초기화하고 1페이지로 리셋"
        >
          전체 Reset
        </button>

        {/* 구분선 추가 */}
        <div
          style={{
            width: '1px',
            height: '24px',
            backgroundColor: '#e0e0e0',
            margin: '0 8px',
          }}
        ></div>

        {/* JSON Format 관련 버튼들 */}
        <button
          onClick={logCurrentPageJsonFormat}
          disabled={
            !pdfDoc ||
            overlays.filter(ov => ov.page === currentPage).length === 0
          }
          style={{
            backgroundColor: '#3498db',
            color: 'white',
            border: 'none',
            borderRadius: '4px',
            padding: '4px 8px',
            fontSize: '12px',
          }}
          title="현재 페이지 JSON Format을 콘솔에 출력 (메타데이터 포함)"
        >
          현재 페이지 JSON
        </button>
        <button
          onClick={downloadJsonFormat}
          disabled={!pdfDoc || overlays.length === 0}
          style={{
            backgroundColor: '#27ae60',
            color: 'white',
            border: 'none',
            borderRadius: '4px',
            padding: '4px 8px',
            fontSize: '12px',
          }}
          title="전체 페이지 JSON Format을 파일로 다운로드 (메타데이터 포함)"
        >
          JSON 다운로드
        </button>

        {/* 구분선 추가 */}
        <div
          style={{
            width: '1px',
            height: '24px',
            backgroundColor: '#e0e0e0',
            margin: '0 8px',
          }}
        ></div>

        {/* 메타데이터 수정 버튼 */}
        <button
          onClick={() => {
            const newUser = prompt(
              '사용자 ID 또는 권한 식별자를 입력하세요:',
              metadata.user
            );
            const newDepartment = prompt(
              '부서구분을 입력하세요:',
              metadata.department
            );
            if (newUser || newDepartment) {
              updateMetadata(newUser || undefined, newDepartment || undefined);
              console.log(
                '메타데이터가 업데이트되었습니다. JSON Format에 즉시 반영됩니다.'
              );
            }
          }}
          disabled={!pdfDoc}
          style={{
            backgroundColor: '#9b59b6',
            color: 'white',
            border: 'none',
            borderRadius: '4px',
            padding: '4px 8px',
            fontSize: '12px',
          }}
          title="메타데이터 정보 수정 (사용자, 부서구분) - JSON Format에 즉시 반영"
        >
          메타데이터 수정
        </button>
      </div>

      {/* 숨겨진 파일 입력 (드롭다운에서 호출) */}
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf"
        style={{ display: 'none' }}
        onChange={e => {
          const newFile = e.target.files ? e.target.files[0] : null;
          setFile(newFile);
        }}
      />

      {/* Main: PDF 페이지 렌더링 영역 - PDF 각 장당 출력 영역 구분을 위한 뒷배경 색상 적용 */}
      <div
        ref={mainRef}
        style={{
          flexGrow: 1,
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'flex-start', // 상단 정렬로 변경
          overflow: 'auto', // 스크롤 허용
          backgroundColor: '#f5f5f5', // PDF 영역 구분을 위한 연한 회색 배경
          padding: '20px', // PDF 주변 여백 추가
        }}
      >
        {pdfDoc && (
          <div
            style={{
              position: 'relative',
              width: canvasDims.width,
              height: canvasDims.height,
              backgroundColor: '#ffffff', // PDF 자체는 흰색 배경 유지
              boxShadow: '0 4px 12px rgba(0,0,0,0.15)', // PDF 영역에 그림자 효과 추가
              borderRadius: '8px', // 모서리 둥글게
              overflow: 'hidden', // 모서리 둥글게 적용을 위한 overflow 설정
            }}
          >
            <canvas
              ref={canvasRef}
              style={{ width: '100%', height: '100%', display: 'block' }}
            />
            <div
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                height: '100%',
              }}
            >
              {overlays
                .filter(ov => ov.page === currentPage)
                .map(ov => (
                  <Rnd
                    key={ov.id}
                    size={{
                      width: ov.wPct * canvasDims.width,
                      height: ov.hPct * canvasDims.height,
                    }}
                    position={{
                      x: ov.xPct * canvasDims.width,
                      y: ov.yPct * canvasDims.height,
                    }}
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
                      updateOverlaySizeAndPosition(
                        ov.id,
                        newX,
                        newY,
                        newW,
                        newH
                      );
                    }}
                    style={{
                      border: ov.isTextOnly ? 'none' : '1px dashed #333',
                      backgroundColor: ov.isTextOnly
                        ? 'transparent'
                        : 'rgba(255,255,0,0.2)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      overflow: 'hidden',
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
