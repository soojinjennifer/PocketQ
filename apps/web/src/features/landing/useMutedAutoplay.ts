import { useEffect, type RefObject } from "react";

/**
 * 랜딩 홍보 영상의 음소거 자동 재생. 자동 재생은 음소거여야 브라우저가 허용하고, React의 `muted` prop은 속성으로
 * 반영되지 않는 경우가 있어 ref로 직접 켠다. `shouldPlay`가 false면(동작 줄이기, 화면 밖) 멈춘다.
 * 저전력 모드 등에서 자동 재생이 거부되면 포스터와 컨트롤이 남는다.
 */
export function useMutedAutoplay(videoRef: RefObject<HTMLVideoElement | null>, shouldPlay: boolean) {
  useEffect(() => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    video.muted = true;
    if (!shouldPlay) {
      video.pause();
      return;
    }
    // 예전 Safari는 Promise 대신 undefined를 돌려준다.
    Promise.resolve(video.play()).catch(() => {});
  }, [videoRef, shouldPlay]);
}
