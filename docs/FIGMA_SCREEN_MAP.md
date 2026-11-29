디자인을 할때, 피그마에 있는 Math Design System을 반드시 참조하여 디자인하고, 여기에 있는 컴포넌트를 쓸 수 있을 경우 반드시 재사용이 가능하도록 공통 컨포넌트화 하여 디자인한다. 피그마 디자인 시스템 URL = https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=1-225&t=inChnhQt0UIeUlTU-1


디자인 가이드의 컴포넌트를 공통 컴포넌트화하여 react 컴포넌트에 반영한다. 

| 화면    | Figma 프레임명 (실측) | 프레임 URL    | 기준 크기 (실측) | 라우트            | 상태  |
| ----- | --------------- | --------: | -------------- | --- | --- |
| 회원가입   | `0. Register/Desktop` | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=83-138&t=LrZQeZ022Z7LUbtl-4) | 1194×834 | `/register`       | 미구현 |
| 로그인   | `1. Login/Desktop` | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=37-2&t=BQOVa0ToV9nrqwFf-4) | 1194×834 | `/login`       | 미구현 |
| 학년 선택 | `2. Grade Setup` |  [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=37-30&t=BQOVa0ToV9nrqwFf-4) | 1194×834 | `/grade-setup` | 미구현 |
| 문제 풀기(INPUT, v2.0 신규 확인) | `3-0 · Solve/Default` | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=260-423&t=NusVNIzdXCZPYiCX-4) | 1194×834 | `/solve/pencilcanvas`(신규 라우트 아님 — 아래 비고) | 미구현 |
| 문제 풀기 | `3 -1 · Solve/Pencilcanvas` | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=127-445&t=NusVNIzdXCZPYiCX-4) | 1194×834 | `/solve/pencilcanvas`       | 미구현 |
| 문제 풀기 | `3-2 · Solve/Landscape` | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=38-21&t=NusVNIzdXCZPYiCX-4) | 1194×834 | `/solve/landscape`       | 미구현 |
| 마이페이지 | `4 · MyPage` | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=40-34&t=BQOVa0ToV9nrqwFf-4) | 1194×834 | `/mypage`       | 미구현 |
| 문제 촬영 · 카메라 | `5 · Capture.Camera` | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=48-110&t=BQOVa0ToV9nrqwFf-4) | 1194×834 | `/camera`       | 미구현 |
| 문제 촬영 · 미리보기 | `6 · preview.Camera` | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=51-129&t=BQOVa0ToV9nrqwFf-4) | 1194×834 | `/camera/preview` | 미구현 |
| 마이페이지 + 설정 버튼(결제 Phase 2) | `BILL-1A · MyPage + 배너(Promo)` (`488:4`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=488-4) | 1194×834 | `/mypage` | 구현(2026-11-24) — 헤더 오른쪽 위 `SettingsButton`(Q-O11), 톱니 아이콘 자리표시(D-1) |
| 설정(결제 Phase 2 요약부) | `BILL-10A · 설정 · 무료 운영/체험 중` / `BILL-10B · 설정 · 체험 종료(미구독)`(`507:2958`) / `BILL-10C · 설정 · Basic 구독 중(토스)`(`507:3368`) (`494:491`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=494-491) | 1194×834 | `/settings` | 구현(2026-11-24) — 플랜·이용 안내·구독 신청 행(결제 열림)·보호자 동의(19세 미만)·계정. 결제 내역·청구서·구독 관리 행은 3-1 구현(BILL-10C/10D, 아래 행) |
| 연령 확인 | 연령 확인 카드 (`517:1209`, 팝업 프레임 `517:1208`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=517-1209) | 1194×834 | `/billing/subscribe`(view `age`) | 구현(2026-11-24) — 2026-11-29 기준 노드를 없어진 `489:265`에서 `517:1209`로 변경(오너 결정 3). 제목 `<h1>` 화면 카드 형태, 문구·선택 카드는 아래 연령 확인 팝업과 공유 |
| 구독 신청 | `BILL-3A · 구독 신청 (미동의 · 버튼 비활성)` / `BILL-3B · 구독 신청 (동의 완료 · 버튼 활성)`(`504:1562`) (`504:968`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=504-968) | 1194×834 | `/billing/subscribe`(view `checkout`·`retry`) | 구현(2026-11-24) |
| 보호자 정보 입력 | `BILL-5A · 보호자 정보 입력` (`507:3062`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=507-3062) | 1194×834 | `/billing/subscribe`(view `guardianForm`) | 구현(2026-11-24) |
| 보호자 동의 대기 | `BILL-5B · 보호자 동의 대기` (`489:328`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=489-328) | 1194×834 | `/billing/subscribe`(view `guardianWaiting`) | 구현(2026-11-24) |
| 보호자 동의(보호자용) | `BILL-6A · 보호자 동의 페이지` (`490:264`(유력, 2026-11-29 재매핑)) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=490-264) | 1194×834 | `/guardian-consent/:token` | 구현(2026-11-24) — 로그인 없음, **ViewportGuard 밖**(휴대폰 반응형, Q-O2) |
| 보호자 동의 완료 | `BILL-6B · 보호자 동의 완료` (`507:3201`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=507-3201) | 1194×834 | `/guardian-consent/:token`(결과) | 구현(2026-11-24) |
| 보호자 동의 거절 | `BILL-6C · 보호자 동의 거절 완료` (`490:329`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=490-329) | 1194×834 | `/guardian-consent/:token`(결과) | 구현(2026-11-24) |
| 보호자 동의 철회 | `BILL-6D · 보호자 동의 철회 완료` (`490:349`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=490-349) | 1194×834 | `/guardian-consent/revoke/:token` | 구현(2026-11-24) — :token은 철회 토큰, 확인 모달 Figma 없음(D-6) |
| 결제 처리 중 | `BILL-7A · 결제 처리 중` (`504:2654`(유력, 2026-11-29 재매핑, 팝업 형태) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=504-2654) | 1194×834 | `/billing/checkout/success` | 구현(2026-11-24) |
| 결제 성공 | `BILL-7B · 결제 성공` (`490:384`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=490-384) | 1194×834 | `/billing/checkout/success`(모달) | 구현(2026-11-24) |
| 결제 실패 | `BILL-7C · 결제 실패 (재시도)` (`490:411`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=490-411) | 1194×834 | `/billing/checkout/success`·`/fail`(모달) | 구현(2026-11-24) — 아이콘 D-5, 취소 경로 D-9 |
| 다른 결제사 구독 중 | `BILL-9A · 웹 화면 · App Store 구독 이용 중_팝업` (`491:553`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=491-553) | 1194×700 | `/billing/subscribe`(view `otherProvider`) | 구현(2026-11-24), 3A(2026-11-28) 노드 id 갱신(구 `491:541` 없음) — 제목 + `NoticeBox`(`491:563`) 문구 맞춤, Apple past_due는 제목 "App Store에서 결제한 구독이 있어요"(DA7-5b). InfoRows 2행 미표시·"마이페이지로" 유지(DA7-6) |
| 이미 구독 중(참고) | `BILL-9B · iOS 앱 · 웹(토스) 구독 이용 중_팝업` (`491:577`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=491-577) | 1194×834 | `/billing/subscribe`(view `alreadySubscribed`) | 참고 배치만 — 웹 전용 프레임 없음(F-a) |
| 체험 종료 결제 유도 | `BILL-2 · 체험 종료 결제 유도` (`501:7693`, 카드 `501:7694`) · 결제 닫힘 (`519:897`, 카드 `519:898`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=501-7693) | 1194×834 | `/solve/pencilcanvas`·`/solve/landscape`(AI 요청 402 → `SubscriptionRequiredModal`) | 구현(2026-11-29) — 구 표기 `488:64`는 없는 노드라 `501:7693`으로 정정. 카드 오른쪽 위 닫기(X `519:880`) 추가, 결제 닫힘·미리보기 오류·3초 초과면 CTA·InfoRows 없음. 마이페이지 배너 CTA(`SubscribeCta`)는 `488:4`(BILL-1A) 배치(2026-11-24 구현) |
| 결제 유도 → 연령 확인 팝업 | 연령 확인 팝업 (`517:1208`, 카드 `517:1209`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=517-1208) | 1194×834 | `/solve/pencilcanvas`·`/solve/landscape`(결제 유도 팝업 CTA, 연령 미신고 → `AgeDeclarationDialog`) | 구현(2026-11-29) — 경로를 바꾸지 않고 풀이 화면 위에 띄운다. 저장 성공 → `/billing/subscribe`(19+ 결제, 미만 보호자 입력). 닫기(X `522:996`) = 팝업 전체 닫기. 구 프레임 `501:7740`은 대체됨, 빈 프레임 `501:7741`은 무시 |
| 구독 관리(토스) | `BILL-8A · 구독 관리 · 토스 구독자` (`507:3480`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=507-3480) | 1194×834 | `/billing/manage` | 3-1(결제 Phase 3) — Plan Card `507:3492`·History Card `507:3502`, 헤더 로고+뒤로 가기(`AppPageShell header="back"`) |
| 구독 관리(해지 예약) | `BILL-8B · 구독 관리 · 해지 예약 (해지 취소)` (`491:398`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=491-398) | 1194×834 | `/billing/manage` | 3-1 — Plan Card `491:414` |
| 해지 확인 모달 | `BILL-8C · 구독 해지 확인 모달` (`491:446`, Popup `510:949`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=491-446) | 1194×834 | `/billing/manage`(모달) | 3-1 — `Modal icon="warning"`·`cancelTone="action"`·`initialFocus="cancel"` |
| 구독 관리(Apple) | `BILL-8D · 구독 관리 · Apple 구독자` (`491:487`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=491-487) | 1194×834 | `/billing/manage` | 3A — 웹은 "App Store에서 구독 관리" 버튼 없음(메모 `492:518`). 8D = `apple_active`. 해지 예약·past_due·만료(expired·refunded)·미성년 보호자 안내는 Figma 프레임 없음 → 8D 틀 재사용(DA7-1~DA7-4, DA7-10 Figma 요청) |
| 카드 변경 완료 | `BILL-8E · 카드 변경 완료` (`513:822`, Popup `513:861`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=513-822) | 1194×834 | `/billing/card/success` → `/billing/manage`(모달) | 3-1 — `Modal icon="check"` |
| 카드 변경 실패 | `BILL-8F · 카드 변경 실패` (`513:874`, Popup `513:913`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=513-874) | 1194×834 | `/billing/card/fail`·success(auth_failed) → `/billing/manage`(모달) | 3-1 — `Modal icon="warning"`·`cancelTone="action"`, 주 버튼 "다시하기" 오른쪽 |
| 설정 · Basic 구독 중(토스) | `BILL-10C` (`507:3368`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=507-3368) | 1194×834 | `/settings` | 3-1 행 추가(구독 신청 및 관리·결제 내역·청구서·결제 카드 변경) |
| 설정 · 해지 예약 | `BILL-10D · 설정 · 해지 예약` (`494:698`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=494-698) | 1194×834 | `/settings` | 3-1 행 추가(구독 관리·해지 취소·결제 내역·청구서·결제 카드 변경) |
| 설정 · Apple 구독 중 | `BILL-10E` (`507:3667`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=507-3667) | 1194×834 | `/settings` | 3A — 요약 "Basic · App Store 결제"·"다음 갱신 예정 M월 D일", "구독 신청 및 관리"(해지 예약은 "구독 관리")·결제 내역·청구서. `결제 카드 변경 · App Store` 행은 그리지 않음(L1 §4.4, DA7-7) |
| 결제 내역·청구서 | `BILL-11 · 결제 내역·청구서` (`494:841`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=494-841) | 1194×834 | `/billing/payments` | 3-1 — Body `494:853`, Card `494:861`(`PanelCard variant="table"` + `PaymentTable`) |


