-- 결제로 이어지지 않은 보호자 동의 요청의 개인정보 삭제
-- 기준: 처리방침 v1.1 1번 표 "보호자 결제 동의" — "결제로 이어지지 않은 요청은 만료·거절된 때 지체 없이 삭제"
--
-- 적용 방법: Supabase 대시보드 > SQL Editor 에 이 파일 내용을 그대로 붙여넣어 실행한다(오너만 적용한다).
-- 선행: 20270211000000_guardian_credit_consent.sql 적용 완료.
-- 적용 순서: API 배포와 순서 무관(함수가 없으면 API는 이 단계를 건너뛴다). **만 19세 미만 결제를 열기 전에** 적용한다.
--
-- 하는 일: 함수 billing_guardian_consents_purge(p_limit)를 만든다. 이 파일을 실행하는 것만으로는 아무 행도 지우지 않는다.
--          실제 삭제는 API의 결제 tick(10분)이 이 함수를 부를 때 한다.
--
-- 대상(학생이 결과를 볼 수 있게 1일 둔다)
--   - declined: 거절한 때부터 1일
--   - pending·expired: 링크 기한이 지난 때부터 1일. 이름을 여러 번 틀려 기한 전에 닫힌 요청은 마지막 발송 때부터 1일
--   - 충전 동의(scope = credit_packs) 가운데 쓰지 않은 approved·revoked: 동의한 때부터 8일(쓸 수 있는 7일 + 1일)
-- 남기는 것
--   - 구독 동의의 approved·revoked, 충전에 쓴 동의(consumed_order_id), 결제 중이거나 결제된 주문이 가리키는 동의: 거래 기록과 함께 5년 보관
--   - 실패·만료된 주문이 가리키는 동의: 주문의 제약 때문에 행은 두고 보호자 이름·연락처·본인확인 참조값만 비운다
--   - consent_events의 결정 기록: 이름·연락처가 없다
--
-- 재실행 안전: create or replace function.
-- 적용 뒤 확인: supabase/checks/guardian_consent_purge_verify.sql
-- 롤백: drop function public.billing_guardian_consents_purge(int); (API는 다시 건너뛴다)

begin;

create or replace function public.billing_guardian_consents_purge(p_limit int)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ids uuid[];
  v_deleted int;
  v_scrubbed int;
begin
  if p_limit is null or p_limit < 1 then
    raise exception 'billing_guardian_consents_purge: invalid limit' using errcode = '22023';
  end if;

  select array_agg(t.id) into v_ids
    from (
      select g.id
        from guardian_consents g
       where g.consumed_order_id is null
         and g.guardian_contact <> ''
         and (
           (g.status = 'declined' and g.decided_at < now() - interval '1 day')
           or (g.status in ('pending', 'expired') and g.token_expires_at < now() - interval '1 day')
           or (g.status = 'expired' and g.token_expires_at >= now() and coalesce(g.last_sent_at, g.created_at) < now() - interval '1 day')
           or (g.scope = 'credit_packs' and g.status in ('approved', 'revoked') and g.decided_at < now() - interval '8 days')
         )
         and not exists (select 1 from subscription_consents s where s.guardian_consent_id = g.id)
         and not exists (select 1 from credit_orders o where o.guardian_consent_id = g.id and o.status not in ('failed', 'expired'))
       order by g.created_at
       limit p_limit
         for update skip locked
    ) t;

  if v_ids is null then
    return jsonb_build_object('deleted', 0, 'scrubbed', 0);
  end if;

  delete from guardian_consents g
   where g.id = any(v_ids)
     and not exists (select 1 from credit_orders o where o.guardian_consent_id = g.id);
  get diagnostics v_deleted = row_count;

  update guardian_consents
     set guardian_name = '삭제됨',
         guardian_contact = '',
         guardian_contact_masked = null,
         identity_verification_id = null
   where id = any(v_ids);
  get diagnostics v_scrubbed = row_count;

  return jsonb_build_object('deleted', v_deleted, 'scrubbed', v_scrubbed);
end;
$$;

revoke execute on function public.billing_guardian_consents_purge(int) from public, anon, authenticated;
grant execute on function public.billing_guardian_consents_purge(int) to service_role;

notify pgrst, 'reload schema';

commit;
