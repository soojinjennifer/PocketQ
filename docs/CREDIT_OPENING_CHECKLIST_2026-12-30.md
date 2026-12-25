# 크레딧 충전으로 유료 오픈 체크리스트 (목표 2026-12-30, 오너용)

작성 2026-12-25. `docs/LAUNCH_CHECKLIST_2026-12-29.md`는 Basic을 먼저 여는 순서로 쓰였다. **크레딧으로 먼저 여는 지금은 이 문서를 따른다**(CRON_SECRET 회전, tick Cron, 관리자 환불 인증은 그 문서 2.1·3.4·3.5와 같다). 비밀 값은 Render에만 넣는다.

## 1. 일정

| 날짜(KST) | 회원에게 보이는 것 | 근거 |
|---|---|---|
| 12/26 | 처리방침 v1.1에 본인확인 위탁 추가, 앱 공지 다시 표시 | 방침 13번: 시행 7일 전 고지 |
| 12/30 00:00 | 만 19세 이상 크레딧 충전 시작. AI 이용은 계속 무료(차감 없음) | 약관 v1.2 시행일 |
| 12/31 24:00 | 무료 운영 종료 | 만 19세 미만이 충전할 수 없는 기간에 이용이 막히지 않게 하루 더 둔다 |
| 1/1 00:00 | 만 19세 미만 충전 시작(보호자 본인확인·동의), 무료 체험이 끝난 회원은 크레딧 차감 | 오너 결정(고지 뒤 6일) |

- **실제 게시: 2026-12-26 00:22 KST**(운영 사이트 `last-modified`). 7일을 꽉 채우는 날은 1/2다. 오너가 2026-12-26에 만 19세 미만 시작일 1/1을 유지하기로 정했다. 게시일은 실제 날짜(12/26)로 적는다.
- 약관 v1.2는 더 고치지 않는다. 크레딧, 미성년자 결제(제6조의6~8)가 이미 들어 있다. 부칙 제3항은 무료 운영을 판매 시작 전날까지로 적었는데, 이틀 더 무료로 두는 것은 이용자에게 유리하고 앱 공지에 적었다.

## 2. 12/29까지

- [ ] 토스 단건결제 심사 통과, 라이브 키. **없으면 5절.** 테스트 키로 판매를 열지 않는다.
- [ ] SQL Editor에서 순서대로: `20270209000000_guardian_identity.sql` → `20270211000000_guardian_credit_consent.sql` → `20270212000000_guardian_consent_purge.sql`
- [ ] 확인 SQL: `guardian_credit_consent_verify.sql`, `guardian_consent_purge_verify.sql`(둘 다 오류 없이 `ok`)
- [ ] `pocketq-api` 최신 main 배포
- [ ] 토스 심사 계정(`CREDITS_REVIEW_USER_IDS`)의 테스트 크레딧 회수 뒤 env 삭제
- [ ] Render env: `TOSS_PAYMENT_SECRET_KEY`·`TOSS_PAYMENT_CLIENT_KEY`(라이브), `TOSS_PAYMENT_WEBHOOK_SECRET`, `TOSS_LIVE_KEYS_ALLOWED=true`, `BILLING_WEB_ORIGIN`. 웹훅 등록은 `docs/DEPLOYMENT.md` "선불 크레딧 C2 적용" 3번
- [ ] `BILLING_CHECKOUT_ENABLED`는 넣지 않는다. Basic은 아직 팔지 않는다.

## 3. 12/30 충전 열기 (2절이 모두 끝난 경우에만)

```sql
update billing_settings set
  paid_terms_version    = 'v1.2',
  refund_policy_version = 'v1.2',
  refund_notice         = '<Basic 환불 요약: 비어 있으면 충전도 닫힌다>',
  refund_policy_url     = 'https://pocketq.groundmoyo.com/terms-v1.2.html#refund',
  credit_refund_notice  = '충전일부터 7일 안에 하나도 쓰지 않았다면 전액 환불돼요. 그 뒤에도 충전일부터 1년 안에는 남은 유상 크레딧을 수수료 없이 환불받을 수 있어요.',
  checkout_opens_at     = '2026-12-30 00:00+09',
  open_promo_end_at     = '2027-01-01 00:00+09',
  credits_enabled       = true;
```

- [ ] 만 19세 이상 계정으로 10,000원을 실제로 충전하고, 크레딧 지급과 "무료 이용 중에는 차감되지 않아요" 안내를 확인한 뒤 환불한다.
- [ ] 충전이 되는 것을 확인한 **뒤에** 무료 종료를 예약한다: `update billing_settings set paid_mode_enabled = true;` 1/1 00:00까지는 계속 무료다.

## 4. 1/1 만 19세 미만 열기

조건(모두 필요):
- [ ] KG이니시스 통합인증 운영 계약, 운영 채널 키(`PORTONE_IDENTITY_CHANNEL_KEY`), `PORTONE_API_SECRET`·`PORTONE_STORE_ID`
- [ ] 휴대폰과 PC에서 실제 본인인증 → 동의 → 충전 확인(`docs/DEPLOYMENT.md` "만 19세 미만 크레딧 충전 적용" 3번)
- [ ] `GUARDIAN_NOTIFIER=ncp` 메일 수신, `BILLING_ENCRYPTION_KEY`
- [ ] 2절의 SQL 3개

1/1 00:00 이후 `IDENTITY_VERIFICATION_ENABLED=true`, `MINOR_CREDIT_PURCHASE_ENABLED=true` 저장. 고지한 적용일보다 먼저 켜지 않는다.

**12/31까지 조건이 안 되면** `open_promo_end_at`을 새 날짜로 미룬다. 미루지 않으면 체험이 끝난 만 19세 미만 회원은 AI를 쓸 수 없고 충전할 방법도 없다.

## 5. 일정이 밀리면

- 충전을 열 수 없으면 `paid_mode_enabled = false`를 유지한다. 모두 계속 무료다.
- `apps/web/src/features/notice/legalNotices.ts`의 날짜 문장·배너를 고치고 `version`을 올린다. `apps/web/public/credit-policy.html`의 1월 1일도 함께 고친다.

## 6. 되돌리기

충전 닫기 `update billing_settings set credits_enabled = false;` · 전원 무료 `update billing_settings set paid_mode_enabled = false;` · 만 19세 미만 닫기 `MINOR_CREDIT_PURCHASE_ENABLED` 삭제
