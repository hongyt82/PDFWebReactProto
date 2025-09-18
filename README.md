## 기술 스펙

🏗️ 기술 스택 사용된 기능

- Frontend: React 19.1.1 + TypeScript
- Build Tool: Vite 7.1.2
- PDF 처리: pdf.js (pdfjs-dist 5.4.54)
- 상태 관리: Zustand 5.0.8
- UI 컴포넌트: react-rnd (드래그&리사이즈 가능한 컴포넌트)
- 파일 다운로드: file-saver
- 라우팅: React Router DOM 7.8.2

## PDF 뷰어 (PDFViewer.tsx)

- PDF 파일 업로드 및 렌더링
- 페이지별 네비게이션 (이전/다음, 슬라이더)
- 반응형 캔버스 크기 조정
- 6가지 오버레이 타입 지원:
- 텍스트박스, 버튼, 텍스트, 체크박스, 라디오, 서클슬래시
- 드래그&드롭으로 오버레이 위치 조정
- 리사이즈로 오버레이 크기 조정

## PDFFormatter == PDFEditor 내 추가 필요한 기능

- PDFFormatter 라는 것은 PDFEditor 와 동등한 사항으로 인지한다.
- 해당 페이지내에 올려져 있는 각 컴포넌트 모두 지우는 기능 (Reset 기능)
- 일단은 PDFFormatter 기능 위주로 PDFViewer 를 구성한다.
- 6 가지 오버레이 타입을 이용하여 로드한 PDF 위에 드래그 앤 드랍으로 배치 구성만 할 수 있게
- 6 가지 오버레이 타입이 PDF 위에 놓여질때 각 PDF 장당에 대한 6가지 오버레이별 JSON 데이터 생성 필요
- 6 가지 오버레이 타입을 PDF 위에 모두 배치가 끝난 사항을 파일명 기재후 저장 이후에 PDFViewer 에서 다시 로드했을시에 PDFFormatter 에서 각 페이지당
  구성한 사항의 서식을 그대로 불러와야 한다. PDFViewer 에서 6가지 오버레이를 구성한 사항의 각 속성은 PDFViewer 에서 각 동작이 되어져야 한다.
  예를 들면 체크박스 체크가능하게 텍스트 박스는 입력가능하게 즉 6 가지 오버레이의 사항의 속성이 그대로 동작되게 하여야 한다.

## PDFViewer 내 기능

- 현재 PDFFormatter 와 PDFViewer 기능은 명칭에 맞게 수정해야 한다.

## 현재 프로젝트내에 자동 기능 구성

- Prettier 필요
- eslint 는 상황을 봐서 진행도중 넣는것으로

## PDFFormat 형식

``
// 전체 PDFJSONFormat
{
  "creationDate": "2025-01-28 15:30:45",
  "user": "김철수",
  "department": "개발팀",
  "pageTotal": 3,
  "pdfInfo": { ... },
  "pages": [
    {
      "page": 1,
      "width": 1080,
      "height": 1440,
      "isChange": "Y",              // change → isChange로 변경
      "components": [ ... ]
    },
    {
      "page": 2,
      "width": 1080,
      "height": 1440,
      "isChange": "N",              // change → isChange로 변경
      "components": []
    }
  ]
}
// 현재 페이지별
{
  "page": 1,
  "width": 1080,
  "height": 1440,
  "isChange": "Y",                  // change → isChange로 변경
  "components": [ ... ]
}
``
## 변경 확인 