> 2026-07-26: Figma MCP(`get_metadata`, `get_screenshot`, `get_variable_defs`)로 6개 프레임 모두 실측 확인 완료. 프레임명·크기는 기존 표와 일치. 각 프레임의 실제 하위 컴포넌트 인스턴스는 `docs/COMPONENT_MAP.md` 참고.
>
> 2026-07-29: 이 문서를 화면명·라우트명의 최우선·단일 기준 문서로 오너가 확정. 6번 행 라우트 오기(`/camera` → `/camera/preview`) 정정.

## 확인된 사항

- 6개 화면 모두 기준 크기 1194×834로 동일 (iPad 가로 전체화면 — v1 공식 지원 환경. 세로·Split View는 별도 화면으로 구현하지 않고 전역 환경 가드 안내로 대체한다).
- 로그인 화면은 Kakao/Google/이메일 3개 버튼이 모두 동일 컴포넌트(`Button/Login`) 인스턴스로 구현되어 있음 — variant 구분은 COMPONENT_MAP.md에서 별도 정리 필요.
- 문제 풀기(Solve) 화면에서 `Problem Card`, `Action Bar`, `Result Panel`은 Figma 컴포넌트 인스턴스가 아니라 화면 전용 plain frame — 아직 재사용 컴포넌트로 정의되지 않음.
- `docs/DESIGN_COMPONENT.md`에 있는 `Chat Bubble`, `Math Activity Card`는 이번에 확인한 6개 화면(빈 상태 스냅샷)에는 인스턴스로 나타나지 않음 — 최종 Variant 구현을 보류한다(아래 "구현 보류" 참고).
- **2026-09-04 PRD v2.0 반영**: `3-0 · Solve/Default`(`problemId===null`, INPUT 단계)와 `3-1 · Solve/Pencilcanvas`(`problemId!==null`, WORK 단계)는 동일한 `/solve/pencilcanvas` 라우트 내부의 서로 다른 상태 분기이며, 신규 라우트를 추가하지 않는다(PRD §3 "단계 전환에는 신규 라우트를 추가하지 않는다" 원칙). `3-2 · Solve/Landscape`는 기존 라우트(`/solve/landscape`)를 유지하되 화면 내용이 개념/풀이 카드에서 DiagnosisCard/ResumeModeBar/ResumeResultCard로 전면 교체된다. 기존 `~~SOLVE-1~~`(체크박스 2개 액션바)는 폐기되고 ActionBar가 "문제 인식하기 / 아직 못 풀겠어요 / 봐 주세요" 3분할 구조로 대체된다.
- **2026-09-06 design-agent 정밀 실측(문제 인식 스토리보드 `267:778`)**: `3-1 · Solve/Pencilcanvas`는 실제로 `_1`(`127:445`, 풀이 전, variant `Stage=Notyet`=`267:682`)과 `_2`(`267:607`, 풀이 후, variant `Stage=Work`=`249:69`) 두 sub-state 프레임으로 존재하며, 신규 라우트를 만들지 않고 `hasWorkInput` 신호로 같은 화면 내에서 분기한다. ActionBar는 4단계(INPUT/WORK-풀이전/WORK-풀이후/RESULT) 상태표를 가지며, RESULT 단계에서는 첫 번째 세그먼트가 "새 문제 풀기"로 라벨이 바뀌고 활성/강조된다(variant `Stage=NewProblem`=`267:454`). 이번 조사에서 로딩 마크(`190:866`, 배경/카드 없는 순수 마크), INPUT 빈 상태 힌트(`260:454`), WORK 빈 상태 힌트(`242:528`, `_1`에만 존재 (→ `528:981`(사진 경로 `267:607`)·`528:984`(필기 경로 `365:1275`), 2026-11-29 재매핑)), 캔버스 상단 "인식됨" 칩(`Solve/Recognized Chip`, 마스터 `250:56`/인스턴스 `256:373` (→ 원본 `310:1498`, 상태 `250:56`·`310:1499`·`365:1345`, 2026-11-29 재매핑))이 신규로 확인됐다. 해시태그 pill(`#개념설명`(고정) + 관련개념 태그(가변) + `#비슷한 문제`(고정))과 ResultPanel `Style=V1.0 old`(`174:638`)/`V2_Default`(`253:53`)/`V2_Extend`(`174:640`, 최하단에 "관련개념" ResultCard 추가)/`Close`(`174:743`) variant도 이번에 확인됨. 상세는 `docs/COMPONENT_MAP.md` §1/§2, `docs/PROJECT_STATUS.md` §3.21 참고.

