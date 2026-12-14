import { useEffect, useState, type RefObject } from "react";

interface UseInViewOptions {
  /** 요소가 이만큼(0~1) 보이면 들어온 것으로 본다. */
  threshold?: number;
  /** true면 한 번 들어온 뒤로는 계속 true다(등장 애니메이션). false면 화면을 벗어나면 다시 false다(영상 재생 등). */
  once?: boolean;
}

/**
 * 요소가 화면에 들어왔는지. IntersectionObserver가 없는 환경(구형 브라우저, jsdom)에서는 처음부터 true로 두어
 * 내용이 숨겨진 채 남지 않게 한다.
 */
export function useInView(
  ref: RefObject<Element | null>,
  { threshold = 0.2, once = true }: UseInViewOptions = {},
): boolean {
  const [inView, setInView] = useState(() => typeof IntersectionObserver !== "function");

  useEffect(() => {
    const target = ref.current;
    if (!target || typeof IntersectionObserver !== "function") {
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) {
          return;
        }
        if (entry.isIntersecting) {
          setInView(true);
          if (once) {
            observer.disconnect();
          }
        } else if (!once) {
          setInView(false);
        }
      },
      { threshold },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [ref, threshold, once]);

  return inView;
}
