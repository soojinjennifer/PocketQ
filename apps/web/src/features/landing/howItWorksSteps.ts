import step1PosterUrl from "../../assets/landing/step-1-poster.webp";
import step1VideoUrl from "../../assets/landing/step-1.mp4";
import step2PosterUrl from "../../assets/landing/step-2-poster.webp";
import step2VideoUrl from "../../assets/landing/step-2.mp4";
import step3PosterUrl from "../../assets/landing/step-3-poster.webp";
import step3VideoUrl from "../../assets/landing/step-3.mp4";
import step4PosterUrl from "../../assets/landing/step-4-poster.webp";
import step4VideoUrl from "../../assets/landing/step-4.mp4";

export interface HowItWorksStep {
  /** 배지 꼬리표(`STEP n · tag`). */
  tag: string;
  /** 큰 제목(Figma `Step Title` 28 ExtraBold). 줄마다 나눈다. */
  title: readonly string[];
  /** 제목 아래 설명(Figma `Description` 15 Regular). `\n`은 줄바꿈. */
  description: string;
  /** 화면 설명 영상의 화면 읽기 프로그램용 설명(영상 `aria-label`). */
  screenNote: string;
  video: string;
  poster: string;
}

/**
 * How it works 단계(Figma 데스크톱 컴포넌트 `555:390` Step=1..4, 2026-12-15 오너 문구). 모바일 프레임 `581:390`의
 * 1단계 설명은 문구가 조금 달라 데스크톱 변형을 양쪽에 쓴다(결정 필요로 기록).
 */
export const HOW_IT_WORKS_STEPS: readonly HowItWorksStep[] = [
  {
    tag: "사진 · 필기 문제 인식",
    title: ["문제를 사진으로 찍거나", "손글씨로 쓰면,"],
    description: "시험지나 문제집을 찍거나,\n사진 보관함에서 고르거나,\n태블릿 펜슬로 문제를 쓸 수 있어요.",
    screenNote: "문제집을 찍거나, 사진 보관함에서 고르거나, Apple Pencil로 문제를 쓰는 모습을 화면 설명 영상으로 보여줘요.",
    video: step1VideoUrl,
    poster: step1PosterUrl,
  },
  {
    tag: "풀이 과정 쓰기",
    title: ["풀 수 있는 데까지", "혼자서 한번 풀어 보고,", "봐주세요를 선택하면,", "AI가 바로 체크해줘요"],
    description:
      "처음부터 하나도 모르겠으면 “아직 못 풀겠어요”. 틀려도 괜찮으니 한번 풀어 보고 “봐 주세요”를 누르면, 내 풀이 과정이 맞았는지 알려줘요.",
    screenNote: "내 풀이를 쓰고 “봐 주세요”를 누르면, 어디까지 맞았는지 진단하는 화면을 보여줘요.",
    video: step2VideoUrl,
    poster: step2PosterUrl,
  },
  {
    tag: "정답과 함께 원리를 끝까지 질문",
    title: ["정답만이 아닌 과정과", "원리를 끝까지 질문하여,", "문제에 숨어있는", "원리를 이해하고", "응용력을 키울 수 있어요"],
    description:
      "“다른 방법으로”를 고르면 내가 푼 방법과 다른 방법으로도 풀고, 과정과 원리를 설명해요. 관련 질문을 이어서 고르며 끝까지 원리를 깨닫다 보면 응용력이 꾹꾹 채워져요!",
    screenNote: "“내 방법으로 계속”과 “다른 방법으로”를 고르고, 관련 질문을 이어 가는 화면을 보여줘요.",
    video: step3VideoUrl,
    poster: step3PosterUrl,
  },
  {
    tag: "그래프·도형 단계별 설명",
    title: ["그래프를 그리는 과정까지", "단계별로 알려줘서", "과정 이해가 쏙쏙!"],
    description:
      "종이 문제집은 최종 정답 그래프만 보이죠? 수풀잉과 함께라면 풀이 과정을 단계별 그래프로 확인하며 논리적인 사고를 길러요.",
    screenNote: "풀이 과정을 단계별 그래프로 확인하는 화면을 보여줘요.",
    video: step4VideoUrl,
    poster: step4PosterUrl,
  },
];
