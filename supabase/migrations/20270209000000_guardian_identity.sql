-- 보호자(법정대리인) 본인확인 — 포트원(PortOne) V2 본인인증, KG이니시스 통합인증 채널
-- 기준: 2026-12-24 오너 결정 D1~D11(docs/prd/L1_BILLING.md §4.5), 약관 v1.2 제6조의8 제2항, docs/legal/POLICY_2026-12.md §9,
--       docs/API_SPEC.md "보호자 본인확인".
--
-- 적용 방법: Supabase 대시보드 > SQL Editor 에 이 파일 내용을 그대로 붙여넣어 실행한다(오너만 적용한다).
-- 선행: 결제 1단계(20261124000000)·2단계(20261201000000) 적용 완료.
-- 적용 순서: **이 파일 → API 배포 → (처리방침 v1.2 7일 고지가 끝난 뒤) env MINOR_BASIC_PURCHASE_ENABLED=true**.
--   - SQL 없이 새 API가 돌면: 저장소가 본인확인 컬럼이 없음(42703)을 보고 예전 컬럼으로 다시 읽고, decide는 본인확인이 필요할 때만
--     6번째 인자를 넘기므로 미성년 Basic이 닫혀 있는 동안(기본)은 지금과 같다. 본인인증 시작·완료와 MINOR_BASIC_PURCHASE_ENABLED는
--     이 파일이 적용된 뒤에만 동작한다(그 전에는 오류로 끝난다 — fail closed). 그래도 이 파일을 먼저 적용한다.
--   - SQL만 적용되고 API가 예전이면: 예전 API는 5인자로 billing_guardian_decide를 부르고, 새 함수의 p_require_identity 기본값 false로 같게 동작한다.
--
-- 바뀌는 것
--   1. guardian_consents 컬럼: identity_verification_id(포트원 본인인증 id, 서버가 발급 — 고유), identity_verification_issued_at,
--      identity_verified_at, identity_verification_method, identity_verification_start_count, identity_verification_start_day(KST 날짜).
--      **이름·전화번호·생년월일·CI·DI는 저장하지 않는다**(D4). 성년 여부는 확인 시점에 서버가 계산만 하고 버린다.
--   2. 초기화 트리거 guardian_consents_identity_reset: 동의 토큰이 바뀌거나(재발송·정보 수정) pending이 expired로 바뀌면
--      발급 id·발급 시각·확인 시각·방법을 비운다. 시작 횟수·날짜는 남긴다(재발송으로 하루 한도를 우회하지 못하게).
--   3. billing_guardian_identity_issue(id, verification id, max) — pending·만료 전·미확인 행에 본인인증 id를 발급(KST 하루 max회).
--   4. billing_guardian_identity_mark_verified(id, verification id, method) — 발급한 id와 같고 아직 미확인이면 확인 시각 기록(CAS).
--   5. billing_guardian_decide 재정의: 인자 p_require_identity boolean default false 추가. true이고 승인이면 identity_verified_at이 있어야 한다.
--      기존 5인자 함수는 지우고(같은 이름의 오버로드가 둘이면 PostgREST 이름 인자 호출이 모호해진다) 6인자로 다시 만든다 — 5인자 호출은 기본값으로 그대로 된다.
--   정기 갱신·해지 취소 RPC(승인 동의 기준)는 바꾸지 않는다(D5 — 갱신은 기존 승인 동의로 계속).
--
-- 재실행 안전: add column if not exists, create index if not exists, create or replace function, drop trigger if exists 후 생성,
--   drop function if exists 후 생성. 이전 단계 파일은 고치지 않는다.
--
-- 적용 뒤 확인(선택):
--   select column_name from information_schema.columns where table_name = 'guardian_consents' and column_name like 'identity_%';  -- 6행
--   select pg_get_function_identity_arguments('public.billing_guardian_decide'::regproc);  -- 6인자
--
-- 롤백: 이 파일은 되돌리지 않아도 된다(새 컬럼은 비어 있고, 기본값 false로 예전과 같다). 미성년 Basic은 env MINOR_BASIC_PURCHASE_ENABLED를 끄면 닫힌다.

begin;

-- 1. 컬럼
alter table guardian_consents add column if not exists identity_verification_id text;
alter table guardian_consents add column if not exists identity_verification_issued_at timestamptz;
alter table guardian_consents add column if not exists identity_verified_at timestamptz;
alter table guardian_consents add column if not exists identity_verification_method text;
alter table guardian_consents add column if not exists identity_verification_start_count int not null default 0;
alter table guardian_consents add column if not exists identity_verification_start_day date;

create unique index if not exists guardian_consents_identity_verification_id_key
  on guardian_consents (identity_verification_id)
  where identity_verification_id is not null;

-- 2. 초기화 트리거(재발송·정보 수정·만료)
create or replace function public.guardian_consents_identity_reset()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.token_hash is distinct from old.token_hash
     or (new.status = 'expired' and old.status is distinct from 'expired') then
    new.identity_verification_id := null;
    new.identity_verification_issued_at := null;
    new.identity_verified_at := null;
    new.identity_verification_method := null;
  end if;
  return new;
