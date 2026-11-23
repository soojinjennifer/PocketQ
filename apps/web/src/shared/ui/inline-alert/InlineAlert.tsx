interface InlineAlertProps {
  message: string | null;
  align?: "start" | "center";
}

/** 폼 아래 오류 문구(`role="alert"`, 15/20 primary). 메시지가 없으면 그리지 않는다. 결제·보호자 화면이 공유한다. */
export function InlineAlert({ message, align = "start" }: InlineAlertProps) {
  if (!message) return null;
  return (
    <p
      role="alert"
      className={
        align === "center"
          ? "text-label-primary text-center text-[15px] leading-[20px] break-keep"
          : "text-label-primary text-[15px] leading-[20px] break-keep"
      }
    >
      {message}
    </p>
  );
}
