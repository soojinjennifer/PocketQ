import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { DiagnosisCard } from "../../features/ai-solution/DiagnosisCard";
import { ResultPanel } from "../../features/ai-solution/ResultPanel";
import { ResumeResultCard } from "../../features/ai-solution/ResumeResultCard";
import { WorkLineList } from "../../features/ai-solution/WorkLineList";
import { getUserGrade } from "../../features/auth/getUserGrade";
import { BillingNoticeBanner } from "../../features/billing/BillingNoticeBanner";
import { getUserNickname } from "../../features/auth/getUserNickname";
import { hasAgreedToLatestConsent } from "../../features/auth/signupConsent";
import { useAuth } from "../../features/auth/useAuth";
import { useAuthActions } from "../../features/auth/useAuthActions";
import { savedFigureSlot } from "../../features/figure-visualization/LazySolutionFigures";
import { ChatBubble } from "../../features/follow-up-chat/ChatBubble";
import { GRADE_OPTIONS } from "../../features/grade-setup/useGradeSetup";
import { DeleteHistoryButton } from "../../features/learning-history/DeleteHistoryButton";
import { HistoryDetailPanel } from "../../features/learning-history/HistoryDetailPanel";
import { HistoryEmptyState } from "../../features/learning-history/HistoryEmptyState";
import { HistoryRow } from "../../features/learning-history/HistoryRow";
import { ProfileHeaderCard } from "../../features/learning-history/ProfileHeaderCard";
import { useHistoryFilter } from "../../features/learning-history/useHistoryFilter";
import { useProblemHistoryDetail } from "../../features/learning-history/useProblemHistoryDetail";
import { useProblemHistoryList } from "../../features/learning-history/useProblemHistoryList";
import { LegalNoticeBanner } from "../../features/notice/LegalNoticeBanner";
import { LegalNoticeDialog } from "../../features/notice/LegalNoticeDialog";
import { useLegalNotice } from "../../features/notice/useLegalNotice";
import { bulkDeleteProblemHistory } from "../../shared/api/problemHistory";
import { deriveWorkLineJudgments } from "../../shared/lib/solve/deriveWorkLineJudgments";
import { isSameWorkContext } from "../../shared/lib/solve/isSameWorkContext";
import { AppHeader } from "../../shared/ui/app-header/AppHeader";
import { Button } from "../../shared/ui/button/Button";
import { ElevatedCard } from "../../shared/ui/card/ElevatedCard";
import { FilterPill } from "../../shared/ui/filter-pill/FilterPill";
import { LoadingMark } from "../../shared/ui/loading-mark/LoadingMark";
import { Modal } from "../../shared/ui/modal/Modal";
import { SettingsButton } from "../../shared/ui/settings-button/SettingsButton";

/**
 * `/mypage` — 프로필 헤더 + 개념 태그 필터 + 풀이 이력 목록(MYPAGE-1) + 과거 풀이 다시 보기
 * 오버레이(MYPAGE-2).
 *
 * 이 페이지는 조립만 한다(`.claude/rules/frontend.md` §1). 이력 조회 로직은
 * `features/learning-history`의 훅이, 인증 정보는 `features/auth`가, 결과 렌더링은
 * `features/ai-solution`/`features/follow-up-chat`가 담당하며 — feature 간 직접 참조가 금지돼
 * 있으므로 `HistoryDetailPanel`(learning-history)에 `ResultPanel`/`ChatBubble`을 `children`으로
 * 주입하는 조립은 이 페이지 레이어에서만 이루어진다(`SolveLandscapePage`가 `ResultPanelShell`에
 * children을 주입하는 것과 동일한 패턴).
 *
 * 과거 기록 조회는 `features/problem-input`(진행 중인 `/solve` 세션)과 완전히 분리돼 있다 —
 * `useProblemInput`을 호출하지 않으므로 기록을 열어봐도 현재 풀이 세션이 오염되지 않는다.
 *
 * Figma 없음 — 결정 필요:
 * - 상단 헤더는 Figma `4 · MyPage`의 로고/탭 배치를 따르되, `/solve`의 `SolveHeader`(absolute
 *   오버레이)와 달리 스크롤되는 목록 위에 놓이므로 일반 흐름 헤더로 구현했다.
 * - Body 컬럼 폭 760px은 Figma 실측값이며, 좁은 화면(Split View)에서는 `max-w-full`로 줄어든다.
 */