end;
$$;

drop trigger if exists guardian_consents_identity_reset on guardian_consents;
create trigger guardian_consents_identity_reset
  before update on guardian_consents
  for each row execute function public.guardian_consents_identity_reset();

-- 3. 본인인증 id 발급(시작). 반환: { applied: true } | { applied: false, reason: not_pending | already_verified | rate_limited }
--    하루 = 한국 시간 날짜. 날짜가 바뀌면 횟수를 1부터 다시 센다. 행 잠금 UPDATE라 병렬 시작도 하나씩 센다.
create or replace function public.billing_guardian_identity_issue(p_id uuid, p_verification_id text, p_max int)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_day date := (now() at time zone 'Asia/Seoul')::date;
  v_row guardian_consents%rowtype;
begin
  update guardian_consents
     set identity_verification_id = p_verification_id,
         identity_verification_issued_at = now(),
         identity_verification_start_count = case
           when identity_verification_start_day = v_day then identity_verification_start_count + 1
           else 1
         end,
         identity_verification_start_day = v_day
   where id = p_id
     and status = 'pending'
     and token_expires_at > now()
     and identity_verified_at is null
     and (identity_verification_start_day is distinct from v_day or identity_verification_start_count < p_max);

  if found then
    return jsonb_build_object('applied', true);
  end if;

  select * into v_row from guardian_consents where id = p_id;
  if not found or v_row.status <> 'pending' or v_row.token_expires_at <= now() then
    return jsonb_build_object('applied', false, 'reason', 'not_pending');
  end if;
  if v_row.identity_verified_at is not null then
    return jsonb_build_object('applied', false, 'reason', 'already_verified');
  end if;
  return jsonb_build_object('applied', false, 'reason', 'rate_limited');
end;
$$;

-- 4. 본인확인 완료 기록(CAS). 반환: { applied, verified_at? }
create or replace function public.billing_guardian_identity_mark_verified(p_id uuid, p_verification_id text, p_method text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_at timestamptz;
begin
  update guardian_consents
     set identity_verified_at = now(),
         identity_verification_method = p_method
   where id = p_id
     and identity_verification_id = p_verification_id
     and identity_verified_at is null
     and status = 'pending'
     and token_expires_at > now()
  returning identity_verified_at into v_at;

  if not found then
    return jsonb_build_object('applied', false);
  end if;
  return jsonb_build_object('applied', true, 'verified_at', v_at);
end;
$$;

-- 5. 보호자 결정(20261201000000 본문 + p_require_identity). 승인이고 p_require_identity면 본인확인이 끝난 행만.
--    적용되지 않았는데 행이 pending·만료 전·미확인이면 reason = identity_required.
drop function if exists public.billing_guardian_decide(text, text, text, text, text);

create or replace function public.billing_guardian_decide(
  p_token_hash text,
  p_decision text,
  p_ip text,
  p_ua text,
  p_revoke_hash text,
  p_require_identity boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_status text;
  v_row guardian_consents%rowtype;
begin
  if p_decision not in ('approve', 'decline') then
    raise exception 'invalid decision' using errcode = '22023';
  end if;

  update guardian_consents
     set status = case when p_decision = 'approve' then 'approved' else 'declined' end,
         decided_at = now(),
         decided_ip = p_ip,
         decided_user_agent = p_ua,
         revoke_token_hash = case when p_decision = 'approve' then p_revoke_hash else null end
   where token_hash = p_token_hash
     and status = 'pending'
     and token_expires_at > now()
     and (p_decision <> 'approve' or not coalesce(p_require_identity, false) or identity_verified_at is not null)
  returning id, status into v_id, v_status;

  if not found then
    select * into v_row from guardian_consents where token_hash = p_token_hash;
    if found and v_row.status = 'pending' and v_row.token_expires_at > now()
       and p_decision = 'approve' and coalesce(p_require_identity, false) and v_row.identity_verified_at is null then
      return jsonb_build_object('applied', false, 'status', v_row.status, 'reason', 'identity_required');
    end if;
    return jsonb_build_object('applied', false, 'status', v_row.status);
  end if;

  return jsonb_build_object('applied', true, 'id', v_id, 'status', v_status);
end;
$$;

revoke execute on function public.guardian_consents_identity_reset() from public, anon, authenticated;
revoke execute on function public.billing_guardian_identity_issue(uuid, text, int) from public, anon, authenticated;
revoke execute on function public.billing_guardian_identity_mark_verified(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.billing_guardian_decide(text, text, text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.billing_guardian_identity_issue(uuid, text, int) to service_role;
grant execute on function public.billing_guardian_identity_mark_verified(uuid, text, text) to service_role;
grant execute on function public.billing_guardian_decide(text, text, text, text, text, boolean) to service_role;

-- PostgREST가 새 함수 서명을 바로 보도록(알림은 commit 때 전달된다).
notify pgrst, 'reload schema';

commit;
