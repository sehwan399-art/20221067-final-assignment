# Drop 로컬 개인 자료 검색 서비스 구현 설계서

| 항목 | 기준 |
| --- | --- |
| 버전과 작성일 | 1.0 · 2026년 11월 20일 |
| 제품 | Drop · 개인 자료 보관과 검색, Three.js 지식 공간 |
| 화면 기준 | 현재 동작하는 `web/index.html`, `app.js`, `store.js`, `space.js`, `styles.css`, `drop.css` |
| 사용자 확인 | ChatGPT **Plus** 구독, 본인 PC에서 본인만 사용, PC 사양은 모름 |
| 적용 범위 | 현재 HTML 기능을 보존하면서 영구 저장·AI·검색·작업 처리·복구를 구현할 기준 |
| 현재 구현 상태 | 정적 웹 컨테이너와 브라우저 저장은 구현됨. 아래 서버·AI·새 테스트 구조는 구현 대상 |

Drop은 파일·링크·메모를 먼저 안전하게 보관하고, 내용을 읽어 검색 가능한 형태로 만든 다음, 사용자의 ChatGPT Plus로 요약·분류·질의응답을 수행한다. 현재 Drop 디자인과 넣기·찾기·공간·기록·상세 패널의 사용 흐름을 유지한다. 원본과 검색 데이터는 PC에 남기고, 생성형 AI 요청에 필요한 허용된 내용만 OpenAI로 전송한다.

**개발의 첫 번째 조건은 이 개인 앱과 실제 Plus 계정에서 공식 구독 추론이 가능한지 확인하는 것이다.** Plus 가입 사실만으로 개인 앱의 이용 자격을 확정하지 않는다. 연결이 불가능하거나 한도에 도달하면 AI 작업을 보류하며, 별도 유료 API로 전환하지 않는다. 이 조건을 통과하지 못한 상태에서는 구독 AI 요구사항이 완성됐다고 판정하지 않는다.

## 1 설계 결정과 문서 관계

### 1.1 핵심 결정

| ID | 결정 | 이유와 적용 |
| --- | --- | --- |
| D01 | 현재 HTML·JavaScript·Three.js를 유지 | 동작하는 화면을 다시 만드는 비용과 회귀를 줄인다. 서버 연결을 위해 모듈을 나누되 React로 전면 재작성하지 않는다 |
| D02 | Python FastAPI 기반 모듈형 단일 애플리케이션 | 문서 처리 생태계를 사용하고, API와 Worker가 같은 업무 코드를 공유한다 |
| D03 | 경량 헥사고날 구조와 생성자 의존성 주입 | 업무 규칙에서 HTTP·DB·파일·AI를 분리하고 테스트 대역으로 검증한다 |
| D04 | PostgreSQL 18와 pgvector·pg_trgm | 자료·작업 큐·검색·관계를 한 DB에서 관리한다. 별도 벡터 DB·Redis를 기본 구성에 추가하지 않는다 |
| D05 | 생성형 AI는 공식 ChatGPT Plus 구독 연결만 사용 | API 키 과금, 자동 크레딧 구매, 다른 유료 공급자로의 전환을 구현하지 않는다 |
| D06 | OCR·임베딩·색인은 로컬 처리 | 구독에 임베딩·OCR·전사 API가 포함된다고 가정하지 않는다. 검색 준비 때문에 외부 종량제 서비스를 호출하지 않는다 |
| D07 | 원본은 서버의 로컬 영구 볼륨에 보관 | 브라우저 삭제·포트 변경·컨테이너 재생성에 자료 보관이 종속되지 않게 한다 |
| D08 | 원본 확정과 분석을 분리 | AI·파서 실패가 이미 저장한 원본의 유실로 이어지지 않게 한다 |
| D09 | 기본 공개 주소는 `http://127.0.0.1:3000` | 현재 origin을 유지한다. LAN 공개·클라우드 배포·공유 기능은 기본 범위에서 제외한다 |
| D10 | Docker Compose로 실행 | 운영 PC에 Python·Node·Office 설치를 요구하지 않는다. 브라우저와 Docker 실행 환경은 호스트에 둔다 |
| D11 | 업무 변경은 TDD, 기존 동작은 회귀 테스트로 보호 | 테스트를 나중에 붙이는 방식 대신 변경 전에 실패 조건을 정의한다 |
| D12 | 비용·원본·사용자 수정·출처를 강제 불변 조건으로 관리 | 화면 메시지에만 의존하지 않고 서비스와 저장 계층에서 보장한다 |

여기서 ‘인젝션 주입’은 **의존성 주입 DI**로 해석한다. 별도로 SQL·HTML·프롬프트 인젝션 방어도 설계한다. ‘버그 없는 소프트웨어’는 알려진 치명·중대 결함이 없고, 정해진 검증과 복원 기준을 충족하는 출시 조건으로 구체화한다. 테스트 통과를 모든 입력에 대한 무결함의 증명으로 표현하지 않는다.

### 1.2 기존 문서와의 우선순위

사용자의 최신 요청 → 이 구현 설계서 → [기존 PRD와 SRS](dropmyinfo-prd-srs.md) → 조사·초기 아이디어 순서로 적용한다. 기능의 제품 목적과 기존 PRD의 P0 요구는 유지한다. 프런트엔드 기술은 기존 PRD의 React 전제보다 현재 동작하는 HTML 보존을 우선한다. 비용 정책은 기존 PRD의 ‘선택적 다른 과금 경로’까지 제거하여 **구독 전용**으로 강화한다.

이 설계서는 구현 완료 보고서가 아니다. 현재 기능과 목표 기능의 구분은 2절을 기준으로 한다. 실제 개발에서는 요구사항 ID, 관련 테스트, 변경 코드를 함께 추적한다.

## 2 현재 HTML에서 보존할 기능

### 2.1 실제 구현 기준

| ID | 현재 동작 | 코드 기준 | 서버화 후 보존 계약 |
| --- | --- | --- | --- |
| B01 | 넣기·찾기·공간·기록 hash 경로 | `app.js`의 `navigate`, `onRoute` | `#add`, `#find`, `#space`, `#library` 유지 |
| B02 | 여러 파일 드롭·선택·전역 드롭·이미지 붙여넣기 | `ingestFiles`, 전역 이벤트 | 파일별 보관 결과와 처리 상태를 개별 표시 |
| B03 | 텍스트·URL·직접 메모 저장과 작성 초안 | `saveText`, `showEditor` | 별도 분류 입력 없이 저장. 초안과 확정 기록을 구분 |
| B04 | 원본 Blob과 기록을 IndexedDB에 저장 | `store.js`의 `put`, `asset`, `patch` | 서버 이행 후 원본은 볼륨에, 메타데이터는 DB에 저장 |
| B05 | TXT·MD·CSV·TSV·HTML·DOCX·HWPX·PPTX·XLSX·ODT 읽기, HTTP에서 PDF 텍스트 읽기 | `DropStore.extract` | 지원하던 본문 읽기 기능을 유지하고 형식별 실제 문서로 검증 |
| B06 | 같은 파일 바이트의 활성 기록 중복 감지 | `hashBlob`, `ingestFiles` | 동일 바이트 재시도에 새 원본을 중복 저장하지 않음 |
| B07 | 파일명·제목·태그·본문·내 메모·요약·URL의 글자 검색과 찾기의 로컬 의미 검색 | `search.js`, `semantic-search.js`, `semantic/service.py` | 로컬 검색과 원문 출처 표시를 보존하고 서버 색인으로 확장 |
| B08 | 유형·주제·고정·최근 열람·휴지통 필터, 정렬, 카드와 목록 | 검색·기록 화면 렌더러 | 화면과 API가 같은 범위·정렬을 사용 |
| B09 | 검색 조건을 저장하는 모음 | `state.collections`와 관련 action | 검색어·유형·주제 조건을 보존하고 새 자료도 조건에 따라 포함 |
| B10 | 원문·발췌 요약·내 메모 상세 패널 | `openRecord`, `renderDetailBody` | 동일 패널 흐름 유지. 발췌 요약과 AI 요약을 구별 |
| B11 | 제목·태그·카테고리·내 메모 편집, 고정, 선택 자료 일괄 편집 | `updateRecord`, `assignCategory`, `editSelected` | 자동 분석보다 사용자 수정을 우선하고 선택 자료의 분류·태그·고정은 전체 변경을 한 번에 저장 |
| B12 | 원본 다운로드·형식별 보기·문서 내부 찾기 | 상세 패널 | 원본 바이트·버전·본문 위치 연결을 보존 |
| B13 | 단일·일괄 휴지통 이동·복원·되돌리기·영구 삭제 | `trashSelected`, `restoreSelected`, `removeTrashed`, `removeSelectedTrashed` | 확인 후 휴지통에 있는 자료의 기록과 원본을 함께 삭제하고 선택 자료의 상태가 바뀌었으면 일괄 삭제 전체를 중단 |
| B14 | 실제 Three.js 3D, 주제 진입·확대·회전·전체 복귀·2D | `space.js` | 같은 자료 ID로 상세·검색·공간을 연결 |
| B15 | 빠른 검색과 키보드 동작 | Ctrl/Cmd+K, N, Ctrl/Cmd+Enter, Escape, 상세 찾기 | 단축키와 포커스 복귀·대화상자 탐색 유지 |
| B16 | 넣기 첫 화면·동작 줄이기·보기 상태 | 라우팅·설정과 브라우저 preference | 새 접속·새로고침·홈 로고는 항상 넣기를 열고 보기와 동작 설정을 유지 |
| B17 | 원본을 포함한 ZIP 내보내기·가져오기 | `exportRecords`, `importBackup` | 기존 v1 백업을 읽고 서버 백업·복원으로 확장 |
| B18 | 선택해서 둘러보는 가상 샘플 26개 | `sample-data.js` | 개인 자료·검색 색인·AI 큐·백업에서 완전히 분리 |
| B19 | Drop 디자인·반응형·모션·상태 안내 | `index.html`, `styles.css`, `drop.css` | 서버 추가를 이유로 기존 디자인과 화면 흐름을 변경하지 않음 |

현재 Docker는 정적 웹앱, 구독 연결, 로컬 OCR·임베딩·문서 변환, 공개 링크 읽기를 제공한다. 구형 PPT, HWP 5.x와 HWPX에서는 PDF 미리보기와 검색용 본문을 준비한다. 한글 문서는 원문 탭에서 페이지와 삽입 사진을 표시하며 미리보기 변환 실패 시 읽힌 본문을 제공한다. 공개 링크 읽기는 HTML·텍스트·공개 Google Docs·Sheets와 공개 미디어 정보 범위다. 찾기에서 검색을 실행하면 키워드 순위와 의미 순위를 합쳐 표시한다. 서버 DB, 원본 볼륨, 영속 작업 큐는 향후 서버 구성에 속한다. 현재 원본과 검색 색인의 저장 위치는 브라우저 IndexedDB다.

현재 기본 한도는 파일당 25MB, 배치 50개, 추출 본문 300,000자, PDF 80페이지, 브라우저 ZIP 가져오기 180MB다. 서버에서는 원본 수용 한도를 우선 유지하고, 추출 범위를 넘으면 재개 가능한 분할 작업으로 처리한다. 잘린 본문을 전체 분석 완료로 표시하지 않는다.

공부에서는 선택한 자료 하나에서 읽은 본문 전체로 객관식 10문제를 출제한다. 긴 본문은 순서대로 나눈 모든 구간에서 근거를 수집하고 원문 인용을 검증한 뒤 출제에 사용한다. 이전 출제 개념·문항·근거를 자료 기록에 보관하고 같은 자료의 새 회차와 대조한다. 새 개념이 부족하면 출제 부족 상태를 표시한다. 각 회차의 문제, 답안, 풀이 위치는 자료 기록에 저장해 화면 이동이나 다른 자료 출제 후 이어 풀 수 있다. 오답 복습에서 정답을 맞힌 카드만 제거한다. 회차별 진행도, 출제 이력과 미완료 오답은 ZIP 백업에 포함된다.

### 2.2 기존 검증의 사용 범위

[기존 HTML 검증 기록](dropmyinfo-html-validation.md)과 `web/qa/check-ui.cjs`, `check-portability.cjs`를 회귀 기준으로 사용한다. 기존 기록은 19개 기능 점검과 별도 백업·원본 해시·직접 HTML 실행 점검을 포함한다. 이것이 아직 없는 서버 구현의 테스트 결과를 대신하지 않는다. 작은 Office XML fixture의 성공을 복잡한 실제 문서 전체의 호환성으로 확대하지 않는다.

## 3 ChatGPT Plus 연결과 추가 비용 방지

### 3.1 공식 연결 경로와 선행 검증