export function MyPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { signOut } = useAuthActions();
  // NOTICE-1: 약관 개정 고지 팝업(미확인 1회)·배너(기간 안 항상). Solve에서 확인했으면 팝업은 뜨지 않는다.
  // D16: 개정 약관·방침에 이미 동의한 사용자는 고지 팝업 없이 배너만 본다.
  const legalNotice = useLegalNotice(user?.id, { hasCurrentConsent: hasAgreedToLatestConsent(user) });

  const {
    status: listStatus,
    items,
    wrongNoteAvailable,
    errorMessage: listError,
    reload,
  } = useProblemHistoryList();
  // 개념 필터·오답노트 토글·삭제 선택(숨은 항목 삭제 방지 포함)은 이 훅이 소유한다.
  const {
    tagOptions,
    selectedTag,
    selectTag,
    canUseWrongNote,
    isWrongNoteOn,
    isWrongNoteEmpty,
    toggleWrongNote,
    visibleItems,
    checkedIds,
    selectedVisibleIds,
    toggleChecked,
    clearChecked,
  } = useHistoryFilter(items, wrongNoteAvailable);

  const [selectedProblemId, setSelectedProblemId] = useState<string | null>(null);

  const [isDeleteConfirmOpen, setIsDeleteConfirmOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteErrorMessage, setDeleteErrorMessage] = useState<string | null>(null);

  const {
    status: detailStatus,
    detail,
    errorMessage: detailError,
    reload: reloadDetail,
  } = useProblemHistoryDetail(selectedProblemId);

  // Stage 5(§18.4, S5-V5): 그림·단계 블록의 현재 단계는 결과별로 따로 둔다(1~N, null = 최종, 기본). 다른 문제를 열거나 닫으면
  // 최종으로 돌린다(렌더 중 이전 값 비교 패턴).
  const [solveStep, setSolveStep] = useState<number | null>(null);
  const [resumeStep, setResumeStep] = useState<number | null>(null);
  const [prevSelectedProblemId, setPrevSelectedProblemId] = useState(selectedProblemId);
  if (selectedProblemId !== prevSelectedProblemId) {
    setPrevSelectedProblemId(selectedProblemId);
    setSolveStep(null);
    setResumeStep(null);
  }
  const resumeHeadingId = useId();

  // Stage 5(§18.13): 오버레이를 닫을 때 포커스 복귀 대체 대상 — 연 행의 상세 버튼 → 목록 첫 행 → NavTabBar 현재 탭.
  // (열기 직전 포커스 요소가 남아 있으면 HistoryDetailPanel이 그쪽으로 먼저 돌려준다.)
  const headerRef = useRef<HTMLElement>(null);
  // 고지 팝업을 닫으면(확인했어요) 포커스가 body로 빠지지 않게 헤더의 현재 탭("마이페이지")으로 돌려준다(Figma 없음, 사후 검수 지적).
  const wasLegalNoticeOpenRef = useRef(false);
  useEffect(() => {
    if (legalNotice.dialog) {
      wasLegalNoticeOpenRef.current = true;
      return;
    }
    if (!wasLegalNoticeOpenRef.current) return;
    wasLegalNoticeOpenRef.current = false;
    headerRef.current?.querySelector<HTMLElement>('button[aria-pressed="true"]')?.focus();
  }, [legalNotice.dialog]);
  const listRef = useRef<HTMLElement>(null);
  const lastOpenedIdRef = useRef<string | null>(null);
  const visibleIdsRef = useRef<string[]>([]);
  const getFallbackFocus = useCallback((): HTMLElement | null => {
    const rows = listRef.current ? [...listRef.current.children] : [];
    const openedIndex = lastOpenedIdRef.current ? visibleIdsRef.current.indexOf(lastOpenedIdRef.current) : -1;
    const rowButton = (row: Element | undefined) => row?.querySelector<HTMLElement>("button") ?? null;
    return (
      (openedIndex >= 0 ? rowButton(rows[openedIndex]) : null) ??
      rowButton(rows[0]) ??
      headerRef.current?.querySelector<HTMLElement>('button[aria-pressed="true"]') ??
      null
    );
  }, []);
  const openDetail = (problemId: string) => {
    lastOpenedIdRef.current = problemId;
    setSelectedProblemId(problemId);
  };

  useEffect(() => {
    visibleIdsRef.current = visibleItems.map((item) => item.problemId);
  }, [visibleItems]);

  /**
   * 마이페이지 개선 4번: History Row의 "다시풀기" 버튼. 이 페이지는 `ProblemInputProvider` 트리
   * 밖이라(주석 상단 참고) `resumeToWork()`를 직접 호출할 수 없다 — 기존 "다시 풀기"
   * (`RecognizedProblemBar`의 `onEdit`, 아래 `resumeProblemId`)와 동일하게, 의도만 라우터 state로
   * 실어 `/solve/pencilcanvas`로 넘기고 실제 재수화는 그 화면(Provider 안쪽)이 트리거한다.
   * 로딩/에러 UI도 목적지 화면(`SolvePencilcanvasPage`)이 기존 인식 로딩/에러 Modal을 그대로
   * 재사용해 보여준다 — 이 페이지에서 별도로 처리하지 않는다.
   */
  const handleRetry = (problemId: string) => {
    void navigate("/solve/pencilcanvas", { state: { resumeToWorkProblemId: problemId } });
  };

  /**
   * 실제 서버 데이터를 영구 삭제한다(로컬 숨김 아님, 오너 확정) — 되돌릴 수 없으므로 반드시
   * `isDeleteConfirmOpen` 확인 모달을 거친 뒤에만 호출된다.
   */
  const handleConfirmDelete = async () => {
    if (isDeleting) return;
    setIsDeleting(true);
    try {
      // 화면에 보이는 항목과의 교집합만 삭제한다(`useHistoryFilter`).
      await bulkDeleteProblemHistory(selectedVisibleIds);
      setIsDeleteConfirmOpen(false);
      clearChecked();
      reload();
    } catch {
      setIsDeleteConfirmOpen(false);
      setDeleteErrorMessage("풀이 기록을 삭제하지 못했습니다.");
    } finally {
      setIsDeleting(false);
    }
  };

  const nickname = getUserNickname(user);
  const grade = getUserGrade(user);
  const gradeLabel = GRADE_OPTIONS.find((option) => option.value === grade)?.label ?? null;
  const profileSubtitle = [gradeLabel, user?.email].filter(Boolean).join(" · ");
  // 목록에는 진단이 있는데 상세에서만 못 읽은 경우(조회 실패·손상)도 진단이 있는 문제로 다룬다 — "다시 풀기"가 AI 풀이로 새지 않게 한다(MYPAGE-9).
  const hasDiagnosis =
    detail?.diagnosis !== undefined ||
    items.some((item) => item.problemId === selectedProblemId && item.diagnosis !== undefined);

  // 삭제 확인·오류 창을 모두 닫으면 배경 inert가 풀린 뒤 포커스를 돌려준다: 삭제 버튼(활성일 때), 삭제에 성공해 목록을 다시 불러오는 중이면 현재 탭.
  const isDeleteDialogOpen = isDeleteConfirmOpen || deleteErrorMessage !== null;
  const deleteActionsRef = useRef<HTMLDivElement>(null);
  const wasDeleteDialogOpenRef = useRef(false);
  useEffect(() => {
    if (isDeleteDialogOpen) {
      wasDeleteDialogOpenRef.current = true;
      return;
    }
    if (!wasDeleteDialogOpenRef.current) return;
    wasDeleteDialogOpenRef.current = false;
    const deleteButton = deleteActionsRef.current?.querySelector<HTMLElement>("button:not([aria-pressed]):enabled");
    (deleteButton ?? getFallbackFocus())?.focus();
  }, [isDeleteDialogOpen, getFallbackFocus]);

  // 다시 보기 오버레이·고지 팝업·삭제 창이 열린 동안 배경(header·main)은 inert.
  const isBackgroundInert = selectedProblemId !== null || legalNotice.dialog !== null || isDeleteDialogOpen;

  return (
    <div className="bg-bg-canvas min-h-dvh">
      {/* 오버레이가 열린 동안 배경(header·main)은 inert — Tab·VoiceOver가 대화상자 밖으로 나가지 않는다(§18.13, JS 트랩 없음). */}
      {/* 결제 Phase 2: 헤더는 설정·구독 신청 화면과 공유(`AppHeader`), 오른쪽 위에 설정 버튼(Figma 488:4, Q-O11 항상 노출). */}
      <AppHeader ref={headerRef} inert={isBackgroundInert} activeId="mypage" trailing={<SettingsButton />} />

      <main inert={isBackgroundInert} className="mx-auto flex w-full max-w-[760px] flex-col gap-4 px-6 pb-10">
        {/* NOTICE-1: 약관 개정 고지 배너(닫기 없음) — 결제 안내 배너보다 위(DN-9). */}
        {legalNotice.banner ? <LegalNoticeBanner active={legalNotice.banner} /> : null}
        {/* 결제 Phase 1: 무료 운영·체험 안내(서버 문구, 안내할 것이 없으면 렌더링 없음). */}
        <BillingNoticeBanner />
        <ProfileHeaderCard
          // 닉네임이 없는 사용자(소셜 로그인 등)를 위한 대체 표기 — Figma 없음, 결정 필요.
          name={nickname ?? "학생"}
          subtitle={profileSubtitle || undefined}
          onChangeGrade={() => void navigate("/grade-setup")}
          onSignOut={() => void signOut()}
        />

        {tagOptions.length > 0 ? (
          // Figma(40:34/279:1176) 실측: 필터 Pill 행은 줄바꿈 없이 1줄 가로 스크롤이다.
          // Pill 아래 폭 193px의 얇은 바(스크롤 인디케이터로 추정)는 정적 장식인지 네이티브
          // 스크롤바인지 불명확해 임의로 만들지 않고 생략한다 — 결정 필요.
          <div className="flex flex-nowrap gap-2 overflow-x-auto">
            <FilterPill
              label="전체"
              selected={selectedTag === null}
              onClick={() => selectTag(null)}
            />
            {tagOptions.map((tag) => (
              <FilterPill
                key={tag}
                label={tag}
                selected={selectedTag === tag}
                onClick={() => selectTag(tag)}
              />
            ))}
          </div>
        ) : null}

        {listStatus === "loading" ? (
          <div className="flex justify-center py-10">
            <LoadingMark label="풀이 기록을 불러오는 중" />
          </div>
        ) : null}

        {listStatus === "error" ? (
          // 전체 화면이 깨지지 않도록 모달이 아니라 인라인 안내 + 재시도 버튼으로 처리한다.
          <div
            role="alert"
            className="bg-bg-elevated flex flex-col items-center gap-3 rounded-[16px] px-[18px] py-[48px] text-center"
          >
            <p className="text-label-primary text-[15px] font-[590]">{listError}</p>
            <Button variant="pill-glass" onClick={reload}>
              다시 시도
            </Button>
          </div>
        ) : null}

        {listStatus === "success" && items.length === 0 ? (
          <HistoryEmptyState onStartSolve={() => void navigate("/solve/pencilcanvas")} />
        ) : null}

        {canUseWrongNote ? (
          // 다시 불러오는 동안에도 남겨 둬야 삭제 뒤 바뀐 개수가 스크린리더에 읽힌다.
          <p role="status" className="sr-only">
            {isWrongNoteOn && listStatus === "success" ? `오답노트 ${visibleItems.length}문제` : ""}
          </p>
        ) : null}

        {listStatus === "success" && items.length > 0 ? (
          // Figma(40:34/279:1176) 실측: 필터 Pill 바로 아래·리스트 바로 위, 우측 정렬로 항상
          // 렌더링된다(선택 항목이 없으면 비활성 스타일로만 바뀌고 언마운트되지 않는다).
          // 좁아서 줄이 바뀌면 28px 버튼의 투명 터치 영역(위아래 8px)이 겹치지 않게 세로 16px을 둔다.
          <div ref={deleteActionsRef} className="flex flex-wrap justify-end gap-x-2 gap-y-4">
            {canUseWrongNote ? (
              <FilterPill size="compact" label="오답노트" selected={isWrongNoteOn} onClick={toggleWrongNote} />
            ) : null}
            <DeleteHistoryButton
              disabled={selectedVisibleIds.length === 0}
              onClick={() => setIsDeleteConfirmOpen(true)}
            />
          </div>
        ) : null}

        {listStatus === "success" && isWrongNoteEmpty ? (
          <HistoryEmptyState
            title="아직 오답노트에 모인 문제가 없어요"
            description="이 기능이 열린 뒤 '봐 주세요'로 진단받은 문제부터 여기에 모여요"
            descriptionTone="primary"
            onStartSolve={() => void navigate("/solve/pencilcanvas")}
          />
        ) : null}

        {listStatus === "success" && items.length > 0 && !isWrongNoteEmpty ? (
          <section ref={listRef} className="overflow-hidden rounded-[16px]">
            {visibleItems.map((item) => (
              <HistoryRow
                key={item.problemId}
                problemId={item.problemId}
                recognizedText={item.recognizedText}
                conceptTags={item.conceptTags}
                createdAt={item.createdAt}
                onClick={() => openDetail(item.problemId)}
                isSelected={checkedIds.has(item.problemId)}
                onToggleSelect={toggleChecked}
                onRetry={handleRetry}
                diagnosis={isWrongNoteOn ? item.diagnosis : undefined}
              />
            ))}
            {visibleItems.length === 0 ? (
              <p
                className={`bg-bg-elevated px-[18px] py-[48px] text-center text-[15px] ${
                  isWrongNoteOn ? "text-label-primary" : "text-label-secondary"
                }`}
              >
                {isWrongNoteOn ? "이 개념으로 진단받은 문제가 없어요" : "이 개념의 풀이 기록이 없어요"}
              </p>
            ) : null}
          </section>
        ) : null}
      </main>

      {selectedProblemId ? (
        <HistoryDetailPanel onClose={() => setSelectedProblemId(null)} getFallbackFocus={getFallbackFocus}>
          {detailStatus === "loading" ? (
            <div className="flex flex-1 items-center justify-center p-10">
              <LoadingMark label="풀이를 불러오는 중" />
            </div>
          ) : null}

          {detailStatus === "error" ? (
            <div role="alert" className="flex flex-1 flex-col items-center gap-3 p-10 text-center">
              <p className="text-label-primary text-[15px] font-[590]">{detailError}</p>
              <Button variant="pill-glass" onClick={reloadDetail}>
                다시 시도
              </Button>
            </div>
          ) : null}

          {detailStatus === "success" && detail ? (
            detail.solution || detail.resumeSolution || hasDiagnosis ? (
              // Stage 5(§18.1): 탭 없이 풀이(solve) → 이어풀기(resume) → 대화 기록 순서로 한 스크롤에 쌓는다. solve만 있으면
              // 기존과 같은 DOM이고(저장 도형이 있고 웹 플래그 on이면 답 앞에 그림 슬롯만 더해진다), resume만 있으면 머리 "풀이 결과"
              // 아래 바로 이어풀기 섹션이 온다("저장된 풀이가 없는 문제예요"를 띄우지 않는다).
              <ResultPanel
                category={detail.solution?.conceptTags[0]}
                recognizedText={detail.recognizedText}
                conceptMd={detail.solution?.conceptMd ?? null}
                solutionMd={detail.solution?.solutionMd ?? null}
                answerMd={detail.solution?.answerMd ?? null}
                currentStep={solveStep}
                figureContent={
                  detail.solution
                    ? savedFigureSlot(detail.solution.figures, detail.solution.solutionMd, solveStep, setSolveStep)
                    : undefined
                }
                diagnosisContent={
                  detail.diagnosis ? (
                    // MYPAGE-8: 진단 당시 풀이 줄(읽기 전용)과 진단 카드. 어느 목록에서 열든 저장된 진단이 있으면 보인다.
                    <>
                      <WorkLineList lines={deriveWorkLineJudgments(detail.diagnosis.lines, detail.diagnosis)} />
                      <DiagnosisCard diagnosis={detail.diagnosis} />
                    </>
                  ) : hasDiagnosis ? (
                    <ElevatedCard className="flex flex-wrap items-center justify-between gap-2">
                      <p role="alert" className="text-label-primary text-[13px] leading-[18px] font-normal">
                        진단 기록을 불러오지 못했어요
                      </p>
                      <Button variant="pill-glass" onClick={reloadDetail}>
                        다시 시도
                      </Button>
                    </ElevatedCard>
                  ) : undefined
                }
                resumeContent={
                  detail.resumeSolution ? (
                    <section aria-labelledby={resumeHeadingId} className="flex flex-col gap-3">
                      {/* S5-V1·V2: 위에 solve나 진단이 있을 때만 보이는 머리말(답 배너 두 개를 색이 아니라 텍스트로 구분), resume만이면 sr-only. */}
                      <h3
                        id={resumeHeadingId}
                        className={
                          detail.solution || hasDiagnosis
                            ? "text-label-primary pt-3 text-[15px] leading-[20px] font-[590]"
                            : "sr-only"
                        }
                      >
                        이어풀기 결과
                      </h3>
                      {detail.resumeSolution.workContext ? (
                        // §18.3: 실시간 진단 화면의 그 컴포넌트를 읽기 전용(onEdit 없음)으로. 판정은 저장된 진단 근거로 같은 함수가 계산한다.
                        // 위 진단 섹션과 줄·판정이 같으면 반복하지 않고, 다르면 머리말로 구분한다.
                        detail.diagnosis &&
                        isSameWorkContext(detail.diagnosis, detail.resumeSolution.workContext) ? null : (
                          <WorkLineList
                            title={detail.diagnosis ? "이어풀기 당시 풀이" : undefined}
                            lines={deriveWorkLineJudgments(
                              detail.resumeSolution.workContext.lines,
                              detail.resumeSolution.workContext,
                            )}
                          />
                        )
                      ) : detail.resumeSolution.mode === "own" && !detail.diagnosis ? (
                        // S5-V3: own 모드인데 저장된 줄이 없는 행(Stage 5 이전 저장·저장 실패)만 대체 안내. 위에 진단의 풀이 줄이 보이면 뺀다.
                        <p className="text-label-primary text-[13px] leading-[18px] font-normal">
                          내가 쓴 풀이 줄은 저장되지 않아 여기에는 보이지 않아요.
                        </p>
                      ) : null}
                      <ResumeResultCard
                        solution={{
                          mode: detail.resumeSolution.mode,
                          methodName: detail.resumeSolution.methodName,
                          solutionMd: detail.resumeSolution.solutionMd,
                          answerMd: detail.resumeSolution.answerMd,
                          verified: detail.resumeSolution.verified,
                        }}
                        currentStep={resumeStep}
                        figureContent={savedFigureSlot(
                          detail.resumeSolution.figures,
                          detail.resumeSolution.solutionMd,
                          resumeStep,
                          setResumeStep,
                        )}
                      />
                    </section>
                  ) : undefined
                }
                // 다시 보기 오버레이는 조회 전용이라 후속 질문 입력은 제공하지 않고, 인식된 문제
                // 바의 액션만 "다시 풀기"(MYPAGE-2 후속)로 쓴다. 클릭하면 사진/필기 재입력 없이
                // `/solve/landscape`에서 곧바로 다시 풀이하도록 라우터 state로 의도를 넘긴다
                // (마이페이지는 `ProblemInputProvider` 트리 밖이라 상태를 직접 넘길 수 없다 —
                // 재수화는 `SolveLandscapePage`가 트리거한다). 이동과 동시에 오버레이가 있는
                // `/mypage`를 완전히 벗어나므로 별도의 닫기 처리는 필요 없다.
                // 진단이 있는 문제는 목록 행과 같이 AI 풀이 없이 내 풀이 입력 단계로 간다(MYPAGE-9).
                editLabel="다시 풀기"
                onEdit={() =>
                  hasDiagnosis
                    ? handleRetry(detail.problemId)
                    : void navigate("/solve/landscape", {
                        state: { resumeProblemId: detail.problemId },
                      })
                }
                chatContent={
                  detail.chatMessages.length > 0 ? (
                    <>
                      {detail.chatMessages.map((message, index) => (
                        // 조회 전용이라 순서가 바뀌거나 삭제되지 않아 index를 key로 써도 안전하다.
                        <ChatBubble key={index} role={message.role} content={message.content} />
                      ))}
                    </>
                  ) : undefined
                }
              />
            ) : (
              // 인식만 하고 풀이를 생성하지 않은 기록(서버 계약상 `solution`은 nullable).
              <div className="flex flex-1 flex-col items-center gap-2 p-10 text-center">
                <p className="text-label-primary text-[15px] font-[590]">
                  저장된 풀이가 없는 문제예요
                </p>
                <p className="text-label-secondary text-[13px]">{detail.recognizedText}</p>
              </div>
            )
          ) : null}
        </HistoryDetailPanel>
      ) : null}

      {/* 삭제는 되돌릴 수 없는 파괴적 작업이라(오너 확정: 실제 서버 삭제, 로컬 숨김 아님) 확인 없이
          바로 지우지 않고 이 확인 모달을 거친다. `shared/ui/modal`의 확인/취소 2버튼 레이아웃
          (`cancelLabel`/`onCancel`)을 재사용한다(로그인 화면의 "로그인 이력 없음" 팝업과 동일 패턴). */}
      {isDeleteConfirmOpen ? (
        <Modal
          icon="warning"
          // Figma(622:822) 순서는 취소(왼쪽)·삭제(오른쪽). Modal은 action이 왼쪽이라 역할을 바꿔 넘기고, 첫 포커스는 취소에 둔다.
          initialFocus="action"
          cancelTone="action"
          title="풀이 기록을 삭제할까요?"
          description={
            isWrongNoteOn
              ? "오답노트에서 삭제하면\n풀이 내역에서도 함께 삭제돼요.\n삭제한 기록은 되돌릴 수 없어요."
              : "선택한 풀이 기록을 삭제하면 되돌릴 수 없어요."
          }
          actionLabel="취소"
          onAction={() => setIsDeleteConfirmOpen(false)}
          cancelLabel="삭제"
          onCancel={() => void handleConfirmDelete()}
        />
      ) : null}

      {legalNotice.dialog ? (
        <LegalNoticeDialog active={legalNotice.dialog} onAcknowledge={legalNotice.acknowledge} />
      ) : null}

      {deleteErrorMessage ? (
        <Modal
          icon="error"
          title="풀이 기록을 삭제하지 못했습니다"
          description={deleteErrorMessage}
          actionLabel="확인"
          onAction={() => setDeleteErrorMessage(null)}
        />
      ) : null}
    </div>
  );
}
