# DropMyInfo HTML 디자인 참고

2026년 11월 20일. 사용자가 첨부한 화면이 시각 디자인의 기준이다. 아래는 공식 제품 문서에서 확인한 기능을 바탕으로 채택한 상호작용이며 로그인한 제품 화면을 모두 직접 체험했다는 의미는 아니다.

| 서비스 | 참고한 공식 자료 | 이번 HTML의 적용 |
| --- | --- | --- |
| mymind | [Smart Spaces](https://mymind.com/how-to-get-the-most-out-of-spaces) | 업로드 시 분류를 요구하지 않고 검색 조건을 모아두는 방식 |
| Recall | [수집과 자료 활용](https://www.recall.it/features) | 파일·링크·메모 입력을 통합하고 원문·요약·내 메모를 연결 |
| Fabric | [검색](https://fabric.so/features/search) | 결과에 일치하는 내용과 자료 위치를 함께 표시 |
| Capacities | [Graph view](https://docs.capacities.io/reference/graph-view) | 자료·검색·주제 범위와 지도 탐색을 연결 |
| Readwise Reader | [Searching](https://docs.readwise.io/reader/docs/faqs/searching) | 전체 보관함 검색과 문서 내부 찾기를 구분 |
| Raindrop | [Search](https://help.raindrop.io/using-search) | 제목·태그·메모를 함께 찾고 유형·범위를 필터링 |
| Notion | [Search](https://www.notion.com/help/search) | 빠른 검색·최근 열람·정렬, 닫았을 때 기존 작업으로 복귀 |
| Karakeep | [Bookmarking](https://docs.karakeep.com/using-karakeep/bookmarking/) | 고정·메모·상세 활용과 보관 상태를 연결 |

최초 시안은 첨부 화면의 배경, 흰 입력 패널, 붉은 포인트, 가운데 세그먼트 내비게이션을 따라 구성했다. 이후 사용자가 기능은 유지하면서 별개의 앱처럼 디자인해 달라고 요청해, 현재 시안은 Drop 제목과 블루·화이트 색상, 밑줄형 내비게이션, 좌우 분할 입력 화면을 사용한다. 검색 카드·기록·상세·3D 공간에도 같은 디자인을 적용했다. 관련 제품에서 참고한 동작과 기능은 유지한다.

화면 이동은 약 200ms, 상세 패널은 약 270ms로 시작하며 동작 줄이기 설정을 지원한다. 수치는 직접 체험한 타 서비스의 측정치가 아닌 이번 구현의 선택이다. 현재 HTML의 저장·검색 범위와 서버 연결 전 기능은 web/README.md에 명시했다.