- **2026-09 "사진 업로드" 추가(INPUT-4)**: `3-0-0 · Solve/Default(Camera)`(`260-423`)의 `Input Mode Toggle`(node `342-833`)이 2분할에서 3분할("카메라로 문제인식"/"사진 업로드"/"필기로 문제 인식", 세그먼트 사이 세로 구분선 2개)로 갱신됐다. 업로드는 별도 프레임/라우트 없이 같은 화면에서 처리한다. Figma에는 `Select=Camera`/`Select=Pencil` 두 variant만 있고 "사진 업로드 선택" variant·업로드 오류 화면·안내 문구는 없다(선택 시각은 기존 선택 pill 스타일 파생, 오너 확정 대기). 세 탭의 Figma 레이어 이름은 `Tab/Camera`/`Tab/Pencil`을 재사용해 중간 탭의 이름이 실제 역할과 다르다.
- **2026-10 입력 방식 2버튼+메뉴로 개정(오너 결정, PRD §4.3 INPUT-2/INPUT-4)**: 코드의 `Input Mode Toggle`은 **2분할** [필기로 문제 인식 | 사진으로 문제 인식](왼쪽 필기, 오른쪽 사진, 구분선 1개)이며, "사진으로 문제 인식"은 앱 자체 메뉴([사진 보관함] [사진 찍기], `shared/ui/action-menu/ActionMenu`, 사진 세그먼트 아래 오른쪽 정렬)를 연다. 별도 프레임/라우트 없이 같은 `/solve/pencilcanvas` INPUT 단계에서 처리한다. **Figma 실측(2026-10 design-agent 재확인)**: Figma `342:833`은 이미 2분할이다 — 폭 264px, 세그먼트 113px/123px, 구분선 1개, 왼쪽 필기 | 오른쪽 사진(위 2026-09 3분할 기록은 그 이후 Figma에서 되돌려진 상태다). 코드 순서는 이 실측을 따른다. **Figma 수정 필요(결함)**: `Select=Pencil` variant에는 선택 pill이 없고, `Select=Camera` variant의 선택 pill이 사진 라벨이 아니라 필기 라벨 쪽에 놓여 있다 — 코드는 선택된 세그먼트에 기존 선택 pill 스타일을 적용한다. 사진 출처 메뉴 프레임은 Figma에 없어 메뉴는 기존 토큰만 재사용한 임시 디자인이다(`docs/COMPONENT_MAP.md` `Action Menu`). ProblemCard는 토글 바로 아래(간격 12px, NavTabBar→토글 Figma 실측값 재사용)에, ActionBar는 같은 세로 흐름 컨테이너의 맨 아래에 배치돼 카드가 토글·ActionBar를 가리지 않는다.