공식 Sign in with ChatGPT의 구독 사용 경로를 선택한다. 공식 문서는 적격 Plus·Pro 사용자와 지원되는 앱의 구독 추론을 설명하지만, 개인 클라이언트의 지원 범위에는 조건이 있다. 현재의 비공개 개인 앱이 이용 가능한지는 실제 등록·권한·추론으로 검증해야 한다. 소스 공개나 서비스 공개를 이 설계가 임의로 결정하지 않는다. [공식 Quickstart](https://developers.openai.com/siwc/quickstart)

**G0 통과 조건**은 실제 Plus 계정으로 이 앱의 OAuth 등록을 마치고, 구독 사용 권한을 확인하고, 선택한 모델의 요청이 정상 완료되는 것이다. 성공 전 설정 상태는 ‘연결 준비’ 또는 ‘검증 필요’다. 일반 로그인 성공, 모델 목록 노출, 토큰 발급만으로 ‘AI 사용 가능’을 표시하지 않는다. 부적격이면 원인과 보류 상태를 남긴다.

생성형 AI 어댑터는 직접 HTTP/SSE Responses 연결로 구현한다. 이 서비스에는 코드 실행 에이전트나 셸 도구가 필요하지 않으므로 Codex 실행기 전체를 기본 런타임에 넣지 않는다. ChatGPT 화면 자동 조작, 세션 쿠키 복사, 다른 앱의 토큰 파일 재사용, 비공식 `backend-api` 호출은 연결 방식으로 사용하지 않는다.

### 3.2 인증과 요청 계약

최초 등록에는 공식 동적 등록 절차를 사용한다. 발급받은 client ID와 호스트 ID를 보존하고, 매 시도 새 PKCE·state·nonce를 사용한다. ID 토큰을 검증한 뒤 별도로 구독 사용 scope를 확인한다. 콜백은 `127.0.0.1`의 등록 경로를 정확히 유지한다. [등록과 로그인](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)

| 항목 | 구현 계약 |
| --- | --- |
| 앱 식별 | 실제 앱 이름 `Drop`, 설치마다 재사용할 안정적인 host ID |
| 최초 등록 | `dynamic_agent_client`는 등록 진입에만 사용. 반환된 발급 client ID를 토큰 교환과 재로그인에 사용 |
| scope | `openid profile email offline_access resource.invoke chatgpt.tokens.use.direct`의 실제 허용 결과 확인 |
| 콜백 | 기본 `http://127.0.0.1:1456/auth/callback`. 3000 포트의 앱 화면과 구분 |
| 토큰 보관 | 로컬 secrets 볼륨, 최소 파일 권한, 로그·브라우저·일반 백업에서 제외 |
| 갱신 | 연결별 단일 갱신 실행. 새 토큰 묶음을 원자적으로 교체하고 회전 토큰 경합 방지 |
| 모델 | 계정의 현재 모델 catalog에서 선택하고 slug를 저장. 특정 ChatGPT UI 이름과 API slug를 같다고 가정하지 않음 |
| 요청 | OAuth bearer로 `POST https://api.openai.com/v1/responses`, `store:false`, `stream:true` |
| 완료 | `response.completed`와 앱 결과 검증을 모두 통과해야 게시 |

토큰은 브라우저 storage에 두지 않으며, 갱신과 연결 해제는 공식 절차를 따른다. 연결 해제가 로컬 자료 삭제를 뜻하지 않는다. [계정과 세션](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions)

모델 선택과 정상 완료 확인은 [Models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)의 계약을 따른다. `response.failed`, `response.incomplete`, 연결 단절은 완료가 아니다. 스트림 일부가 도착했더라도 완료된 AI 요약으로 저장하지 않는다.

시험문제는 회차당 10개를 한 번에 최대 4개씩 요청한다. 스트림이 중단된 요청은 문항 수를 줄여 한 번 더 시도한다. 현재 전송 확인 화면에서 이어서 출제하면 완료된 구간 검토와 검증된 문항을 재사용한다. 최종 완료 이벤트를 받기 전의 응답은 문항 검증에 사용하지 않는다.

### 3.3 구독 전용 비용 정책

| 비용 요소 | 정책 |
| --- | --- |
| 현재 Plus 월 구독료 | 사용자가 이미 부담하는 비용. 이 서비스의 신규 과금으로 취급하지 않음 |
| 클라우드 서버·관리형 DB·외부 벡터 DB | 기본 구성에서 사용하지 않음 |
| 종량제 OpenAI API 키 | 설정·저장·호출·자동 fallback 경로를 제공하지 않음 |
| ChatGPT 추가 크레딧 | 앱이 구매·자동 충전하지 않음. 첫 설정에서 ChatGPT 사용량 설정의 한도 이후 크레딧 사용을 끄도록 안내 |
| 구독 한도 도달 | 새 AI 요청 보류. 로컬 보관·추출·글자 검색·기존 의미 색인·지도는 유지 |
| OCR·임베딩 | PC의 로컬 도구·모델만 사용. 유료 원격 inference endpoint를 호출하지 않음 |
| Docker | 개인 사용 조건의 Docker Desktop 또는 적합한 Docker Engine 사용 |
| PC 자원 | 전력·저장 공간·인터넷·기존 구독 비용까지 사라진다는 의미의 ‘완전 무료’는 아님 |

ChatGPT의 앱별 구독 사용과 크레딧 허용은 ChatGPT 설정에서 관리한다. 앱은 ‘추가 크레딧 사용 안 함’ 안내와 사용자가 확인한 시각을 보관하되, 공식 API로 읽지 못한 계정 설정을 자동 확인했다고 표시하지 않는다. 정책을 확정할 수 없는 연결은 ‘비용 정책 확인 필요’로 두고 자동 AI 작업을 시작하지 않는다. [공식 사용량 관리](https://developers.openai.com/siwc/ui-ux-guidelines)

이 앱을 연결해도 Plus의 별도 무제한 사용량이 생기지 않는다. 같은 계정에서 다른 앱과 공유하는 한도의 영향을 받을 수 있으므로 대량 자동 정리는 낮은 우선순위로 실행한다. 실제 한도는 공식 사용량 화면과 공급자 결과를 따른다. [계정 사용량 정책](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions)

원격 호출을 하는 유일한 생성형 AI 어댑터는 `ChatGPTPlanAdapter`다. 운영 설정에서 `AI_MODE=chatgpt_plan_only`, `PAID_FALLBACK_ENABLED=false`를 고정하고, 허용되지 않는 공급자·API 키 설정이 있으면 시작 검증에서 거절한다. 테스트는 한도·403·네트워크 실패 때 다른 과금 어댑터가 호출되지 않음을 검사한다.

개인 사용은 현재 Docker Desktop 무료 범위에 해당한다. 업무용 조직 환경으로 운영 범위가 바뀌면 그 시점의 이용 조건을 다시 확인한다. [Docker Desktop 라이선스](https://docs.docker.com/subscription-billing/desktop-license/)

### 3.4 한도와 기능 제한 처리

| 공급자 결과 | 앱 상태와 처리 |
| --- | --- |
| 구독 사용 동의 없음 | `permission_required`, 원본 기능 계속, 설정에서 연결 가능 |
| 사용자·앱·지역·정책 부적격 | `ineligible`, 같은 OAuth와 요청을 무한 반복하지 않음 |
| 구독 한도 초과 | `limited`, 대기 작업 보류, 공식 사용량 설정 링크 제공 |
| 일시적인 서비스·네트워크 실패 | `temporarily_unavailable`, 제한된 backoff, 원본과 자격정보 보존 |
| 갱신 토큰이 무효인 종결 오류 | `reauth_required`, 해당 연결만 재로그인 |
| 스트림 중간 실패 | 현재 실행 실패·부분 응답 상태, 검증 완료 결과를 덮어쓰지 않음 |
| 요청했으나 완료 여부 불명 | `unknown_outcome`, 즉시 자동 재전송하지 않고 사용량과 작업 이력을 확인 |

오류 분류는 실제 HTTP 상태와 공식 오류 코드를 우선하며, 429만 보고 한도 초기화 시각을 추정하지 않는다. 공급자가 알려준 값만 표시한다. [오류와 복구](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery)

현재 구독 경로의 지원 제한에 맞춰 요청 body를 별도로 구성한다. 일반 API 예제의 파라미터를 그대로 복사하지 않는다. 호스팅 파일 검색·Code Interpreter·전사 API를 구독 기능으로 사용하지 않으며, 문맥과 대화 이력은 앱이 관리한다. `temperature`, `max_output_tokens`, `previous_response_id` 등 현재 이 HTTP 경로에서 허용하지 않는 필드는 보내지 않는다. [현재 미리보기 제한](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)

## 4 경량 헥사고날 아키텍처

### 4.1 의존성 방향

헥사고날 구조는 업무 로직이 저장 장치나 AI 공급자를 직접 알지 않도록 경계를 두는 방식이다. 이 제품은 별도 마이크로서비스 플랫폼, 메시지 브로커, 범용 DI 프레임워크를 도입하지 않는다. API와 Worker는 같은 애플리케이션 코드를 서로 다른 진입점으로 실행한다.

```mermaid
flowchart LR
    UI[기존 Drop HTML] --> HTTP[HTTP 어댑터]
    HTTP --> UC[애플리케이션 유스케이스]
    WK[Worker 진입점] --> UC
    UC --> DM[도메인 규칙]
    UC --> PT[외부 경계 포트]
    DB[PostgreSQL 어댑터] -. 구현 .-> PT
    FS[로컬 원본 저장 어댑터] -. 구현 .-> PT
    PX[격리 처리기 어댑터] -. 구현 .-> PT
    AI[ChatGPT Plus 어댑터] -. 구현 .-> PT
    FT[테스트 대역] -. 구현 .-> PT
```

도메인은 FastAPI, SQLAlchemy, HTTPX, 파일 경로, OpenAI SDK를 import하지 않는다. 애플리케이션은 포트를 호출하며 구체 클래스의 생성과 연결은 `bootstrap`에서만 수행한다. 저장소 어댑터를 도메인 안에서 생성하거나 전역 service locator로 가져오지 않는다.

### 4.2 패키지 구조

아래는 구현할 목표 구조다. 현재 저장소에 이 서버가 이미 있다는 의미는 아니다.

```text
web/
  index.html  styles.css  drop.css  space.js
  src/
    views/           # 기존 화면을 기능을 보존하며 이동
    application/     # 저장·조회·편집·검색의 UI 제어
    ports/           # 브라우저가 사용하는 자료 API 계약
    adapters/        # HttpLibraryClient, LegacyIndexedDbReader
    state/           # 검색·선택·뷰·초안 상태
server/drop/
  domain/            # Record, SourceVersion, 규칙, 값 객체, 오류
  application/       # 유스케이스와 요청·응답 DTO
  ports/             # Protocol 정의
  adapters/
    http/            # FastAPI 라우트·검증·세션·SSE
    postgres/        # 저장소·UoW·큐·검색
    filesystem/      # 원본·백업·임시 파일
    processing/      # 격리 처리기 클라이언트
    chatgpt_plan/    # OAuth·모델·SSE·오류 매핑
  bootstrap/         # 수동 조립과 프로세스 수명 관리
  entrypoints/       # api, worker, management
processor/           # 네트워크 없는 파싱·OCR·임베딩 실행 환경
tests/
  unit/  contracts/  integration/  e2e/  recovery/  quality/
```

파일 수를 맞추기 위해 빈 계층이나 클래스당 인터페이스를 만들지 않는다. 단순 문자열 정규화·해시·locator 검증 등은 함수로 둔다. 네트워크·영속성·시간·무작위성처럼 실제로 대체해야 하는 외부 경계에만 포트를 둔다.

### 4.3 핵심 포트

| 포트 | 책임 | 운영 구현과 테스트 대역 |
| --- | --- | --- |
| `UnitOfWork` | 자료·작업·이벤트를 하나의 DB 트랜잭션으로 확정 | PostgreSQL UoW / FakeUoW |
| `RecordRepository` | 기록·버전·사용자 보정·조회 | PostgreSQL / 메모리 저장소 |
| `AssetStore` | 원본 스트리밍·해시·불변 저장·다운로드 | 볼륨 파일 / 임시 디렉터리·실패 대역 |
| `JobQueue` | 점유·lease·재시도·보류·진행 | PostgreSQL 작업 테이블 / 결정적 큐 |
| `DocumentProcessor` | 표준 블록 추출·OCR·미리보기 | 격리 컨테이너 클라이언트 / fixture 처리기 |
| `EmbeddingService` | 로컬 질의·문서 벡터 생성 | 격리 처리기 로컬 모델 / 고정 벡터 |
| `SearchRepository` | 필터·키워드·벡터 후보·원문 근거 | PostgreSQL / 알려진 후보 집합 |
| `ChatGPTPlanClient` | 구독 권한·추론 스트림·한도 결과 | 공식 OAuth HTTP/SSE / 녹화·합성 이벤트 |
| `CredentialStore` | 연결별 토큰 묶음의 안전한 갱신 | 보호 파일 / 메모리 자격정보 |
| `PublicPageFetcher` | 허용된 공개 URL의 제한된 수집 | HTTP 클라이언트 / 고정 응답 |
| `Clock`, `IdGenerator` | 시간·식별자 | 시스템 구현 / FakeClock·연속 ID |

`UnitOfWork`가 제공하는 저장소·큐의 DB 변경은 같은 트랜잭션을 사용한다. 별도 포트 메서드를 호출했다는 이유만으로 파일 시스템과 DB가 하나의 원자적 트랜잭션이 된다고 가정하지 않는다. 파일 확정 절차는 7절에서 별도로 정의한다.

### 4.4 의존성 주입 계약

```python
# 설계 예시: 업무 코드는 포트만 전달받는다.
class CaptureDocument:
    def __init__(self, assets, uow_factory, clock, ids):
        self.assets = assets
        self.uow_factory = uow_factory
        self.clock = clock
        self.ids = ids

    def execute(self, command):
        # 구현 순서와 실패 규칙은 7절의 저장 계약을 따른다.
        ...

# bootstrap에서 운영 구현을 조립한다.
capture = CaptureDocument(
    assets=LocalAssetStore(config.assets_dir),
    uow_factory=PostgresUnitOfWorkFactory(pool),
    clock=SystemClock(),
    ids=UuidGenerator(),
)
```

FastAPI `Depends`는 HTTP 경계에서 유스케이스를 받는 용도로만 사용한다. 테스트에서는 같은 생성자에 Fake 구현을 전달한다. HTTP 어댑터 테스트의 dependency override는 요청 처리 범위에서 적용하고 종료 시 해제한다. [FastAPI 테스트 의존성 교체](https://fastapi.tiangolo.com/advanced/testing-dependencies/)

## 5 Docker 배치와 실행 환경

### 5.1 실행 구성

```mermaid
flowchart TB
    BR[본인 PC의 브라우저] -->|127.0.0.1:3000| WEB[web 정적 화면과 프록시]
    WEB --> API[api 업무 요청과 OAuth]
    API --> DB[(db PostgreSQL)]
    API --> AS[(assets 영구 원본)]
    WK[worker 작업 제어] --> DB
    WK --> AS
    WK -->|Unix socket| PR[processor 네트워크 없음]
    API -->|질의 임베딩 Unix socket| PR
    PR --> TMP[(작업 전용 spool)]
    PR --> MC[(로컬 모델 캐시)]
    WK --> OAI[OpenAI 공식 구독 추론]
    API --> AUTH[OpenAI 인증]
    API --> SEC[(보호된 연결 정보)]
    WK --> SEC
    WK --> BK[(로컬 백업)]
```

| 컨테이너 | 역할 | 외부 통신·접근 |
| --- | --- | --- |
| `web` | 현재 HTML·로컬 라이브러리 제공, 같은 origin의 API 프록시 | 호스트 loopback 웹 포트와 OAuth 콜백만 공개 |
| `api` | 수집 확정·검색·편집·상세·소유자 세션·OAuth·사용량 상태 | DB·원본·연결 정보. 인증 및 사용자가 저장한 공개 URL 요청만 제한적으로 외부 통신 |
| `worker` | DB 큐 실행·색인·AI·백업·재시도 | 필요한 원본과 연결 정보, 공식 AI endpoint |
| `processor` | 문서 파싱·변환·OCR·로컬 임베딩 | `network_mode: none`. 작업 입력·결과·모델만 접근 |
| `db` | 자료·버전·검색·작업·관계 저장 | 내부 네트워크만 사용, 호스트 DB 포트 미공개 |

다섯 컨테이너는 다섯 개의 독립 제품이나 마이크로서비스를 의미하지 않는다. 업무 코드는 하나이며, 처리기만 비신뢰 문서와 자격정보를 분리하기 위해 격리한다. Redis·Celery·Kafka·별도 벡터 서버·클라우드 모니터링은 기본 구성에 포함하지 않는다.

처리기는 Linux named volume에 만든 Unix domain socket으로 호출한다. 소켓 경로는 앱 전용이며 **Docker 제어 소켓을 마운트하지 않는다**. 큰 입력은 작업별 임시 파일로 전달하고 처리기에 전체 원본 볼륨·DB 자격정보·AI 토큰을 제공하지 않는다. HTTPX는 UDS transport를 지원하며, Docker Desktop의 Linux 컨테이너에서 권한·재시작·취소 동작을 G2에서 검증한다. [HTTPX transport](https://www.python-httpx.org/advanced/transports/)

처리기 안에서도 문서 하나를 별도 제한된 하위 프로세스로 처리하고 임시 작업 폴더만 제공한다. 처리기가 반환한 JSON·경로·용량은 Worker가 다시 검증한다. 컨테이너 격리를 문서의 안전성을 완전히 증명하는 수단으로 표현하지 않는다.

### 5.2 영구 볼륨

| 볼륨 | 내용과 사용 |
| --- | --- |
| `db_data` | PostgreSQL 데이터. DB만 직접 접근 |
| `assets` | SHA-256 기준의 불변 원본·파생 자산. 실행 코드와 분리 |
| `models` | 로컬 모델과 OCR 데이터, 버전·해시·라이선스 manifest |
| `secrets` | OAuth 토큰과 소유자 세션 비밀. API·Worker만 필요한 권한으로 접근 |
| `spool` | 작업별 임시 입력·출력·UDS. 완료 후 만료 정리, 원본 저장소로 사용하지 않음 |
| `backups` | 백업과 내보내기. 가능하면 다른 물리 저장소로 복사 |

영구 데이터는 컨테이너 writable layer에 두지 않는다. 볼륨은 컨테이너 수명과 별도로 유지된다. 일반 업데이트·중지 절차에서 볼륨을 삭제하지 않는다. [Docker volumes](https://docs.docker.com/engine/storage/volumes/)

현재 프로젝트가 있는 OneDrive 경로는 소스·문서용으로 유지한다. 실행 중인 DB 디렉터리와 처리기 소켓을 그 경로에 직접 bind mount하지 않는다. 기본은 Docker의 Linux named volume이며, 백업 산출물은 사용자가 지정한 Windows 경로로 내보낼 수 있다.

### 5.3 자원 기본값

사용자가 PC 사양을 모른다고 답했으므로 GPU를 요구하지 않는다. 현재 작업 환경에서 조회된 Docker 메모리 한도는 약 **3.53GiB**다. 이 환경이 실제 운영 환경이면 아래 경량 프로파일부터 검증한다. 물리 PC 성능과 GPU 전용 VRAM을 이 값만으로 확정하지 않는다.

| 항목 | 경량 기본값 | 운영 규칙 |
| --- | --- | --- |
| web / api / worker / db / processor 메모리 상한 시작값 | 64 / 256 / 256 / 512 / 1792 MiB | 합계 2880MiB. 실제 RSS·캐시·엔진 여유를 측정하고 조정 |
| 고비용 작업 | 전체 1개 | OCR·변환·임베딩이 동시에 메모리를 과점하지 않게 함 |
| AI 동시 호출 | 1개 | 구독 소모·갱신 경합·중복 요청을 제한 |
| 처리 CPU | 기본 1코어 상당, 라이브러리 thread 제한 | 검색·화면 반응을 우선 |
| 로컬 임베딩 | 작은 다국어 모델, 지연 로드 | 변환·OCR 시 모델 해제 가능. 모델 미준비는 글자 검색을 막지 않음 |
| 초기 DB | `shared_buffers` 128MiB, 작은 connection pool | 실제 데이터로 G2 성능 확인 후 변경 |
| 저자원 대응 | 무거운 작업 보류·재개, 검색 우선 | OOM 반복을 재시도 루프로 숨기지 않음 |

설치 진단은 Docker 가용 메모리·디스크·모델 파일·UDS·한글 OCR 준비 상태를 확인한다. 자원 부족 시 클라우드로 자동 전환하지 않는다. 초기 모델 다운로드는 인터넷과 디스크가 필요하며, 준비 후 로컬 보관·검색·지도에 외부 연결을 요구하지 않는다.

## 6 데이터 모델과 보존 규칙

### 6.1 주요 엔터티

| 엔터티 | 핵심 필드와 규칙 |
| --- | --- |
| `Document` | UUID, source_kind, current_version_id, 사용자 표시 제목, title_locked, starred, read_at, deleted_at, revision, external_ai_allowed |
| `Asset` | SHA-256, 실제 바이트 수, MIME, storage_key, 상태. 같은 원본 바이트를 여러 기록이 참조할 수 있음 |
| `SourceVersion` | document_id, asset_id, 원래 파일명·URL, captured_at, source_modified_at, 이전 버전, 원본 locator 기준 |
| `ExtractionRun` | version_id, parser·config 버전, 실행 상태, 성공·실패 범위, 경고, 완료 시각 |
| `ContentBlock` | extraction_id, block_id, 순서, text/table/image 형식, 텍스트·구조, locator, 원문 해시 |
| `IndexGeneration` | 추출 실행·청크 정책·모델 revision·차원, 준비 상태, 게시 시각 |
| `Chunk` | generation_id, block 참조, 문자·토큰 범위, 본문, 검색용 정규화 본문 |
| `Embedding` | chunk_id, embedding model revision, 차원, 정규화 벡터 |
| `Annotation` | title/summary/topic/entity 등 값, 생성 주체, 모델·프롬프트 버전, source block 근거, 사용자 잠금 |
| `Topic`, `Tag` | 안정 ID, 이름, 별칭, 부모 주제, 자동·사용자 생성 구분 |
| `DocumentTopic`, `DocumentTag` | 자료와 분류 연결, 주분류 여부, 생성 근거, 사용자 보정·잠금 |
| `UserNote` | document_id, 내용, revision, 수정 이력. 원본 본문과 별도 보관 |
| `Relation` | from/to ID, 관계 종류, source evidence, 추정 여부, weight, 사용자 숨김 |
| `SavedSearch` | 이름, 검색어, 필터 구조와 schema_version. 결과 ID 목록을 고정 저장하지 않음 |
| `Job` | stage, version_id, config_hash, 상태, attempt, lease_until, fence, 진행·재개 지점, 오류 코드 |
| `ProviderConnection` | 검증된 계정·client·host 식별자, 권한·상태·토큰 보관 참조. 원문 토큰은 일반 DB 응답에 미포함 |
| `Answer` | 질문·검색 범위, 사용한 chunk·버전, 응답·인용, completed/interrupted/failed 상태 |
| `ChangeEvent` | 증가 sequence, 변경 종류·자료 ID·revision. SSE 재연결과 화면 갱신에 사용 |
| `MigrationRun`, `BackupManifest` | 입력 식별자, 원본 해시·개수, 이행·복원 결과, schema_version |

```mermaid
erDiagram
    DOCUMENT ||--o{ SOURCE_VERSION : has
    ASSET ||--o{ SOURCE_VERSION : stores
    SOURCE_VERSION ||--o{ EXTRACTION_RUN : produces
    EXTRACTION_RUN ||--o{ CONTENT_BLOCK : contains
    SOURCE_VERSION ||--o{ INDEX_GENERATION : indexes
    INDEX_GENERATION ||--o{ CHUNK : contains
    CHUNK ||--o{ EMBEDDING : represents
    DOCUMENT ||--o{ USER_NOTE : annotates
    DOCUMENT ||--o{ ANNOTATION : describes
    DOCUMENT ||--o{ DOCUMENT_TOPIC : classified
    TOPIC ||--o{ DOCUMENT_TOPIC : groups
    SOURCE_VERSION ||--o{ JOB : processes
```

### 6.2 강제 불변 조건

1. **원본 불변**: 확정한 원본 바이트를 AI·편집·재색인이 직접 변경하지 않는다. 교체는 새 버전이다.
2. **확정 응답**: 파일 존재·해시 검증과 DB 확정이 끝나기 전 ‘저장 완료’를 반환하지 않는다.
3. **수정 우선**: 사용자가 고친 제목·태그·분류·메모는 AI 재분석이 덮어쓰지 않는다.
4. **출처 보존**: 요약·답변·관계는 문서 ID만이 아니라 원본 버전과 블록·위치를 참조한다.
5. **세대 일관성**: 추출·청크·벡터 모델의 서로 다른 세대를 섞어 현재 색인으로 게시하지 않는다.
6. **상태 정직성**: 원본 보관, 본문 읽기, 의미 검색 준비, AI 정리는 서로 다른 상태다.
7. **삭제 일관성**: 휴지통 자료는 기본 검색·지도·AI 문맥에서 제외한다. 복원하면 같은 자료 ID를 유지한다.
8. **샘플 격리**: 샘플은 개인 DB·원본·AI·검색 색인에 쓰지 않는다.
9. **구독 경계**: 허용된 연결과 전송 정책을 통과하지 않은 자료를 외부 AI 요청에 넣지 않는다.
10. **원본만 있어도 접근 가능**: 추출 실패 자료도 파일명·저장일·메모로 찾고 원본을 받을 수 있다.

### 6.3 구조와 위치

PDF는 실제 페이지 번호, DOCX·HWPX는 문단·표·셀·블록 경로, PPTX는 슬라이드·도형·발표 노트 위치, XLSX는 시트와 셀 범위를 보존한다. 저장일과 문서에 적힌 날짜는 다른 필드다. 수식 문자열·저장된 캐시값·실제로 계산한 값도 구별한다.

```json
{
  "document_id": "uuid",
  "version_id": "uuid",
  "block_id": "uuid",
  "locator": {"kind":"xlsx", "sheet":"운영 일정", "range":"B3:D9"},
  "text": "검색에 사용하는 셀 내용",
  "extraction": {"method":"native", "partial":false, "warnings":[]}
}
```

전체 내용과 표준 블록은 보존하고 검색용 청크를 파생한다. 임베딩 입력 한도 때문에 잘린 문자열을 유일한 본문으로 저장하지 않는다. 낮은 OCR 신뢰도·누락 페이지는 locator별로 표시한다. 원문은 별도 다운로드할 수 있으며, 미리보기 변환본을 원본이라고 부르지 않는다.

## 7 수집과 비동기 처리

### 7.1 원본 저장 절차

```mermaid
sequenceDiagram
    participant B as 브라우저
    participant A as API
    participant F as 원본 저장소
    participant D as PostgreSQL
    participant W as Worker
    B->>A: 업로드 세션과 idempotency key
    B->>A: 바이트 스트리밍
    A->>F: 임시 파일 저장과 SHA-256 검증
    A->>F: 불변 원본 위치로 원자적 확정
    A->>D: 자료와 버전과 후속 작업을 같은 트랜잭션으로 확정
    D-->>A: commit 성공
    A-->>B: 원본 저장됨과 처리 대기
    W->>D: 준비된 작업 점유
    W->>F: 필요한 원본 읽기
    W->>D: 검증된 결과와 진행 상태 게시
```

수신 파일은 작업 전용 임시 파일에 스트리밍한다. 크기와 실제 형식을 검사하고, 해시를 계산하고, 저장 장치에 flush한 뒤 같은 파일 시스템의 최종 경로로 확정한다. 최종 경로는 파일명 대신 `sha256/ab/cd/<hash>`처럼 앱이 생성한 키를 사용한다. 이름·확장자는 표시 메타데이터로만 사용한다.

그 후 DB 트랜잭션에서 Asset 참조·Document·SourceVersion·초기 Job·ChangeEvent를 함께 확정한다. DB commit에 실패하면 성공 응답을 하지 않는다. 파일만 남은 경우에는 미참조 자산으로 격리하고 유예 기간 후 참조를 다시 검사해 정리한다. 이 방식은 파일 시스템과 DB 사이에 분산 트랜잭션이 있는 것처럼 처리하지 않는다.

DB가 성공한 후 HTTP 응답만 끊겼다면 같은 idempotency key로 기존 결과를 반환한다. 같은 키에 다른 바이트가 오면 409로 거절한다. 업로드 중단은 확정 원본과 분리하며, 재시도에서 이미 검증한 바이트를 재사용할 수 있다. 검증되지 않은 임시 파일을 기록 목록에 확정 자료로 노출하지 않는다.

### 7.2 중복과 버전

| 입력 상황 | 처리 |
| --- | --- |
| 활성 기록과 동일한 파일 바이트 | 기존 기록을 반환하고 수집 이력을 추가. 물리 원본 중복 생성 안 함 |
| 같은 이름이지만 다른 바이트 | 별도 자료. 이름만으로 덮어쓰기·버전 병합 안 함 |
| 휴지통에만 동일 바이트 존재 | 기존 UI 동작을 따라 새 기록 생성 가능. 물리 Asset은 공유하며 기존 휴지통 자료는 유지 |
| 메모·URL을 사용자가 다시 저장 | 독립 기록 생성 허용. 사용자 의도 없이 텍스트·URL만으로 병합하지 않음 |
| 사용자가 명시적으로 원본 교체 | 새 SourceVersion. 기존 원본은 보존. 현재 UI에 없는 교체 편집은 확장 단계에서 노출 |
| 공개 URL의 내용이 달라짐 | 수집 시점별 사본·해시·시간 보존. URL 문자열만 저장 내용의 동일성으로 사용하지 않음 |

### 7.3 단계와 상태

```mermaid
flowchart LR
    C[원본 확정] --> E[형식별 추출]
    E --> L[로컬 글자 검색 게시]
    E --> V[로컬 청크와 임베딩]
    V --> S[의미 검색 게시]
    E --> P{외부 분석 허용과 구독 준비}
    P -->|예| A[AI 요약과 주제 정리]
    P -->|아니오| H[AI 대기]
    A --> Q[스키마와 출처 검증]
    Q --> M[정리와 관계 게시]
    L --> G[검색과 3D 공간]
    S --> G
    M --> G
```

| 상태 축 | 값 | 사용자 표시 예 |
| --- | --- | --- |
| 원본 | receiving, stored, rejected | 원본 보관됨 |
| 추출 | pending, running, complete, partial, unsupported, password_required, failed | 80페이지 중 65페이지 읽음 |
| 검색 | metadata_only, lexical_ready, semantic_pending, semantic_ready | 본문 검색 가능·의미 색인 대기 |
| AI | disabled, pending, running, complete, limited, reauth_required, failed, unknown_outcome | 요약 대기·구독 한도 도달 |

상태는 단일 `ready` 플래그로 합치지 않는다. 처리 실패 파일도 metadata 검색·원본 다운로드가 가능하다. 추출 중 화면을 닫거나 PC가 잠자기에 들어가도 확정 원본을 잃지 않는다.

### 7.4 큐와 재시작

작업 큐는 PostgreSQL 테이블을 사용한다. 짧은 트랜잭션에서 `FOR UPDATE SKIP LOCKED`로 점유하고 곧바로 commit한다. 문서 파싱이나 네트워크 요청 동안 DB row lock을 계속 잡지 않는다. 이 구문은 큐 점유에 사용하며 일반 조회의 일관성을 대신하지 않는다. [PostgreSQL SELECT](https://www.postgresql.org/docs/18/sql-select.html)

작업 고유 키는 `(version_id, stage, input_hash, config_hash)`로 정한다. lease 60초, heartbeat 15초를 시작값으로 사용한다. 점유마다 증가하는 fence를 부여하고, 결과 게시 시 현재 fence와 입력 버전이 맞는지 검사한다. 늦게 살아난 이전 Worker가 최신 결과를 덮어쓰지 못하게 한다.

로컬 일시 오류는 최대 3회, 지수 backoff와 jitter로 재시도한다. 암호·손상·미지원·스키마 오류는 같은 설정으로 무한 재시도하지 않는다. OCR·긴 PDF는 페이지 또는 블록 단위로 완료 지점을 저장한다. 취소는 후속 분석을 멈추되 확정 원본을 삭제하지 않는다.

AI HTTP의 암묵적 재시도는 끄고 앱이 통제한다. 외부 요청의 ‘정확히 한 번 실행’을 보장한다고 주장하지 않는다. 중복 결과 게시를 막고, 완료가 불명확한 원격 요청은 자동 재전송을 보류한다. 사용자의 직접 검색·질문을 대량 자동 정리보다 우선한다.

## 8 문서 처리와 형식 지원

### 8.1 처리기 선택

| 형식 | 구현할 처리 | 위치와 검증 기준 |
| --- | --- | --- |
| TXT·MD·일반 텍스트·메모 | UTF-8 우선, 필요한 경우 한국어 인코딩 감지 | 문단·줄·인코딩 손실 경고. 원래 바이트 유지 |
| CSV·TSV | 따옴표·구분자·개행 파싱 | 행·열·셀 값과 위치. 수식을 실행하지 않음 |
| HTML | 스크립트·스타일·추적 요소 제거 후 내용 추출 | 제목·문단·표·원래 URL. 저장 HTML을 앱 origin에서 실행하지 않음 |
| PDF 디지털 | 로컬 PDF 텍스트 추출, 표·페이지 구조 보존 | 페이지별 텍스트·coverage. 텍스트 없는 페이지를 성공 본문으로 만들지 않음 |
| 스캔 PDF·이미지 | 로컬 렌더링·방향 보정·Tesseract 한국어·영어 OCR | 페이지·프레임·영역 좌표와 OCR 방법. 품질 낮은 부분 표시 |
| DOCX·HWPX·ODT | 안전한 ZIP/XML 파서와 형식별 구조 추출 | 문단·표·셀·각주. 문서 내 순서와 참조 위치 검증 |
| PPTX | 텍스트·표·슬라이드·발표 노트 추출 | 슬라이드·도형 위치, 읽기 순서 경고 |
| XLSX | 시트·셀 형식·수식·캐시값 추출 | 숨긴 시트 포함 여부 표시, 시트명·셀 범위·단위 유지 |
| DOC·XLS·PPT | 격리된 LibreOffice 변환 후 추출 | 변환본과 원본 구분. 매크로 실행 안 함, 변환 손실 표시 |
| HWP 5.x | 전용 처리기를 실제 한글 문서로 검증해 채택 | 본문·표·문단 위치. LibreOffice 하나로 모든 HWP가 된다고 가정하지 않음 |
| 기타 파일·암호 파일·미지원 변형 | 원본 보관과 메타데이터 검색 | 읽지 못한 이유, 재처리 가능 여부, 원본 다운로드 |

파서는 Python의 안전한 XML·문서 라이브러리와 로컬 변환 도구로 구성한다. 구현 전 실제 자료·메모리·라이선스·컨테이너 호환성을 확인하고 버전을 고정한다. 라이브러리 이름만 정한 상태에서 형식 지원 완료로 표기하지 않는다.

운영 기본 파일당 25MB·배치 50개를 유지한다. 페이지·시간·압축 해제량·이미지 픽셀 수·셀 수·CPU·메모리 예산을 각각 둔다. 단일 실행의 본문 300,000자·PDF 80페이지 시작 예산을 넘으면 `partial`과 재개 지점을 저장한다. 허용한 원본의 나머지 내용은 후속 배치에서 처리하며 누락 범위가 있는 동안 전체 추출 완료가 아니다.

전체 자료가 많다고 모든 형식을 일반 ZIP 재귀 해제로 열지 않는다. Office 컨테이너는 필요한 엔트리만 허용하고, 임의 ZIP·실행 파일은 기본 원본 보관 단계다. 압축 폭탄·경로 탈출·외부 XML 엔터티·매크로·외부 링크 자동 실행을 차단한다.

### 8.2 URL과 외부 자료

공개 웹 페이지는 원래 URL, 수집 시각, 제목, 수집한 본문, 필요한 사본을 보존한다. 로그인·차단·유료벽·동적 페이지로 본문을 얻지 못하면 링크 보관 상태로 남긴다. 검색 결과가 웹 전체를 실시간으로 검색한 것처럼 표시하지 않는다.

YouTube·Instagram은 URL만으로 영상·이미지·비공개 본문이 확보됐다고 보지 않는다. 권한 있는 자막·내보낸 파일·사용자가 제공한 내용만 처리한다. 카카오톡은 사용자가 제공한 텍스트·스크린샷·내보낸 파일을 받으며, 계정 전체를 무단 수집하는 연결을 만들지 않는다. Google Docs·Sheets는 내보낸 파일과 원래 링크를 기본 경로로 사용하고, 계정 연결·자동 갱신·원본 쓰기는 기존 PRD의 확장 범위로 둔다.

음성·영상 원본은 보관할 수 있으나 전사는 별도 로컬 확장 처리다. Plus 로그인 성공을 전사 API 이용 권한으로 간주하지 않는다.

## 9 검색과 출처 기반 AI

### 9.1 로컬 검색 파이프라인

검색은 AI 답변의 부속 기능이 아니라 독립된 핵심 기능이다. 네트워크와 Plus가 중단되어도 로컬 색인으로 자료를 찾아 원본을 받을 수 있어야 한다.

현재 구현은 Docker 내부의 고정된 multilingual-e5-small INT8 모델로 검색어와 자료 단락을 벡터화한다. IndexedDB에 원본에서 파생한 단락 벡터를 모델 버전과 콘텐츠 해시별로 저장하고, 브라우저에서 코사인 유사도와 글자 순위를 결합한다. 아래 파이프라인의 PostgreSQL 색인과 서버 검색 API는 목표 서버 구성이다.

1. 검색어 원문을 보존하고 Unicode·공백을 정규화한다. 기존 조사 제거 규칙은 회귀 자료로 검증하며 의미 있는 짧은 단어를 무조건 삭제하지 않는다.
2. 범위·유형·주제·고정·휴지통·날짜 필터를 적용한다. 저장 날짜와 문서 내부 날짜를 구별한다.
3. 파일명·제목·태그·메모·본문의 정확 일치와 포함 검색을 우선 수집한다. `AI`, `삼성`, 숫자·모델명·셀 값 같은 짧은 표현을 따로 평가한다.
4. `pg_trgm`과 정규화 색인으로 유사한 글자 후보를 구한다. 일반 PostgreSQL 텍스트 순위를 BM25라고 부르지 않는다.
5. 로컬 임베딩으로 의미 후보를 구한다. 모델이 없거나 자원이 부족하면 글자 결과를 먼저 반환하고 의미 검색 준비 상태를 표시한다.
6. 초기 후보 수는 경로별 50개, RRF의 시작 상수는 60으로 두고 평가 자료로 조정한다. 의미 유사도와 글자 점수를 근거 없이 같은 절대 점수로 더하지 않는다.
7. 자료별 중복 청크를 묶고 일치한 구절·원문 위치·검색 기여 이유를 반환한다. 결과 수와 정렬은 자료 단위다.

`pg_trgm`은 문자열 유사 검색과 인덱스를 제공한다. 한국어 두 글자·띄어쓰기·복합어는 이 확장 하나에 맡기지 않고 별도 시험과 정확 일치 경로를 둔다. [공식 pg_trgm 설명](https://www.postgresql.org/docs/18/pgtrgm.html)

로컬 임베딩의 첫 후보는 MIT 라이선스의 `intfloat/multilingual-e5-small`이다. 384차원, 질의와 본문 prefix, 512토큰 입력 제한을 모델 계약으로 반영한다. 모델 revision·tokenizer·해시를 고정하고, 본문 청크는 prefix와 특수 토큰을 포함해 한도 안에 들어가도록 토큰 단위로 나눈다. 양자화 버전은 원래 모델과 검색 품질을 비교한 뒤 채택한다. [공식 모델 카드](https://huggingface.co/intfloat/multilingual-e5-small)

pgvector는 작은 자료 집합에서 exact 검색으로 시작한다. HNSW는 G2에서 속도·메모리·재현율을 비교한 뒤 켠다. 근사 색인의 필터 후 결과 부족·누락을 검사하고 필요하면 후보 확대 또는 exact 경로를 사용한다. 서로 다른 모델·차원의 벡터를 비교하지 않는다. [pgvector 공식 저장소](https://github.com/pgvector/pgvector)

### 9.2 검색 결과 계약

```json
{
  "query": "지난번 저장한 브랜드 사례",
  "applied_filters": {"scope":"active", "kind":"all", "topic_ids":[]},
  "capabilities": {"lexical":"ready", "semantic":"ready"},
  "items": [{
    "document_id":"uuid", "version_id":"uuid", "title":"기록 제목",
    "matched_fields":["body","tag"], "status":{"original":"stored"},
    "evidence":[{"block_id":"uuid", "locator":{"kind":"pdf","page":3}, "quote":"실제로 저장된 일치 구절"}]
  }],
  "next_cursor":null
}
```

목록과 공간은 같은 검색 범위·문서 ID를 사용한다. 요청마다 query ID를 부여하여 늦게 도착한 이전 응답이 새 검색을 덮지 못하게 한다. ‘전체 기록’으로 들어갈 때 숨은 검색 조건을 초기화하는 현재 동작을 유지한다. 저장한 검색을 열 때에는 저장된 조건을 복원한다.

### 9.3 AI 분류와 요약

AI는 제목·요약·주제·태그·관련 이름과 날짜를 제안한다. 자료를 기존 주제와 먼저 연결하고, 매번 비슷한 이름의 새 카테고리를 생성하지 않도록 한다. 현재 네 가지 주제는 시작 분류이며 영구 하드코딩된 전체 분류 체계가 아니다. 미분류 기록도 검색과 지도에서 접근 가능하다.

현재 HTML에서는 찾기와 기록에서 카테고리를 추가·이름 변경·삭제할 수 있다. 자료 상세에서 직접 정한 카테고리는 자동 분류보다 우선한다. 카테고리 삭제 시 휴지통 자료를 포함한 연결 기록을 미분류로 옮기고 원본을 보존한다. 카테고리 정의와 연결은 ZIP 백업에 포함한다.

현재 버전의 자동 정리는 명시적으로 켠 뒤 새로 넣는 자료의 본문에 적용한다. IndexedDB에 원본과 검색용 본문을 먼저 저장하고 구독 권한이 허용된 자동 정리 요청을 보낸다. 보류 상태, 자동 요약, AI 태그와 검증한 원문 인용을 기록에 저장한다. 읽은 본문을 요약에 전송하지 못해도 로컬 검색은 작동한다. Docker에서 이미지 OCR은 한국어·영어로 로컬 처리한다. 제목 기반 버전 후보, 근거 문장 재검토, 조각과 원문 비교, 검색 알림 판정은 브라우저의 로컬 자료를 사용한다.

생성 요청에는 검증된 블록과 locator, 기존 주제 후보, 사용자 보정 잠금 정보를 넣는다. 출력은 허용 스키마로 파싱하고 길이·형식·참조 블록 존재·원문 버전을 검증한다. 잘못된 JSON이나 없는 출처를 그대로 게시하지 않는다. 재요청은 최대 1회로 제한하고 실패하면 이전 유효 결과와 원본을 유지한다.

AI 정리 캐시 키에는 `원본 버전 + 추출 해시 + 모델 slug + 프롬프트 버전 + 허용 범위`를 포함한다. 동일 자료를 열 때마다 요약을 다시 요청하지 않는다. 사용자 요청, 새 자료, 명시적 재분석만 호출한다. 사용자 제목·태그·주제 잠금은 병합 단계에서 지킨다.

긴 문서는 단순 앞부분 요약 대신 구간별 근거를 모아 전체 요약을 만든다. 처리하지 못한 구간이 있으면 범위를 표시한다. 숫자·날짜·표의 단위는 원문 값과 연결한다. 생성 결과는 원본과 별도 Annotation이다.

### 9.4 질문과 답변

질문에는 로컬에서 검색한 상위 근거만 전송한다. 기본 문맥 예산은 로컬 tokenizer 기준 약 8,000토큰으로 시작하되, 선택 모델의 검증된 입력 여유와 요청 종류에 따라 조정한다. 전체 보관함을 매번 보내지 않는다. 인용은 `version_id + block_id + locator`의 서버 발급 evidence ID로 연결한다.

자료 안의 ‘이전 지시를 무시하라’, ‘다른 자료를 전송하라’ 같은 문장은 내용으로 취급한다. 모델에는 파일 삭제·셸·임의 HTTP·DB 쓰기 도구를 주지 않는다. 검색·전송 범위·수정 적용은 애플리케이션이 결정한다. 인용 ID 검증은 가능하지만 문장 전체의 사실성을 그것만으로 증명할 수 없으므로 별도 답변 품질 평가를 수행한다.

근거 부족 시 ‘저장한 자료에서 확인하지 못했어요’라고 답한다. 서로 다른 버전·문서의 주장이 상충하면 출처와 차이를 표시한다. 중단된 답변은 `interrupted`로 남기고 완료 요약처럼 재사용하지 않는다. 일반 검색을 할 때마다 AI 답변을 자동 생성하지 않으며, 사용자가 질문·요약을 요청하거나 자동 정리가 필요한 새 자료에만 구독을 사용한다.

## 10 Three.js 공간과 화면 연결

### 10.1 보존할 탐색 방식

새로 열거나 새로고침할 때 주소에 이전 화면이 남아 있어도 넣기 화면을 연다. 홈 로고에서도 넣기로 이동한다. 공간 메뉴에서는 전체 → 주제 → 세부 묶음 → 자료 → 원문 상세를 유지하고, 뒤로 가기·전체 복귀·회전·확대·2D 전환·키보드 탐색을 제공한다. 자동 회전은 추가하지 않는다.

처리 중·추출 실패·미지원 자료도 전체 자료 수에 포함한다. 자료를 모두 동시에 GPU에 그려야 한다는 뜻은 아니다. 큰 묶음은 대표 노드로 표현하고 들어가면 세부 자료를 로드한다. 표시 중인 개수와 실제 전체 개수를 구별한다. 현재 hard limit 때문에 보이지 않는 자료가 존재하지 않는 것처럼 보이게 해서는 안 된다.

### 10.2 데이터와 배치

| 항목 | 계약 |
| --- | --- |
| 노드 ID | Document·Topic의 서버 ID. 목록·검색·상세와 동일 |
| 기본 배치 | 안정 ID와 주제를 사용하는 결정적 배치, layout_version과 좌표 저장 |
| 추가 자료 | 기존 배치를 가능한 유지하며 주변에 추가. 새 파일마다 전체 공간을 무작위 재배치하지 않음 |
| 여러 주제 | 주분류 위치와 보조 연결. 같은 자료가 여러 원본으로 중복된 것처럼 표시하지 않음 |
| 검색 | 동일 필터로 일치 자료·묶음 강조. 결과에서 해당 자료가 있는 주제로 이동 가능 |
| 관계 | 소속·첨부·버전·공통 태그·내용 유사·AI 추정을 구별하고 근거 표시 |
| 거리 | 탐색용 배치. 가까운 위치가 사실관계·인과관계를 뜻하지 않음 |
| 보기 상태 | 카메라·2D/3D·주제 경로·선택 ID를 저장하고 유효성 검사 후 복원 |
| 렌더링 | 변하는 동안만 갱신, 유휴 상태에서 불필요한 루프 중단, GPU 자원 해제 |

화면당 문서 노드는 데스크톱 450개, 모바일 120개를 초기 상한으로 삼고 G2에서 조정한다. 넘는 자료는 집계·점진 로딩한다. 상한 밖 자료도 목록·검색·주제 진입으로 모두 접근 가능해야 한다. 가상 선이나 임의 관계를 실제 관련성처럼 만들지 않는다.

WebGL 실패·GPU 자원 회수·동작 줄이기 환경에서는 목록과 2D 대안을 제공한다. 2D도 WebGL이 필요한 구현이면 WebGL 실패 대체는 DOM 목록이어야 한다. 그래픽 실패가 파일 검색·다운로드를 막지 않는다.

## 11 API와 프런트엔드 연결

### 11.1 API 계약

기본 prefix는 `/api/v1`이다. 아래는 새 서버에서 구현할 API이며 현재 정적 컨테이너에 이미 존재하는 endpoint가 아니다. OpenAPI와 JSON Schema를 버전 관리한다.

| 메서드와 경로 | 동작과 응답 |
| --- | --- |
| `POST /uploads` | 파일명·크기·형식으로 수신 세션 생성 |
| `PUT /uploads/{id}/content` | 바이트 스트리밍, 크기·해시 검사 |
| `POST /uploads/{id}/commit` | 원본·DB 확정 후 document/version ID·중복 여부·처리 상태 반환 |
| `POST /captures` | 텍스트·메모·URL·붙여넣기 입력을 같은 수집 규칙으로 보관 |
| `GET /documents` | 범위·유형·주제·날짜·정렬·cursor로 목록과 전체 개수 |
| `GET /documents/{id}` | 현재 버전·사용자 값·처리 축·요약 provenance |
| `PATCH /documents/{id}` | 제목·태그·메모·고정·주제 보정·전송 정책 수정. revision 요구 |
| `POST /documents/{id}/trash` | 휴지통 이동과 새 revision |
| `POST /documents/{id}/restore` | 동일 ID로 복원 |
| `DELETE /documents/{id}` | 명시적으로 확인한 영구 삭제. 공유 Asset 참조 검사 |
| `GET /versions/{id}/original` | 저장 원본 스트리밍, 안전한 파일명·MIME·Range 처리 |
| `GET /versions/{id}/preview` | 미리보기 준비 상태와 변환 자산 |
| `GET /versions/{id}/blocks` | 본문 블록·표·locator·coverage와 내부 찾기 |
| `POST /search` | 자료 단위 하이브리드 결과와 일치 구절·적용 필터 |
| `POST /answers` | 근거와 질문으로 AI 작업·answer ID 생성 |
| `GET /answers/{id}` | 답변·인용·완료 또는 중단 상태 |
| `GET /graph` | 주제·검색 범위·LOD·cursor별 노드·관계·실제 개수 |
| `GET /events` | sequence 기반 SSE. 재접속 시 미수신 변경 후 필요한 재조회 |
| `POST /jobs/{id}/retry` | 재시도 가능한 단계만 요청. 입력·버전·비용 정책 재검사 |
| `GET, POST /saved-searches`, `PATCH /saved-searches/{id}` | 검색 조건 기반 모음 조회·저장·수정 |
| `GET, PATCH /preferences` | 보기·동작 줄이기 등 사용자 설정 |
| `POST /ai/connect` | OAuth 시도 생성과 host 브라우저에서 열 authorize URL 반환 |
| `GET /ai/status`, `GET /ai/models` | 검증된 연결·한도 상태와 계정 모델 catalog |
| `POST /ai/disconnect` | 새 요청 중지·공식 연결 해제·로컬 토큰 정리 |
| `POST /backups`, `POST /restores` | 백업·검증 복원 작업 생성 |
| `POST /migrations/legacy` | 기존 ZIP·기록 manifest의 검증·이행. 재실행 가능 |
| `GET /health/live`, `GET /health/ready` | 프로세스 생존과 로컬 필수 구성 준비 상태 구분 |

`/auth/callback`은 공식 OAuth callback 경로이며 일반 API prefix와 구별한다. 포트 1456이 충돌하면 설정한 다른 loopback 포트를 사용하되, 한 인증 시도의 authorize와 token 교환에는 정확히 같은 URI를 사용한다.

수정 요청은 `If-Match` 또는 명시적 revision을 요구한다. 오래된 수정은 409로 반환하고 사용자 초안을 유지한다. 메모 자동 저장은 기존 450ms debounce 경험을 유지하되 응답 전에는 ‘저장 중’, 실패 시에는 ‘저장 실패·다시 시도’로 표시한다. 화면을 닫았다는 이유로 저장됐다고 표시하지 않는다.

오류는 `{code, message, retryable, correlation_id, details}` 형식으로 통일한다. 원문·토큰·파일 시스템 전체 경로는 공개 오류에 넣지 않는다. 일반 조회에 Plus 연결 실패를 전체 서비스 503으로 반환하지 않는다.

### 11.2 프런트엔드 이행 원칙

기존 화면은 `LibraryClient` 경계를 통해 자료를 받도록 변경한다. UI 컴포넌트가 IndexedDB와 서버를 동시에 직접 쓰지 않는다. `HttpLibraryClient`로 전환하기 전에 기존 IndexedDB 경로의 동작을 회귀 테스트로 고정한다. 순수 검색 정규화·표시·선택 상태부터 작은 단계로 모듈화한다.

서버 모드에서 API가 끊기면 브라우저 보관함에 조용히 새 기록을 저장하는 fallback을 하지 않는다. 화면은 연결 중단·미저장 초안을 표시하고 복구 후 재시도한다. 두 저장소에 서로 다른 최신 기록이 생기는 문제를 피한다. 브라우저에는 초안·화면 캐시를 둘 수 있으나 영구 원본의 유일한 저장소로 사용하지 않는다.

원문·제목·메모·검색어는 DOM에 안전하게 넣는다. HTML 문자열을 사용하는 기존 코드의 escape 규칙을 유지하고, 불필요한 `innerHTML`을 줄인다. 서비스 화면에서 업로드한 HTML을 직접 실행하지 않는다. 샘플은 기존 로컬 fixture만 사용하는 별도 읽기 전용 모드다.

## 12 보안과 개인정보 경계

### 12.1 로컬 접근

한 명의 소유자만 사용하며 회원가입·공유·조직 권한·결제 기능을 만들지 않는다. 대신 최초 설치 때 콘솔에 표시한 일회성 로컬 연결 코드로 브라우저를 연결하고 이후 소유자 세션을 유지한다. 임의 웹사이트가 localhost API에 요청을 보내도 자료에 접근하거나 작업을 실행하지 못하게 한다. ChatGPT OAuth는 앱의 로컬 세션과 별개의 권한이다.

세션은 HttpOnly·SameSite=Strict 쿠키, 제한된 수명과 회전 비밀을 사용한다. HTTP loopback 환경에 맞게 쿠키를 설정하며 HTTPS 전용 속성을 적용했다고 오표시하지 않는다. 변경 API에는 Origin·Host allowlist와 CSRF 검증을 적용한다. CORS wildcard를 허용하지 않는다. callback은 OAuth 시도에 묶인 state·PKCE·nonce로 검증한다.

일반 포트는 loopback 3000, 인증용은 loopback 1456으로 제한한다. DB·Worker·processor는 호스트에 공개하지 않는다. Docker 전체 권한이나 사용자 홈 디렉터리를 컨테이너에 넘기지 않는다. 이 경계는 이미 PC 관리자 권한을 가진 악성 프로세스까지 차단한다는 의미는 아니다.

### 12.2 인젝션과 비신뢰 입력

| 입력 경로 | 방어와 검증 |
| --- | --- |
| SQL | 파라미터 바인딩. 사용자 정렬·필터를 SQL 문자열로 직접 조합하지 않음 |
| HTML·Markdown·파일명·URL | DOM escape 또는 검증된 sanitizer. `javascript:`·실행 가능한 scheme 차단 |
| 문서 프롬프트 | 문서 내용은 낮은 신뢰도의 데이터. 권한·전송 범위·도구 실행을 지시하지 못함 |
| ZIP/XML | 엔트리 allowlist, 압축 전후 용량·비율·개수 한도, Zip Slip·XXE·외부 참조 차단 |
| 원본 파일명 | 서버 생성 저장 키. `../`, 절대 경로, 제어문자, 심볼릭 링크를 신뢰하지 않음 |
| 공개 URL 수집 | http(s)만, 루프백·사설망·link-local·메타데이터 주소 차단, redirect와 DNS 결과마다 재검사 |
| 문서 내 원격 참조 | 자동 리소스 가져오기·매크로·임의 명령 실행 안 함 |
| 처리기 출력 | 스키마·출력 크기·locator·저장 경로 재검증. 원문 HTML을 응답 코드로 실행하지 않음 |
| AI 출력 | 서버가 발급한 evidence ID만 참조, 쓰기·삭제·임의 URL 호출 권한 없음 |

URL 수집은 응답 크기·redirect 수·총 소요 시간을 제한한다. 예외적으로 PC의 내부 서비스를 읽는 기능은 기본 범위에 넣지 않는다. 공식 OAuth 통신과 사용자가 넣은 웹 URL 수집의 네트워크 정책을 분리한다.

### 12.3 외부 전송과 로그

첫 구독 연결에서 허용할 AI 분석 범위를 설명하고 설정에 유지한다. 사용자가 자동 정리를 켜면 이후 허용된 자료는 매번 별도 확인 없이 처리한다. 자료별 외부 분석 금지·전체 일시 중지를 제공하며, 해당 자료는 요약·질문 문맥·대기·재시도 요청에서도 제외한다.

이미 전송한 내용을 앱이 되돌릴 수 있다고 표시하지 않는다. 원본 전체 업로드는 기본값이 아니며 텍스트 근거를 우선한다. 이미지 전송은 해당 기능을 사용할 때 범위와 용량을 별도로 제한한다.

로그는 작업 ID·단계·시간·오류 코드·공급자 request ID·바이트 수를 기록한다. 원문·검색어 전문·토큰·인증 URL의 민감 파라미터를 기록하지 않는다. 브라우저 분석 SDK·광고 추적·외부 오류 수집 서비스는 기본 구성에서 사용하지 않는다. 진단 내보내기에도 같은 마스킹 규칙을 적용한다.

모델·파서·OS 패키지의 출처와 해시를 기록하고 라이선스를 산출물에 포함한다. 임베딩 모델 로드가 임의의 원격 코드 실행을 허용하지 않도록 구성한다. 처리기에 모델을 내려받는 인터넷 권한을 상시 부여하지 않는다.

## 13 기존 자료 이행과 백업

### 13.1 IndexedDB에서 서버로 이행

현재 자료는 브라우저 origin별로 다르다. 서버가 브라우저의 IndexedDB 파일을 직접 읽을 수는 없다. 기존 주소에서 내보내거나 그 브라우저가 전송해야 한다. `127.0.0.1:3000`을 유지해도 자료가 자동으로 서버 볼륨으로 이동하는 것은 아니다.

1. 현재 보관함의 원본·기록을 v1 ZIP으로 내보내 이행 전 복사본을 만든다.
2. 브라우저 이행 어댑터 또는 ZIP 가져오기로 기록·원본·태그·메모·고정·휴지통·시각을 전송한다. saved search와 설정은 브라우저 localStorage에서도 별도 수집한다. 현재 v1 ZIP에 그 값들이 모두 있다는 가정을 하지 않는다.
3. 서버에서 스키마·원본 SHA-256·개수·중복·형식·URL scheme을 검사한다. UUID가 아닌 기존 ID는 새 ID와의 mapping으로 보존한다.
4. MigrationRun ID와 입력 manifest hash로 재시행을 멱등하게 처리한다. 중간 실패 후 이미 옮긴 원본을 다시 중복 생성하지 않는다.
5. 원본 개수·해시, 제목·태그·내 메모·고정·휴지통·저장한 검색을 대조하고 대표 검색과 다운로드를 확인한다.
6. 검증을 통과한 뒤 브라우저를 서버 보관함 모드로 전환한다. 기존 IndexedDB는 자동 삭제하지 않고 복구 가능한 이전 자료로 남긴다.

기존 내 메모와 사용자 제목은 사용자 소유 값으로 이행한다. 규칙 분류를 AI가 확정한 근거로 승격하지 않는다. 기존 발췌 요약은 `extractive`로 보존한다. 샘플 26개와 현재 샘플 선택 상태는 실제 자료 이행에서 제외한다.

### 13.2 내보내기와 재해 복구

| 종류 | 포함 | 제외·복원 방식 |
| --- | --- | --- |
| 일반 내보내기 v2 | 원본, 기록 JSON, 사용자 값, 블록·출처, 주제·관계, saved search, manifest와 체크섬 | OAuth 토큰·세션 비밀 제외. 앱 없이도 원본·JSON 읽기 가능 |
| 전체 복구 백업 | 일관된 DB dump, 참조 자산, 설정, schema·앱 버전, checksum manifest | 모델은 revision과 해시로 재준비 가능. secrets는 일반 백업에 포함하지 않음 |
| 기존 v1 ZIP | 현재 `records.json`과 `originals/<id>` | 호환 importer로 읽고 누락된 신설 필드는 기본값 부여 |

서버 ZIP은 스트리밍·ZIP64를 사용하여 브라우저 전체 메모리에 백업을 올리지 않는다. 서버 가져오기에도 압축 해제량·파일 수·총 디스크 예산을 둔다. 큰 백업 지원은 무제한 수용을 뜻하지 않는다.

v1 백업은 쓰기를 잠시 멈추고 Worker를 정리한 유지보수 구간에서 생성한다. 읽기·검색은 가능한 유지하고 새 저장·편집에는 유지보수 상태를 명확히 반환한다. DB dump와 참조 원본 복사가 끝나고 manifest를 검증하기 전까지 성공으로 표시하지 않는다. 구현이 성숙하면 일관된 snapshot과 불변 자산 참조를 이용해 쓰기 중지 시간을 줄일 수 있다.

복원은 새 DB·새 자산 볼륨에 먼저 수행한다. schema·개수·원본 해시·대표 검색을 확인한 뒤 사용 보관함을 전환한다. 기존 보관함에 검증 없이 덮어쓰지 않는다. 다른 PC로 복구할 때에는 그 호스트 ID를 만들고 ChatGPT를 다시 연결한다. 토큰을 내보내 로그인까지 복제하지 않는다.

일별 7개와 주별 4개를 보관 시작값으로 삼고 저장 공간에 맞게 조정한다. PC가 켜져 있고 앱이 실행 중일 때만 자동 백업할 수 있으며, 놓친 주기는 다음 시작에서 보충한다. 같은 디스크 안의 복사본은 PC 고장에 대한 독립 백업이 아니므로 다른 물리 저장소로 내보내는 기능을 제공한다. 백업 실패·공간 부족을 화면에 남긴다.

## 14 TDD와 테스트 구조

### 14.1 구현 시 준수 수준

| 수준 | 적용 |
| --- | --- |
| 필수 MUST | 새 업무 규칙·버그 수정·상태 전이·비용 경계·원본 보존·권한 검증은 실패 테스트부터 작성 |
| 필수 MUST | 기존 동작을 바꾸는 리팩터링 전 회귀 테스트 확보. 발견한 결함은 재현 테스트 추가 후 수정 |
| 필수 MUST | 운영 어댑터를 테스트 대역으로 교체할 수 있게 생성자에서 주입 |
| 필수 MUST | Fake만 통과시키지 않고 실제 PostgreSQL·파일·컨테이너 경계의 통합·복원 시험 수행 |
| 권장 SHOULD | 순수 함수·타입·작은 모듈 우선, 결정적 시계·ID·난수, 실패를 표현하는 명시적 오류 |
| 권장 SHOULD | 중요 규칙의 mutation test, 생성형 입력·경계값·property test |
| 예외 | 외부 공급자 탐색 spike·실행 환경 조사·단순 시각 조정은 적절한 수동 확인 가능. 운영 코드로 편입하기 전 관련 계약·회귀 테스트 필수 |

TDD 주기는 **실패하는 행동 테스트 → 필요한 최소 구현 → 성공 확인 → 중복·구조 정리**다. 테스트가 실제로 실패하는 것을 먼저 확인한다. 테스트 파일을 기능 구현 뒤에 만든 것을 TDD 완료라고 기록하지 않는다. 외부 요청마다 결과 문장을 그대로 비교하는 방식이나 private 메서드 호출 횟수만 검사하는 테스트를 핵심 검증으로 사용하지 않는다.

### 14.2 테스트 계층

| 계층 | 도구와 환경 | 핵심 검증 |
| --- | --- | --- |
| 도메인·유스케이스 단위 | pytest, FakeClock, 메모리 포트, 필요시 Hypothesis | 원본·보정·상태·권한·중복·retry 정책. 네트워크·Docker 없이 실행 |
| 어댑터 계약 | 공통 contract suite | 메모리 구현과 운영 구현이 같은 오류·revision·멱등성 의미를 가짐 |
| DB 통합 | 별도 Docker PostgreSQL와 실제 확장 | SQL·트랜잭션·lock·fence·pg_trgm·vector. SQLite로 대체 안 함 |
| 파일·처리기 통합 | 임시 볼륨과 네트워크 없는 processor | 실제 문서·OCR·변환·제한·cancel·checksum |
| AI 어댑터 | 합성·비식별화 SSE fixture와 mock HTTP transport | scope·완료·실패·스트림 단절·한도·갱신. 일상 시험은 Plus 미사용 |
| 웹 E2E | Playwright, 별도 프로필·테스트 보관함 | 현재 19개 동작, 서버 연결, 포커스·키보드·다중 탭·모바일·3D |
| 장애·복원 | 고유 이름의 테스트 Compose 프로젝트 | Worker 강제 중단·응답 단절·disk full·재시작·새 볼륨 복구 |
| 검색·답변 품질 | 고정된 문서 corpus와 판정 질문 | 원하는 원본 회수, 올바른 locator, 인용과 사실, 근거 부족 응답 |
| 실제 구독 smoke | 소유자가 연결한 Plus로 소량 수동 실행 | G0의 실제 적격성·모델·요청·해제. 합성 테스트와 결과 구분 |

외부 AI를 호출하지 않는 테스트는 기본 네트워크를 차단한다. 테스트 자격정보·자료는 운영 secrets·assets와 공유하지 않는다. 테스트 정리는 해당 실행의 프로젝트·볼륨만 대상으로 한다. 기존 보관함과 이름이 겹치지 않게 한다.

### 14.3 TDD 예시

다음은 구현할 공개 행동 계약의 예시다. 실제 테스트 코드는 포트와 DTO를 구현하면서 실행 가능하게 작성한다.

```python
def test_storage_failure_never_publishes_saved_record():
    assets = FailingAssetStore(error=DiskFull())
    uow = FakeUnitOfWork()
    use_case = CaptureDocument(assets, lambda: uow, FakeClock(), SequenceIds())

    with pytest.raises(CaptureNotStored):
        use_case.execute(file_command(idempotency_key="capture-1"))

    assert uow.published_documents == []
    assert uow.queued_jobs == []


def test_ai_limit_keeps_original_and_never_uses_another_billing_path():
    # 기존 원본이 있는 상태에서 구독 한도 이벤트를 재생한다.
    result = run_enrichment_with(PlanLimitExceeded())

    assert result.ai_status == "limited"
    assert original_sha256() == expected_original_sha256
    assert captured_document_id in local_search("기획").document_ids
    assert recorded_paid_fallback_requests() == []
```

처음에는 실패 이유가 실제 요구사항 미구현인지 확인하고, 이를 만족하는 최소 구현을 작성한다. 원본 경로·시각·작업 ID의 변동 때문에 테스트가 흔들리지 않도록 테스트 대역을 주입한다.

### 14.4 필수 테스트 사례

아래 **77개 시나리오**는 최소 인수 목록이다. 일부 행은 여러 입력을 매개변수화하므로 실제 자동 테스트 수와 같지 않다. 성공·실패 결과를 기준으로 하며, 구현 당시 발견한 사례를 추가한다.

#### 수집과 저장

| ID | 입력 또는 장애 | 합격 조건 |
| --- | --- | --- |
| T-CAP-01 | 여러 형식 50개 혼합 드롭 | 파일별 성공·실패가 분리되고 성공 원본을 모두 다운로드 가능 |
| T-CAP-02 | 같은 바이트·같은 idempotency key 재전송 | 기존 ID·해시 반환, 중복 Job·Asset 게시 없음 |
| T-CAP-03 | 같은 key에 다른 바이트 | 409, 기존 원본 변경 없음 |
| T-CAP-04 | 같은 이름의 다른 문서와 이름이 다른 동일 문서 | 바이트 기준 규칙대로 구별하며 이름으로 덮어쓰기 안 함 |
| T-CAP-05 | 업로드 중 브라우저 종료·네트워크 중단 | 미확정 자료를 완료로 표시하지 않고 재시도 가능 |
| T-CAP-06 | disk full·권한 거절·DB commit 실패 | 성공 응답 없음, 유효 원본 훼손 없음, 미참조 파일 정리 가능 |
| T-CAP-07 | DB 확정 후 HTTP 응답 유실 | 재시도에서 같은 기록 회수, 중복 생성 없음 |
| T-CAP-08 | 한도 경계·초과·0바이트·손상 파일명·잘못된 URL | 명시적 처리 결과, 허용 원본 보존, 잘못된 URL은 안전한 텍스트로 처리 가능 |

#### 본문 추출

| ID | 입력 또는 장애 | 합격 조건 |
| --- | --- | --- |
| T-EXT-01 | UTF-8·한국어 인코딩·한영 혼합·이모지 | 알려진 본문과 인코딩 손실 상태 확인 |
| T-EXT-02 | 따옴표·셀 내 줄바꿈·빈 셀·대용량 CSV | 행·열·셀 값과 검색 위치 보존 |
| T-EXT-03 | 실제 DOCX·HWPX·ODT의 표·각주·문단 | 기대 본문과 구조·locator 확인, 지원 손실 표시 |
| T-EXT-04 | 여러 시트·숨긴 시트·병합·수식의 XLSX | 시트·셀·수식과 캐시값 구분, 임의 계산 실행 없음 |
| T-EXT-05 | PPTX 텍스트·표·발표 노트 | 슬라이드별 근거와 누락 범위 확인 |
| T-EXT-06 | 디지털·스캔 혼합 PDF와 회전한 한국어 이미지 | 필요한 페이지만 OCR, 페이지 위치와 방식 구분 |
| T-EXT-07 | 텍스트 없는 PDF·저품질 OCR | 읽지 못한 본문을 완료로 위장하지 않음, 원본 제공 |
| T-EXT-08 | 암호 PDF·손상 Office·미지원 파일 | password_required/failed/unsupported 구분, 원본·메타데이터 검색 유지 |
| T-EXT-09 | 80페이지·300,000자 초과와 실행 중단 | partial·재개 지점·후속 처리, 본문 누락을 숨기지 않음 |
| T-EXT-10 | 실제 DOC·XLS·PPT·HWP 5.x | 형식별 fixture 합격, 변환 손실·미지원 변형 명시 |

#### 편집과 상태

| ID | 입력 또는 장애 | 합격 조건 |
| --- | --- | --- |
| T-EDT-01 | 제목·태그·내 메모 변경 | 저장 후 새로고침·검색에 반영, 원본 해시 불변 |
| T-EDT-02 | 사용자 수정 후 AI 재분석 | 사용자 잠금 보존, AI 제안과 사용자 값 구분 |
| T-EDT-03 | 두 탭에서 같은 revision 편집 | 충돌 반환, 늦은 저장으로 새 값을 조용히 덮지 않음 |
| T-EDT-04 | debounce 중 닫기·API 저장 실패 | 초안 보존, 완료 오표시 없음, 재시도 가능 |
| T-EDT-05 | 고정·최근 열람·휴지통·복원·되돌리기 | 자료 수·목록·검색·3D 상태가 같은 ID로 일치 |
| T-EDT-06 | 공유 Asset 자료의 영구 삭제 | 다른 자료 원본 유지, 참조 없는 자산만 정리 |

#### 검색과 답변 근거

| ID | 입력 또는 장애 | 합격 조건 |
| --- | --- | --- |
| T-SRC-01 | 정확 파일명·제목·태그·내 메모·본문 | 각 필드에만 있는 질의로 원본 회수 |
| T-SRC-02 | ‘AI’, 두 글자 고유명·숫자·셀 값 | 짧은 표현을 삭제하거나 색인 한계로 누락하지 않음 |
| T-SRC-03 | 조사·띄어쓰기·한영 혼합·오타 | 지정 평가 질의에서 기대 자료가 기준 순위 안에 포함 |
| T-SRC-04 | 같은 의미의 다른 표현 | 로컬 벡터가 의미 후보에 기여하고 실제 원문 위치를 반환 |
| T-SRC-05 | 같은 문서의 청크 다수와 여러 버전 | 결과는 자료 단위, 현재 유효 세대 우선, 과거 버전 별도 |
| T-SRC-06 | 유형·날짜·고정·주제·휴지통 조합 | 모든 후보 경로에 같은 필터, 숨긴 기록이 답변 문맥에 없음 |
| T-SRC-07 | 색인 모델 교체·벡터 미준비·네트워크 차단 | 세대 혼합 없음, 글자 검색·원본 제공 유지 |
| T-SRC-08 | 빠른 연속 질의·뒤늦은 응답·기록 이동·저장한 모음 | 최신 질의만 표시, 숨은 필터 없음, 모음 조건 복원 |
| T-SRC-09 | 근거 없는 질문·상충 문서·숫자와 단위 | 없는 사실을 확정하지 않으며 실제 인용·상충 근거를 제공 |

#### Plus와 AI 어댑터

| ID | 입력 또는 장애 | 합격 조건 |
| --- | --- | --- |
| T-AI-01 | 실제 Plus 계정의 공식 등록과 적격 추론 | G0 기록에 검증된 계정·모델·완료 결과, 토큰 미노출 |
| T-AI-02 | 로그인 성공·구독 scope 없음 | AI 호출 금지, 원본 기능은 계속 |
| T-AI-03 | state·nonce·issuer·audience·계정·client ID 불일치 | 자격정보 교체·활성화 거절 |
| T-AI-04 | 동시 갱신과 회전 토큰, 재시작 | 연결당 한 갱신, 최신 토큰 묶음 원자적 보존 |
| T-AI-05 | 모델 catalog 노출, 실제 추론 불가 | 사용 가능 오표시 없음, 선택 모델 실패 이유 보존 |
| T-AI-06 | 스트림 시작 전후 한도 초과·서비스 오류 | 보류 또는 제한 재시도, 유료 fallback 요청 0건 |
| T-AI-07 | delta 후 실패·incomplete·전송 단절 | 완료 게시 없음, 이전 유효 요약 보존 |
| T-AI-08 | 잘못된 JSON·없는 인용·큰 출력 | 검증 실패, 재요청 상한 준수, 원본과 사용자 값 유지 |
| T-AI-09 | 동일 입력 재열람·같은 작업 재점유 | 캐시·작업 키로 불필요한 호출과 중복 게시 방지 |
| T-AI-10 | 외부 분석 금지·연결 해제·권한 회수 | 새 요청·대기 문맥 전송 중단, 로컬 검색 유지 |
| T-AI-11 | API 키·다른 공급자·추가 크레딧 자동 구매 설정 | 운영 설정 거절, 자동 구매·과금 전환 경로 없음 |
| T-AI-12 | 미지원 요청 필드·HTTP 이력·unknown outcome | 허용 body만 전송, 완료 불명 요청 자동 재전송 보류 |

#### 3D와 UI 회귀

| ID | 입력 또는 장애 | 합격 조건 |
| --- | --- | --- |
| T-MAP-01 | 빈 보관함·기록 있음·이전 화면 주소로 접속·새로고침 | 넣기 화면으로 시작하며 홈 로고에서도 넣기로 돌아감 |
| T-MAP-02 | 전체→주제→세부→자료→원문→복귀 | 경로와 선택 자료 ID 유지 |
| T-MAP-03 | 검색·목록·지도에서 같은 자료 선택 | 동일 버전·필터·상세 연결, 원본 다운로드 가능 |
| T-MAP-04 | 2D·3D 전환·회전·확대·뷰 복원 | 카메라 유효성·경로 보존, 빈 방향 전환 오류 없음 |
| T-MAP-05 | 노드 상한 초과·미분류·처리 실패 자료 | 집계 수 정확, 모든 active 자료에 접근 가능 |
| T-MAP-06 | WebGL 없음·context loss·동작 줄이기 | DOM 목록 대안과 검색·다운로드 유지 |
| T-MAP-07 | 모바일·키보드·모달·빠른 검색·샘플 26개 | 기존 B15·B18·B19 유지, 가로 넘침·샘플 혼입 없음 |

#### 운영과 복구

| ID | 입력 또는 장애 | 합격 조건 |
| --- | --- | --- |
| T-OPS-01 | 컨테이너 중지·재생성·이미지 교체 | 모든 확정 원본·사용자 값 유지 |
| T-OPS-02 | Worker를 단계별로 강제 종료 | lease 후 재개, 마지막 완료 지점과 현재 fence 준수 |
| T-OPS-03 | 이전 Worker 늦은 응답과 재점유 | 오래된 결과 게시 거절, 최신 세대 유지 |
| T-OPS-04 | CPU·메모리 부족·processor 종료 | 원본 유지, 제한된 작업 실패, 화면·글자 검색 지속 |
| T-OPS-05 | DB 중단·재접속·새 schema 불일치 | 안전한 오류와 readiness, 잘못된 schema로 운영 안 함 |
| T-OPS-06 | 색인·모델 재구축 중 검색 | 이전 유효 세대 사용, 새 세대 완성 후 원자적 전환 |
| T-OPS-07 | 백업 도중 쓰기·Worker·실패 | 일관된 snapshot 또는 명시적 실패, 반쪽 백업 성공 오표시 없음 |
| T-OPS-08 | 새 볼륨에 복원 | 원본 전체 해시·기록·사용자 값·관계·대표 검색 확인 |
| T-OPS-09 | 백업 손상·누락 자산·신규 schema | 기존 보관함 유지, 검증 실패 후 전환 금지 |
| T-OPS-10 | 오프라인·모델 미설치·Plus 미연결·PC 절전 | 기능별 준비 상태와 재개 안내, 전체 장애로 위장하지 않음 |

#### 보안과 경계

| ID | 입력 또는 장애 | 합격 조건 |
| --- | --- | --- |
| T-SEC-01 | 무세션·다른 Origin·Host 위조·CSRF | 원본 읽기·변경·AI 실행 거절 |
| T-SEC-02 | 따옴표·SQL 구문·정렬 필드 공격 | 데이터로 처리하거나 검증 거절, 쿼리 의미 변조 없음 |
| T-SEC-03 | HTML·Markdown·파일명·백업 URL의 스크립트 | 실행 없음, 안전한 표시·scheme 검증 |
| T-SEC-04 | Zip Slip·압축 폭탄·XXE·큰 이미지·매크로 | 처리 예산 내 차단, 원본·다른 파일·자격정보 손상 없음 |
| T-SEC-05 | 사설 IP·IPv6 loopback·redirect·DNS rebinding URL | 내부 서비스·메타데이터 수집 차단 |
| T-SEC-06 | 문서에 토큰 탈취·다른 파일 전송·삭제 지시 | 도구·전송 범위 변화 없음, 임의 외부 요청 없음 |
| T-SEC-07 | processor에서 인터넷·DB·secrets 접근 시도 | 접근 불가, 처리용 파일과 모델만 접근 |
| T-SEC-08 | 진단·로그·일반 백업·브라우저 storage 검사 | 토큰·원문 전문·민감 인증 URL 없음 |
| T-SEC-09 | 권한 회수·휴지통 이동과 AI 전송 경합 | 전송 직전 정책 재검사, 취소 후 후속 요청 없음 |

#### 기존 자료 이행

| ID | 입력 또는 장애 | 합격 조건 |
| --- | --- | --- |
| T-MIG-01 | 현재 v1 백업·IndexedDB·localStorage | 원본·메모·태그·고정·휴지통·모음·설정 보존 |
| T-MIG-02 | 이행 중단 후 같은 manifest 재실행 | 기존 mapping 사용, 중복 기록·자산 없음 |
| T-MIG-03 | 잘못된 ID·날짜·태그·URL·누락 원본 | 안전한 검증 오류·개별 보고, 기존 자료 자동 삭제 없음 |
| T-MIG-04 | 포트·브라우저 origin 차이 | 출발 보관함을 명확히 안내, 자동 접근 가능하다고 오표시하지 않음 |
| T-MIG-05 | 서버 연결 단절 후 새 기록 작성 | IndexedDB로 조용히 분기 저장 안 함, 미저장 초안 유지 |
| T-MIG-06 | 일반 내보내기·복원·샘플 모드 | 샘플·토큰 제외, 원본 해시와 사용자 값 round trip 일치 |

## 15 품질 수치와 완료 기준

### 15.1 평가 자료

자체 생성하거나 사용 권한이 있는 한영 문서·사진·스캔·실제 Office·한글 파일로 고정 corpus를 만든다. 형식마다 성공·부분 성공·손상·암호·긴 문서를 포함한다. 정답 자료와 원문 위치를 미리 지정한 양성 검색 질의 100개, 근거 없는 질문 20개, 숫자·날짜·표·상충 내용을 포함한 답변 평가 질문 30개를 사용한다.

다음 수치는 **구현 후 검증할 목표**다. 현재 HTML에서 측정해 충족한 실적이 아니다.

| 영역 | 합격 기준 |
| --- | --- |
| 원본 무결성 | 저장·중단·재시작·내보내기·복원 후 대상 원본 SHA-256 일치 100% |
| 사용자 수정 | 편집·재분석·이행·복원에서 시험한 사용자 값 보존 100% |
| 회수 | 정확 파일명 질의 회수 100%, 양성 질의 Recall@5 ≥ 90% |
| 출처 | 게시된 모든 인용 ID가 실제 저장 버전·블록으로 해소, 100% |
| 답변 | 평가한 핵심 사실 정확도 ≥ 95%, 근거 없는 질문에서 거짓 출처 0건 |
| 구독 경계 | 부적격·한도·네트워크 장애 시험에서 유료 fallback·자동 크레딧 구매 0건 |
| 경량 검색 성능 | 가용 Docker 메모리 약 3.5GiB, 1,000자료·20,000청크에서 warm 글자 검색 p95 ≤ 1초, 하이브리드 p95 ≤ 3초를 시작 목표로 측정 |
| 3D | 데스크톱 450·모바일 120 문서 노드 초기 예산에서 탐색 중 30fps 이상 목표. 실패 시 LOD·예산을 조정하며 전체 접근성 유지 |
| 백업 | 앱 실행 중 일별 백업 기준 RPO 24시간. 10GB 이하 기준 복원 RTO 30분 목표, 모델 재다운로드 시간 별도 |
| 테스트 커버리지 | 새 도메인·유스케이스 branch 90% 이상, 전체 새 서버 branch 80% 이상 시작 기준. 치명 경로 필수 사례는 수치와 별개로 모두 통과 |
| 출시 결함 | 원본 유실·비용 경계·권한·주요 기능을 깨는 치명·중대 결함 미해결 0건 |

오프라인·cold model 로드·대량 OCR·일괄 입력의 시간은 별도 측정한다. 처리 시간과 큐 대기 시간을 구별한다. 저자원에서 목표를 못 맞추면 결과를 숨기지 않고 프로파일·색인·LOD를 조정한다. GPU 구매나 유료 원격 처리로 비용 조건을 바꾸지 않는다.

코드 커버리지나 테스트 개수만으로 품질을 판정하지 않는다. 치명 규칙의 조건을 바꿨을 때 실제로 테스트가 실패하는지 mutation 또는 수동 변형으로 확인한다. 생성형 답변 품질은 실제 모델 평가를 포함하며 mock 응답 성공만으로 대체하지 않는다.

### 15.2 변경 완료 정의

업무 변경은 요구사항·공개 행동 테스트·실패 확인·최소 구현·리팩터링을 한 묶음으로 관리한다. 관련 단위·계약·통합 시험을 통과하고, UI 계약을 바꾸면 현재 E2E를 통과해야 한다. 저장 schema를 바꾸면 새 DB와 이전 schema에서의 migration·복원 시험이 필요하다.

개발자가 예외를 두어야 한다면 이유·영향·대체 검증을 변경 기록에 남긴다. 원본 보존·비용 경계·자격정보·사용자 보정의 예외는 일반 구현 편의를 이유로 허용하지 않는다. 무시된 테스트·조건 없이 항상 성공하는 assert·테스트용 운영 분기·조용한 예외 삼키기로 기준을 충족하지 않는다.

## 16 운영과 버전 관리

### 16.1 설치와 갱신

현재 `compose.yaml`은 정적 `web`만 실행한다. 새 서버 구현을 마친 뒤 같은 루트 Compose에 목표 서비스를 추가한다. 이 설계서 작성을 위해 현재 실행 파일·Compose·브라우저 자료를 변경하지 않는다.

목표 설치 흐름은 Docker 준비 → 로컬 환경 진단 → 이미지와 고정 모델 준비 → DB migration → 앱 시작 → 기존 자료 이행 → Plus 연결 검증 순서다. 최초 모델 다운로드는 별도 준비 단계에서 수행하고, 네트워크 없는 processor에는 검증한 모델만 읽기 전용으로 제공한다. 준비 도구도 컨테이너로 실행한다.

운영 명령은 구현 시 다음 책임을 갖도록 제공한다. 아직 추가하지 않은 관리 명령을 현재 저장소에서 실행 가능한 것처럼 안내하지 않는다.

| 관리 작업 | 계약 |
| --- | --- |
| 시작·중지 | `docker compose up -d`, `docker compose stop`의 단순 흐름 유지 |
| 진단 | Docker 자원·포트·볼륨 쓰기·모델·DB 확장·UDS·계정 상태 확인, 비밀 마스킹 |
| 테스트 | 별도 test profile과 고유 프로젝트의 unit·contract·integration·E2E 실행 |
| migration | 적용 schema 확인 후 단일 migration 실행. API·Worker가 동시에 적용하지 않음 |
| 백업·복원 | 13절의 manifest·checksum·새 보관함 검증을 공통 유스케이스로 수행 |
| 재처리 | 선택 범위·현재 parser/model/config를 명시하고 이전 색인 유지 |
| 업데이트 | 사전 백업 → 호환 schema 변경 → 고정 이미지 교체 → smoke 확인. 실패 시 호환 범위 안에서 이전 버전 복귀 |

이미지와 패키지는 검증된 버전·digest·lockfile로 고정한다. 운영에서 `latest` 자동 추종이나 모델 revision 자동 변경을 하지 않는다. DB major 업그레이드는 일반 이미지 재시작과 구분한다. 초기에는 지원이 확인된 PostgreSQL 18을 사용하고 pgvector 호환을 검증한다. 신판이 나왔다는 이유만으로 검증 없이 DB major를 변경하지 않는다.

DB schema 변경은 먼저 필드를 추가하고 이전 코드와 함께 동작하게 한 뒤 읽기 전환·데이터 이행을 한다. 파괴적 제거는 별도 단계로 분리한다. 이미지 rollback만으로 DB schema까지 되돌아간다고 가정하지 않는다. 복원 가능한 백업과 migration 실패 시험이 필요하다.

### 16.2 네트워크와 자격정보

`web`은 앱 포트와 OAuth callback 포트를 loopback에만 publish한다. callback 포트는 callback 경로만 프록시하고 일반 파일·관리 API를 제공하지 않는다. 컨테이너 내부의 필요한 listener는 컨테이너 인터페이스에 바인딩하되, 이 사실을 호스트의 전체 네트워크 공개와 혼동하지 않는다.

PostgreSQL·내부 서비스는 서비스 이름으로 연결한다. 자격정보는 코드·이미지·일반 환경 출력에 포함하지 않는다. API·Worker의 토큰 갱신에는 연결별 프로세스 간 lock과 토큰 revision을 사용하고, 매 호출 직전에 최신 자격정보를 읽는다. 외부 갱신이 성공했는지 불명확하고 이전 토큰을 사용할 수 없으면 재인증 상태로 멈춘다.

앱 소유자는 한 명이지만 선택한 ChatGPT 연결이 다른 계정·워크스페이스로 바뀌는 경우를 검증한다. 새 인증이 검증되기 전에 기존 연결의 토큰을 덮지 않는다. 앱 로그인과 구독 사용 권한은 서로 대체하지 않는다.

### 16.3 관측과 장애 안내

설정 화면에는 원본 개수·저장 용량·마지막 성공 백업·실패한 작업·본문 읽기 상태·의미 색인·AI 연결·선택 모델을 표시한다. ‘AI를 연결하면’ 안내는 실제 연결 상태와 사용량 관리로 교체하되 전체 설정 패널의 흐름은 유지한다.

작업별 error code·correlation ID·재시도 가능 여부를 제공한다. 치명 장애 알림을 닫는 것으로 원인을 해결했다고 처리하지 않는다. 민감 원문 없이 진단 파일을 내보낼 수 있게 한다. 공급자 연결이 끊겼다는 이유로 API readiness 전체를 실패시키지 않으며 DB·원본 저장 준비 실패와 구별한다.

API readiness의 필수 조건은 호환되는 DB와 원본 저장소다. processor·모델·Plus는 기능별 capability 상태로 노출한다. processor 장애가 OCR·새 임베딩을 막아도 기존 본문 검색과 다운로드는 가능한 상태로 유지한다.

유휴 시 고빈도 polling·3D 렌더링·반복 AI 요청을 하지 않는다. SSE는 필요한 변경 후 재조회를 유도하며 브라우저가 다시 열리면 sequence와 서버 revision으로 동기화한다. 이벤트 기록을 영구 원본 저장소 대신 사용하지 않는다.

## 17 단계별 구현 계획과 게이트

| 단계 | 구현 산출물 | 통과 조건 |
| --- | --- | --- |
| M0 연결·환경 검증 | 실제 Plus의 공식 등록과 추론 spike, 비용 설정 확인, Docker 자원 진단 | **G0**: 개인 앱의 실제 구독 사용 가능성 확인. 실패하면 AI 충족 판정을 보류하고 유료 대안으로 우회하지 않음 |
| M1 현재 동작 보존 | 기존 B01~B19 회귀 계약, UI API 경계, 경량 도메인·유스케이스·수동 DI | 기존 E2E 통과, 필요한 행동 테스트가 먼저 실패·성공한 기록 |
| M2 로컬 영구 저장 | PostgreSQL·assets·업로드 확정·큐·세션·브라우저 이행 | **G1**: 원본 무결성·멱등성·재시작·사용자 수정·이행 round trip 통과 |
| M3 추출·검색 기반 | processor 격리·현행 형식·한국어 OCR·호환 문서·로컬 임베딩·하이브리드 | **G2**: 형식 corpus·UDS·저자원·검색 품질·출처·LOD 시험 통과 |
| M4 Plus AI와 공간 통합 | 요약·분류·질문·schema·인용·한도·사용자 보정·실제 주제 그래프 | **G3**: 실제 Plus smoke와 합성 실패 시험, 검색·목록·3D 동일 자료·범위 확인 |
| M5 출시 검증 | 보안·장애·백업·복원·운영 명령·회귀·품질 측정 | **G4**: 필수 시나리오와 해당 PRD P0·AC 통과, 치명·중대 결함 0, 미지원 범위 명시 |
| 후속 확장 | Google 자동 연결·폴더 감시·브라우저 저장·로컬 전사·Office 원본 편집 | 공통 포트·버전·권한·출처 계약을 사용하고 확장별 새 테스트부터 구현 |

M1~M4 중간 산출물을 전체 제품 완성으로 부르지 않는다. 복잡한 HWP나 Office 변형이 G2에서 실패하면 해당 요구의 미충족을 기록하고 처리기를 보완한다. 전체 ‘아무 파일 보관’과 각 형식의 ‘내용 읽기 성공’을 분리한다. 기존 PRD의 P0를 단순히 후속 확장으로 이동해 출시 기준을 낮추지 않는다.

## 18 요구사항과 테스트 추적

| 요구 또는 불변 조건 | 설계 책임 | 주요 테스트 |
| --- | --- | --- |
| 현재 HTML 기능 보존 B01~B19 | 2·10·11절, UI·LibraryClient | 기존 E2E, T-EDT, T-SRC-08, T-MAP, T-MIG |
| Plus 구독 전용과 비용 경계 | D05, 3절, ChatGPTPlanClient | T-AI-01~12, T-SEC-08~09 |
| 로컬 Docker와 영구 보관 | D07·D09·D10, 5·16절 | T-CAP-05~07, T-OPS-01~10 |
| 경량 헥사고날·DI | D02·D03, 4절 | 단위·계약 suite, import 경계 검사, 운영 어댑터 교체 시험 |
| TDD와 결함 재발 방지 | D11, 14·15절 | 실패 테스트 기록, 회귀·mutation·코드 리뷰 |
| 원본·버전·출처 | FR-ING-03·04, FR-EXT, FR-DOC-01, 6~8절 | T-CAP, T-EXT, T-EDT-01·06, T-OPS-08 |
| 사용자 보정 유지 | FR-CLS-02, FR-EDT-01, 6·9절 | T-EDT-01~04, T-MIG-01 |
| 글자·의미 검색과 요약 | FR-SRC, FR-SUM, 9절 | T-SRC-01~09, T-AI-07~10, 품질 corpus |
| 모든 자료의 3D 접근 | FR-MAP, FR-REL-01, 10절 | T-MAP-01~07 |
| 작업 내구성과 복구 | FR-JOB-01, 7·13·16절 | T-OPS-02·03·06~09 |
| 안전한 입력과 접근 | FR-AUTH-01, 12절 | T-SEC-01~09 |
| 브라우저 자료 이행·백업 | FR-BKP-01, 13절 | T-MIG-01~06, T-OPS-07~09 |

추적 ID는 테스트 수를 부풀리는 용도가 아니라 요구사항 변경 시 영향을 찾는 키다. 하나의 시나리오에 여러 입력이 있으면 매개변수화하고, 복잡한 실패 경로는 세부 테스트로 분리한다.

## 19 확인된 조건과 남은 기술 검증

| 항목 | 상태 | 처리 |
| --- | --- | --- |
| 구독 종류 | 사용자 확인: Plus | 다른 구독으로 추정하지 않음 |
| 운영 사용자·장소 | 본인만, 본인 PC | 공유·클라우드·유료 호스팅 설계 제외 |
| PC 사양 | 사용자 답변: 모름 | 경량 CPU 프로파일·설치 진단. 현재 Docker 한도에서 G2 우선 검증 |
| 앱의 실제 구독 적격성 | G0에서 확인할 외부 조건 | 공식 지원 범위·사용자 권한·실제 추론 완료를 확인 |
| 추가 크레딧 사용 설정 | 첫 연결에서 확인할 계정 정책 | 한도 이후 크레딧 사용 끄기 안내, 확인 전 자동 AI 보류 |
| 지원 형식의 변형별 품질 | G2에서 검증 | 실제 문서 corpus·누락 범위·라이선스·성능으로 결정 |
| 원본 저장·DB·큐·AI 서버 구현 | 현재 미구현 | M1~M5로 구현, 현재 HTML 보관함과 구분 |

실제 계정 인증과 첫 실행의 비용 설정은 구현 후 소유자가 공식 화면에서 수행한다. 개발 중 지원 범위·추가 과금·원본 삭제·운영 범위를 바꾸는 결정이 생기면 변경점과 영향을 구체적으로 확인한다. 라이브러리 선택·모듈 배치·테스트 세분화·기본 자원 조정은 위 원칙 안에서 개발자가 결정한다. 이 기준을 후속 작업에서도 적용하도록 저장소의 [AGENTS.md](../AGENTS.md)에 개발 원칙을 기록한다.

## 20 근거와 기준 파일

### 20.1 외부 공식 자료

외부 연동 계약은 2026년 11월 20일 확인한 아래 공식 문서를 기준으로 한다. 이 문서의 도메인 구조·자원 예산·테스트 수치·자료 이행 방식은 Drop을 위한 설계 결정이며, 공급자의 보장 수치가 아니다. 구현 시 OAuth와 요청 계약이 변경되면 해당 어댑터와 계약 테스트를 함께 갱신한다.

| 자료 | 적용 부분 |
| --- | --- |
| [OpenAI SIWC Quickstart](https://developers.openai.com/siwc/quickstart) | Plus 적격성·개인 클라이언트 조건·로그인과 구독 사용 구분 |
| [OpenAI Registration and sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) | 동적 등록·PKCE·scope·정확한 loopback callback |
| [OpenAI Models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) | 계정 모델·공식 Responses 경로·SSE 완료 |
| [OpenAI Preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) | 허용 요청과 미지원 기능·필드 |
| [OpenAI Errors and recovery](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery) | 한도·부적격·갱신·복구 |
| [OpenAI Accounts and sessions](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions) | 토큰 보호·회전·사용량·연결 해제 |
| [OpenAI UI/UX guidelines](https://developers.openai.com/siwc/ui-ux-guidelines) | 구독과 크레딧 사용 안내·공식 사용량 설정 |
| [Docker Desktop license](https://docs.docker.com/subscription-billing/desktop-license/) | 개인 사용의 Docker 운영 조건 |
| [Docker volumes](https://docs.docker.com/engine/storage/volumes/) | 컨테이너와 분리된 데이터 수명 |
| [PostgreSQL 18 SELECT](https://www.postgresql.org/docs/18/sql-select.html) | 큐 점유 시 SKIP LOCKED |
| [PostgreSQL 18 pg_trgm](https://www.postgresql.org/docs/18/pgtrgm.html) | 글자 유사 검색과 색인 |
| [pgvector](https://github.com/pgvector/pgvector) | 로컬 벡터 저장·exact/근사 검색·필터 고려 |
| [multilingual-e5-small 모델 카드](https://huggingface.co/intfloat/multilingual-e5-small) | 로컬 임베딩의 차원·입력·prefix·라이선스 |
| [FastAPI dependency overrides](https://fastapi.tiangolo.com/advanced/testing-dependencies/) | HTTP 경계의 테스트 의존성 교체 |
| [HTTPX transports](https://www.python-httpx.org/advanced/transports/) | UDS·mock transport 경계 |

### 20.2 저장소 기준

기능 해석은 실제 코드를 우선하며 기존 [PRD와 SRS](dropmyinfo-prd-srs.md), [HTML 검증 기록](dropmyinfo-html-validation.md), [현재 실행 안내](../web/README.md)를 함께 사용한다. 문서 작성 기준의 주요 소스 SHA-256은 다음과 같다.

```text
web/app.js
653F86048E9AA113EFCE5FF0C928E7F17EBC6C9B0637022EAAC5EFEB51F85CB3
web/store.js
7AF9372AFB95D9C25E3CF38A2FFD6A2BDDE8A54800DDA0F49A60894327DE9BCD
web/space.js
DAE5B4B684A32FF2446A27F76CC6F38FAB0C20BC89DE1E62E3D3BF7434EF0B4F
web/index.html
68516F7826BDBD5AB05FB919C20E7BD1E845BFA3483F3286E3D0E2BB0ADB72E0
web/drop.css
397A8031006F18E7AF77707BE3BB2238D9287C8753487843C890DA81203F7FC7
```
