import { useId, type ReactNode } from "react";
import { PanelCard } from "../card/PanelCard";
import { FOOTNOTE_LABEL } from "../page-shell/layoutStyles";

interface SettingsSectionProps {
  title: string;
  /** `MenuRow` 목록. */
  children: ReactNode;
}

/**
 * 설정 화면 섹션(Figma `494:491`) — 섹션 제목 `<h2>`(Footnote 13/18 Semibold secondary) + 메뉴 목록 카드(`PanelCard` list).
 * 구독·보호자 동의·계정 섹션이 공유한다.
 */
export function SettingsSection({ title, children }: SettingsSectionProps) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h2 id={headingId} className={FOOTNOTE_LABEL}>
        {title}
      </h2>
      <PanelCard variant="list">{children}</PanelCard>
    </section>
  );
}