## 확정 사항 (2026-07-29 오너 결정)

이 문서를 화면명·라우트명의 최우선·단일 기준 문서로 확정한다. `docs/PRD_WHYMATH.md`, `docs/PROJECT_STRUCTURE.md` 등 다른 문서의 명칭이 이 표와 다르면 이 표를 따른다.

1. **라우트/페이지 네이밍**: `/login`, `/grade-setup`, `/solve`, `/mypage`, `/camera`, `/camera/preview`로 확정. `/auth`, `/onboarding`, `history`/`profile` 분리 표기는 이번 단계에서 사용하지 않는다.
2. **카메라 라우트 구조**: 촬영(`5 · Capture.Camera`)은 `/camera`(부모), 미리보기(`6 · preview.Camera`)는 `/camera/preview`(자식, nested route)로 분리한다. 촬영 완료 시 `/camera/preview`로 이동, "다시 촬영" 선택 시 `/camera`로 복귀, 촬영 데이터 없이 `/camera/preview`에 직접 접근하면 `/camera`로 리다이렉트한다. 촬영 상태는 `features/camera`에서 로컬로만 관리한다(URL·전역 상태 저장 금지). 코드 페이지명: `CameraCapturePage`(`/camera`), `CameraPreviewPage`(`/camera/preview`).
3. **마이페이지 구조**: `/mypage` 단일 라우트로 유지한다. 이력 리스트·프로필 등은 별도 라우트가 아니라 `/mypage` 내부 영역(섹션)으로 구현한다.

## 구현 보류

- `Chat Bubble`/`Math Activity Card`: 6개 화면(빈 상태 스냅샷)에 인스턴스가 없어 최종 Variant 구현을 보류한다. 대화 진행 상태 프레임이 이 화면맵에 추가되기 전까지는 구현 범위를 확장하지 않는다.

## 컴포넌트(비라우트) 참고

아래는 URL 라우트가 없는 재사용 컴포넌트다 — 위 표(화면·라우트 기준)와 별도로 참고용으로만 기록한다. 실제 컴포넌트 인스턴스·variant 매핑은 `docs/COMPONENT_MAP.md`가 기준이다.

| 컴포넌트 | Figma 인스턴스명 | Figma 위치 | 비고 |
|---|---|---|---|
| 알림 팝업 | `Popup/Register`, `Popup/Login`, `Popup/Emailcheck` | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=97-309&t=LrZQeZ022Z7LUbtl-4) (`Popup` 섹션, node `97:309`) | 2026-08-01 실측. 회원가입 완료/로그인 완료/이메일 인증 대기 3종. `shared/ui/modal`로 컴포넌트화(`docs/COMPONENT_MAP.md` 참고). **2026-08-18 재조사**: AUTH-9/AUTH-10(이메일/비밀번호 찾기) 팝업 4종+새 비밀번호 설정 팝업은 이 `Popup` 섹션에 대응 프레임이 없음을 확인 — Figma 미디자인 상태로 오너 승인 하에 임시 구현됨, 상세는 `docs/COMPONENT_MAP.md` §1 참고 |
| 가입 동의 게이트 (PRD AUTH-11, Gate A) | **없음 — Figma 프레임 없음, 임시 구현** | — | 2026-10-26. 별도 라우트가 아니다 — `ProtectedRoute`가 인증됐지만 동의 기록이 없는 사용자에게 보호 라우트(`/grade-setup`, `/solve/*`, `/mypage`, `/camera`, `/camera/preview`)의 원래 화면 대신 같은 경로에서 렌더한다. `2. Grade Setup`(`37:30`)·`0. Register/Desktop`(`83:138`) 실측과 기존 공용 컴포넌트만으로 구성한 임시 화면(D7). 정식 프레임이 생기면 사후 재검수한다(C-8). 상세 `docs/SIGNUP_CONSENT_DESIGN.md`, 컴포넌트 `docs/COMPONENT_MAP.md` §2 `SignupConsentGate` |
| 만 14세 미만 안내 팝업 | **없음 — Figma 프레임 없음, 임시 구현** | `Popup` 섹션 `97:309`의 2버튼 구조 재사용 | 2026-10-26. 가입 동의 게이트 위 `shared/ui/modal`(`icon="error"`, "삭제하고 나가기"/"취소", 초기 포커스 취소). 파괴적 액션 색상(C-5)은 결정 필요 |
| 설정 버튼 | `MyPage/Settings Button` (`493:479`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=493-479) | `shared/ui/settings-button/SettingsButton` — MyPage 헤더(`488:4`) |
| 메뉴 행 | `Settings/Menu Row` (`493:482`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=493-482) | `shared/ui/menu-row/MenuRow` — 설정 화면. 쉐브론 `keyboard_arrow_right`(`174:375`) → `apps/web/src/assets/icons/keyboard-arrow-right.svg`(D-13 해결, 2026-11-24) |
| 정보 행 | `Billing/Info Row` (`487:19`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=487-19) | `shared/ui/info-row/InfoRows` — 구독 신청·보호자 동의·대기 |
| 결제 내역 행 | `Billing/Payment Row` (`491:341`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=491-341) | `shared/ui/payment-table/PaymentTable` 행 — 네이티브 `<table>`(열 정렬은 자동 표 레이아웃, 메모 `492:513`). 구독 결제 BILL-8A 최근 1건·BILL-11 전체(결제 Phase 3-1) |
| 팝업 아이콘 warning | `property1=warning` (`504:2664`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=504-2664) | `shared/ui/modal` `icon="warning"`(brand 원 + 흰 "!", `role="alertdialog"`, aria-live 없음) — BILL-8C·8F |
| 메모 · 구독 관리 | 메모 (`492:511`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=492-511) | 확정 4건 + 결정 필요 3건 — `docs/COMPONENT_MAP.md` "결제 Phase 3 결정 필요" |
| 메모 · 설정 화면 | 메모 (`496:756`) | [Figma 열기](https://www.figma.com/design/ltyPrCk8UT8DsB3tFuw7Sr/MathService?node-id=496-756) | 빈 상태·Apple 영수증 결정 필요 — 같은 소절 DN-10·DN-11 |
